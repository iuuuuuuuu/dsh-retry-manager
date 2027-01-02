import { createRequire } from 'node:module';
import manifest from '../package.json' with { type: 'json' };
import { pathToFileURL } from 'node:url';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { groupErrors, groupFamiliesFromGroups, errorFamilyKey, partitionErrorEntries } from './errors.js';
import { createCollector } from './observations.js';
import { decideFailure, ruleSignature, needsRiskConfirmation, NEVER_OVERRIDE } from './rules.js';
import { describeRules, editSavedRule, findVisibleRule, observedFailures, saveObservedRule } from './rule-management.js';
import { openProfileStores } from './persistence.js';
import { count, effectivePolicy, modelKey, MAX_RETRIES, MIN_RETRY_INTERVAL_MS, MAX_RETRY_INTERVAL_MS } from './policy.js';
import { installExecutor } from './retry.js';

export const name = 'retry-manager';
export const inject = ['agents', 'sessionProjections', 'llm'];
const route = '/api/dsh-retry-manager';
const identity = z.string().min(1).max(240).refine(v => !['__proto__', 'constructor', 'prototype'].includes(v));
const retries = z.number().int().min(0).max(MAX_RETRIES);
const revision = z.number().int().nonnegative();
const mutation = z.discriminatedUnion('op', [
  z.object({op: z.literal('default'), revision, maxRetries: retries.nullable(), retryIntervalMs: z.number().int().min(MIN_RETRY_INTERVAL_MS).max(MAX_RETRY_INTERVAL_MS).multipleOf(100).nullable().optional()}).strict(),
  z.object({op: z.literal('model'), revision, provider: identity, model: identity, maxRetries: retries.nullable()}).strict(),
  z.object({op: z.literal('session'), revision, sessionId: identity, maxRetries: retries.nullable()}).strict(),
  z.object({op:z.literal('error-rule'), revision, errorId:z.string().regex(/^[a-f0-9]{64}$/), scope:z.enum(['session','model','global']), action:z.enum(['keep','allow','deny']), sessionId:identity.optional(), confirmRisk:z.boolean().default(false)}).strict(),
  z.object({op:z.literal('edit-error-rule'), revision, ruleId:z.string().uuid(), scope:z.enum(['session','model','global']),
    target:z.string().min(1).max(600), action:z.enum(['keep','allow','deny']), confirmRisk:z.boolean().default(false), copy:z.boolean().default(false)}).strict(),
  z.object({op:z.literal('remove-error-rule'), revision, ruleId:z.string().uuid()}).strict(),
  z.object({op:z.literal('ignore-error'),revision,errorId:z.string().regex(/^[a-f0-9]{64}$/),sessionId:identity.optional()}).strict(),
  z.object({op:z.literal('restore-error'),revision,familyKey:z.string().min(1).max(1200),sessionId:identity.optional()}).strict(),
  z.object({op:z.literal('sync-errors'), sessionId:identity}).strict(),
  z.object({op: z.literal('cancel'), sessionId: identity, retryId: identity}).strict()
]);
const response = (status, body) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'}});

function compactFamily({ familyKey, provider, model, count, lastSeen, summaryOnly, variants }) {
  return { familyKey, provider, model, count, lastSeen, summaryOnly,
    variants: variants.map(({ latest, occurrences, ...group }) => ({
      ...group, latest: { sessionId: latest.sessionId },
      occurrences: occurrences.map(({ id, sessionId, turn, step, seq, time, outcome, decision }) =>
        ({ id, sessionId, turn, step, seq, time, outcome, decision }))
    }))
  };
}

async function officialExecutor() {
  // Profile-linked plugins need not resolve packages in the runtime's separate tree.
  // Resolve from the actual process entrypoint, never a machine-specific location.
  let resolved;
  try { resolved = createRequire(import.meta.url).resolve('@deepseek-ai/dsh-llm-retry'); }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || !process.argv[1] || !isAbsolute(process.argv[1])) throw error;
    resolved = createRequire(process.argv[1]).resolve('@deepseek-ai/dsh-llm-retry');
  }
  return (await import(pathToFileURL(resolved).href)).apply;
}

export async function apply(ctx, config = {}) {
  const {storage, store, inbox, inboxUnavailable} = await openProfileStores(config, ctx.get('profileContext'));
  if (inboxUnavailable) ctx.logger.warn('错误收件箱暂不可用；请修复文件或存储权限后重读。已有重试设置仍然生效。');
  const collector = createCollector(ctx, inbox, store);
  const active = new WeakMap();
  let disposed = false;
  const running = new Set();
  ctx.on('session/event', (session, event) => {
    collector.observe(session, event);
    if (event.type === 'llm/retry') active.set(session, {...event.data, phase: 'waiting', until: event.time + event.data.delayMs});
    else if (event.type === 'llm/retry-started') {
      const current = active.get(session);
      if (current?.retryId === event.data.retryId) active.set(session, {...current, phase: 'retrying'});
    } else if (event.type === 'assistant/message') {
      // A committed response ends recovery before its tools begin. An
      // assistant/attempt, in contrast, can be followed by another retry.
      const current = active.get(session);
      if (current && current.turn === event.data.turn && current.step === event.data.step) active.delete(session);
    } else if (['step/start', 'step/end', 'turn/end'].includes(event.type)) active.delete(session);
  });
  await installExecutor(ctx, store, await officialExecutor(), collector);

  function sessionFor(id) {
    const agent = ctx.agents.get(id);
    if (!agent) { const e = new Error('该对话尚未加载，请打开对话后重试'); e.status = 404; throw e; }
    return agent;
  }
  function providerPolicy(provider) {
    try { return ctx.llm.providerRetryPolicy(provider); }
    catch { return undefined; } // The route can be re-enabled later; never fabricate an execution policy.
  }

  function currentView(sessionId, compact = false) {
    const agent = sessionId ? sessionFor(sessionId) : undefined;
    const selection = agent && (agent.model.current() ?? agent.session.requestHeader()?.config ?? agent.options);
    const { provider, model } = selection ?? {};
    const brief = compact && !!agent;
    const state = brief ? store.policySnapshot(sessionId, provider, model) : store.settingsSnapshot(sessionId);
    const result = brief ? { revision: state.revision } : {
      version: manifest.version, persistence: { scope: storage.scope, profile: storage.profile },
      revision: state.revision, defaultMaxRetries: state.defaultMaxRetries, retryIntervalMs: state.retryIntervalMs,
      models: Object.entries(state.models).map(([key, maxRetries]) => {
        const [provider, model] = JSON.parse(key);
        return { provider, model, maxRetries };
      })
    };
    if (agent) {
      const inherited = provider ? providerPolicy(provider) : undefined;
      const effective = effectivePolicy(state, sessionId, provider, model, inherited);
      const retry = active.get(agent.session);
      result.session = {sessionId, provider, model, override: state.sessions[sessionId] ?? null,
        providerAvailable: !!provider && !!model && inherited !== undefined,
        source: effective.source, maxRetries: effective.policy.maxRetries, retryIntervalMs: state.retryIntervalMs,
        active: retry ? {retryId: retry.retryId, retry: retry.retry, maxRetries: retry.maxRetries, phase: retry.phase, until: retry.until, code: retry.failure.code} : null};
    }
    return result;
  }

  // Invalidate every client cursor when the Host or the plugin restarts.
  const instance = randomUUID();
  function errorsView(sessionId, {compact, rulesOnly}, previousCursor) {
    const policies = new Map();
    const policyFor = provider => {
      if (!policies.has(provider)) policies.set(provider, providerPolicy(provider));
      return policies.get(provider);
    };
    let cursor;
    if (compact) {
      // Provider policies can change without either local store being written.
      // Read those small inputs before cloning or grouping up to 1000 records.
      for (const {id} of ctx.llm.listProviders()) policyFor(id);
      cursor = createHash('sha256').update(JSON.stringify([
        instance, sessionId, rulesOnly, store.revision(), inbox.revision(), collector.status(), [...policies]
      ])).digest('hex');
      if (cursor === previousCursor) return null;
    }
    const state = store.snapshot(), collected = inbox.snapshot();
    const {requests} = observedFailures(collected,sessionId);
    function grouped(entries) {
      const groups = groupErrors(entries, sessionId).map(group => {
        const inherited = policyFor(group.provider);
        const base=effectivePolicy(state,sessionId??group.latest.sessionId,group.provider,group.model,inherited).policy;
        const decision=decideFailure(state.errorRules,group.error,sessionId??group.latest.sessionId,group.provider,group.model,group.error,base,inherited!==undefined);
        const {failure:ignored,...view}=decision;
        const normalized = ruleSignature(group.error);
        const protectedCode = NEVER_OVERRIDE.has(group.error.code);
        const evidence = requests.get(group.id);
        return {...group,current:{...view,canOverride:view.canOverride&&group.latest.boundary},
          canAllow:!protectedCode && !!evidence, providerAvailable:inherited!==undefined,
          ...(evidence && !evidence.has(group.latest.sessionId) ? {canAllowInSession:false} : {}),
          ...(normalized!==group.error ? {ruleFingerprint:normalized.fingerprint} : {}),
          requiresConfirmation:needsRiskConfirmation(group.error),protected:protectedCode};
      });
      return { groups, families: groupFamiliesFromGroups(groups) };
    }
    const scoped = sessionId ? collected.entries.filter(entry => entry.sessionId === sessionId) : collected.entries;
    const partition = partitionErrorEntries(scoped, state.errorRules, collected.ignored);
    // The rules tab uses saved rules and their history, not a second copy of
    // every matching group. Keep that partition for earlier clients.
    const configured = rulesOnly ? [] : grouped(partition.configured).families;
    const configuredIds = new Set(configured.flatMap(family => family.variants.map(group => group.id)));
    const byFamily = new Map(configured.map(family => [family.familyKey, family]));
    const ignored = grouped(partition.ignored).families;
    const seen = new Set(ignored.map(family => family.familyKey));
    for (const { key, sample } of collected.ignored) {
      if (sessionId && sample.sessionId !== sessionId) continue;
      if (rulesOnly && seen.has(key)) continue;
      const family = grouped([sample]).families[0];
      const group = family.variants[0];
      const variant = { ...group, count: 0, occurrences: [], summaryOnly: true };
      const summary = { ...family, summaryOnly: true, count: 0, variants: [variant] };
      if (!seen.has(key)) ignored.push(summary);
      if (rulesOnly || !group.current.ruleId || configuredIds.has(group.id)) continue;
      const existing = byFamily.get(family.familyKey);
      if (existing) existing.variants.push(variant);
      else { configured.push(summary); byFamily.set(family.familyKey, summary); }
      configuredIds.add(group.id);
    }
    const views = { pending: grouped(partition.pending).families, ...(!rulesOnly ? {configured} : {}), ignored };
    if (compact) {
      for (const name of Object.keys(views)) views[name] = views[name].map(compactFamily);
    }
    const rules = compact && sessionId
      ? state.errorRules.filter(rule => rule.scope !== 'session' || rule.target === sessionId)
      : state.errorRules;
    return { revision: state.revision, inboxRevision: collected.revision, visibilityRevision: collected.visibilityRevision,
      ...(compact ? {cursor,ruleInfo:describeRules(rules,collected,sessionId)} : grouped(collected.entries)), views, rules,
      collectionError: collector.status(), retentionDays: 30, maxEvents: 1000, sessionId: sessionId ?? null };
  }

  async function mutate(input, options, displaySession) {
    const {compact} = options;
    const resultView = legacyScope => errorsView(compact ? displaySession : legacyScope, options);
    if (disposed) throw new Error('插件正在重新加载，请稍后再试');
    if (input.op === 'sync-errors') {
      await store.refresh();
      await collector.sync(input.sessionId);
      await inbox.prune();
      return resultView(input.sessionId);
    }
    if (input.op === 'ignore-error' || input.op === 'restore-error') {
      await store.refresh();await collector.drain();await inbox.refresh();
      if (input.op==='restore-error') await inbox.setIgnored(input.revision,input.familyKey,null);
      else {
        const snapshot=inbox.snapshot();
        const group=groupErrors(snapshot.entries,input.sessionId).find(group=>group.id===input.errorId);
        if (!group) { const e=new Error('该错误已不在待处理记录中，请刷新');e.status=404;throw e; }
        await inbox.setIgnored(input.revision,errorFamilyKey(group.provider,group.model,group.error),group.latest);
      }
      return resultView(input.sessionId);
    }
    if (input.op === 'error-rule') {
      await collector.drain();await inbox.refresh();
      const observed = observedFailures(inbox.snapshot(),displaySession);
      const group = groupErrors(observed.samples).find(group => group.id === input.errorId);
      if (!group) { const e = new Error('该错误已超出保留范围，请刷新收件箱'); e.status=404; throw e; }
      if (displaySession && input.scope==='session' && (input.sessionId ?? group.latest.sessionId)!==displaySession) {
        throw Object.assign(new Error('不能修改其他会话的规则'),{status:400});
      }
      await store.update(input.revision, draft => saveObservedRule(draft.errorRules,input,group,observed));
      return resultView(input.scope==='session' ? input.sessionId ?? group.latest.sessionId : undefined);
    }
    if (input.op === 'edit-error-rule') {
      await collector.drain();await inbox.refresh();
      const snapshot = inbox.snapshot();
      await store.update(input.revision, draft => editSavedRule(draft.errorRules,input,snapshot,displaySession));
      return resultView();
    }
    if (input.op === 'remove-error-rule') {
      await collector.drain();
      await inbox.refresh();
      await store.update(input.revision, draft => {
        findVisibleRule(draft.errorRules,input.ruleId,displaySession);
        draft.errorRules = draft.errorRules.filter(rule => rule.id!==input.ruleId);
      });
      return resultView();
    }
    if (input.op === 'cancel') {
      const agent = sessionFor(input.sessionId);
      if (active.get(agent.session)?.retryId !== input.retryId) { const e = new Error('该次重试已结束，未停止后续任务'); e.status = 409; throw e; }
      agent.cancel({kind: 'user'}, {keepInbox: true});
      // cancel() aborts this driver synchronously. whenIdle() also waits for
      // independent messages that arrive during cancellation.
      active.delete(agent.session);
      return currentView(input.sessionId, compact);
    }
    if (input.op === 'session') sessionFor(input.sessionId);
    await store.update(input.revision, draft => {
      if (input.op === 'default') {
        draft.defaultMaxRetries = input.maxRetries;
        if (input.retryIntervalMs !== undefined) draft.retryIntervalMs = input.retryIntervalMs;
      }
      if (input.op === 'model') {
        const key = modelKey(input.provider, input.model);
        if (input.maxRetries === null) delete draft.models[key]; else draft.models[key] = count(input.maxRetries);
      }
      if (input.op === 'session') {
        if (input.maxRetries === null) delete draft.sessions[input.sessionId]; else draft.sessions[input.sessionId] = count(input.maxRetries);
      }
    });
    return currentView(input.op === 'session' ? input.sessionId : undefined, compact);
  }
  ctx.inject(['connection'], child => child.connection.fetch.register({
    path: route, methods: ['GET', 'POST'], requestBody: 'buffered',
    async fetch(request) {
      try {
        if (disposed) return response(503, {error: '插件正在重新加载'});
        const { searchParams } = new URL(request.url);
        const compact = searchParams.get('compact') === '1';
        const options = {compact, rulesOnly: compact && searchParams.get('configured') === 'rules'};
        const rawId = searchParams.get('session');
        const id = rawId === null ? undefined : identity.parse(rawId);
        if (request.method === 'GET') {
          const catalogMode = searchParams.get('catalog');
          if (catalogMode === 'providers') {
            const providers = ctx.llm.listProviders().map(({id, name}) => ({id, name: name ?? id}));
            return response(200, {providers});
          }
          if (catalogMode === '1') {
            const selected = searchParams.get('provider');
            const catalog = [];
            for (const provider of ctx.llm.listProviders()) {
              if (selected !== null && provider.id !== selected) continue;
              try { for (const model of await ctx.llm.listModels(provider.id)) catalog.push({provider: provider.id, providerName: provider.name ?? provider.id, model: model.id, name: model.name ?? model.id}); }
              catch {
                if (selected !== null) return response(502, {error: '无法加载该提供商的模型，可手动填写模型 ID。'});
                // A failing provider must not hide the rest of the legacy catalog.
              }
            }
            return response(200, {catalog});
          }
          await store.refresh();
          if (searchParams.get('errors') === '1') {
            await collector.drain();
            await inbox.prune();
            const view = errorsView(id, options, searchParams.get('cursor'));
            return view === null
              ? new Response(null, {status: 204, headers: {'cache-control': 'no-store'}})
              : response(200, view);
          }
          return response(200, currentView(id, compact));
        }
        let body;
        try { body = await request.json(); } catch { return response(400, {error: '请求必须是有效 JSON'}); }
        const input = mutation.parse(body);
        const operation = mutate(input, options, id);
        running.add(operation);
        try { return response(200, await operation); } finally { running.delete(operation); }
      } catch (error) {
        return response(error instanceof z.ZodError ? 400 : error.status ?? 500, {error: error instanceof z.ZodError ? '请求参数无效：请检查范围、错误规则、次数（0–100）与间隔（0.1–3600 秒）' : error.message});
      }
    }
  }));
  ctx.effect(() => async () => {
    disposed = true;
    await Promise.allSettled([...running]);
    await collector.drain();
    await store.drain();
  }, 'retry-manager: drain configuration writes');
  ctx.logger.info('Retry Manager ready: model defaults and per-session overrides (official executor).');
}
