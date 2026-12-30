import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestHost, llm, load, requireDsh } from './test-host.mjs';
import { filterInbox, ruleEditor } from '../src/client-sync.cjs';
import * as plugin from '../lib/index.js';
import { ERROR_RETENTION_MS, errorSignature, groupId } from '../lib/errors.js';

const dir = await mkdtemp(join(process.env.DSH_TEST_ROOT || tmpdir(), 'retry-compact-'));
const stateFile = join(dir, 'state.json'), inboxFile = join(dir, 'errors.json');
const { ctx, fibers, mount, start } = createTestHost();
const previousArg = process.argv[1];
const provider = 'fixture', model = 'model-a';
const a = 'retry-test-' + randomUUID(), b = 'retry-test-' + randomUUID();
let handle;
try {
  process.argv[1] = requireDsh.resolve('@deepseek-ai/dsh/lib/bin.js');
  await start();
  const lookups = [];
  let maxRetries = 5, calls = 0, register, disconnect, overrideFailure;
  class Catalog extends llm.LlmAdapter {
    providerInfo(id) { return {id, name:id}; }
    providerRetryPolicy() {
      return {mode:'normal', maxRetries, retryableCodes:['SERVER'], initialDelayMs:1000, maxDelayMs:1000, jitterRatio:0};
    }
    async listModels(id) {
      lookups.push(id);
      if (id === 'other') throw new Error('offline fixture');
      return [{id:model, name:model, provider:id}];
    }
    async *stream() {
      calls++;
      yield {type:'finish', reason:{kind:'error', failure:overrideFailure?.() ?? {code:'SERVER', message:'injected failure'}}};
    }
  }
  await mount({name:'compact-fixture', inject:['llm'], apply(child) {
    let unregister;
    disconnect = () => unregister?.();
    register = () => {
      unregister?.();
      unregister = child.llm.registerAdapter([provider, 'other'], new Catalog());
    };
    register();
  }});
  const routes = new Map();
  ctx.provide('connection');
  ctx.set('connection', {fetch:{register(route) {
    routes.set(route.path, route);
    return () => routes.delete(route.path);
  }}});

  // Fill the real inbox to its cap: 100 exact variants with 10 occurrences each.
  const now = Date.now();
  const entries = Array.from({length:1000}, (_, seq) => {
    const sessionId = seq % 2 ? b : a;
    const error = errorSignature({code:'SERVER', status:502, message:'failure ' + (seq % 100)});
    return {id:sessionId + ':' + seq, sessionId, groupId:groupId(provider, model, error.fingerprint),
      provider, model, seq, turn:1, step:0, time:now - seq, error, boundary:true, outcome:'terminal',
      decision:{ruleId:null, action:'keep', source:'original', baseRetryable:true, retryable:true, canOverride:true, maxRetries}};
  });
  await writeFile(inboxFile, JSON.stringify({version:1, revision:1, visibilityRevision:0, entries, ignored:[]}));
  await mount(plugin, {stateFile});
  handle = await ctx.get('agents').create({sessionId:a, agentOptions:{provider, model}, meta:{cwd:dir}});
  const [route] = routes.values();
  assert.equal(routes.size, 1);
  async function request(query, body, status = 200) {
    const response = await route.fetch(new Request('http://local' + route.path + query, body && {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)
    }));
    const text = await response.text();
    assert.equal(response.status, status, text.slice(0, 180));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return {bytes:Buffer.byteLength(text), data:text ? JSON.parse(text) : null};
  }
  const read = async (query, body) => (await request(query, body)).data;
  const short = '?compact=1', inbox = '?errors=1&compact=1', session = short + '&session=' + a;
  const scopeA = inbox + '&session=' + a, scopeB = inbox + '&session=' + b;
  const poll = (query, previous, status) => request(query + '&cursor=' + previous.cursor, undefined, status);

  assert.deepEqual((await read('?catalog=providers')).providers, [{id:provider, name:provider}, {id:'other', name:'other'}]);
  assert.deepEqual(lookups, []);
  const catalog = await read('?catalog=1&provider=' + provider);
  assert.deepEqual(catalog.catalog, [{provider, providerName:provider, model, name:model}]);
  assert.deepEqual((await read('?catalog=1&provider=absent')).catalog, []);
  assert.deepEqual(lookups, [provider]);
  await request('?catalog=1&provider=other', undefined, 502);
  assert.deepEqual(await read('?catalog=1'), catalog);
  assert.deepEqual(lookups, [provider, 'other', provider, 'other']);
  console.log('PASS provider list avoids discovery; single-provider discovery and legacy catalog fallback');

  const full = await request('?errors=1'), compact = await request(inbox);
  const view = compact.data, previous = full.data;
  assert.equal(typeof view.cursor, 'string');
  assert.equal(view.sessionId, null);
  assert.equal(view.collectionError, null);
  assert.ok(!('groups' in view) && !('families' in view));
  assert.equal(previous.groups.length, 100);
  assert.equal(previous.families[0].count, 1000);
  const family = view.views.pending[0], original = previous.views.pending[0];
  assert.equal(family.count, 1000);
  assert.equal(family.variants.length, 100);
  for (const [i, group] of family.variants.entries()) {
    const source = original.variants[i];
    assert.deepEqual(group.error, source.error);
    assert.deepEqual(group.current, source.current);
    assert.deepEqual(group.latest, {sessionId:source.latest.sessionId});
    assert.deepEqual(group.occurrences, source.occurrences.map(({error, provider, model, groupId, boundary, ...rest}) => rest));
  }
  const unchanged = await poll(inbox, view, 204);
  assert.equal(unchanged.bytes, 0);
  assert.ok(compact.bytes < full.bytes / 2);
  console.log(`PASS 1000 events, response bytes: legacy=${full.bytes}, compact=${compact.bytes}, unchanged=${unchanged.bytes}`);

  const scoped = (await poll(scopeA, view)).data;
  assert.equal(scoped.sessionId, a);
  assert.equal(scoped.views.pending[0].count, 500);
  await poll(scopeA, scoped, 204);
  const other = (await poll(scopeB, scoped)).data;
  assert.equal(other.sessionId, b);
  assert.ok(other.views.pending[0].variants.every(group => group.occurrences.every(entry => entry.sessionId === b)));
  maxRetries = 9;
  register();
  const changed = (await poll(inbox, view)).data;
  assert.equal(changed.views.pending[0].variants[0].current.maxRetries, 9);
  await poll(inbox, changed, 204);
  console.log('PASS cursor keys include the session scope and live provider policy');

  const settings = await read('', {op:'model', revision:changed.revision, provider, model, maxRetries:4});
  assert.equal(settings.models.length, 1);
  const legacy = await read('?session=' + a);
  const brief = await read(session);
  assert.deepEqual(brief, {revision:legacy.revision, session:legacy.session});
  assert.equal(brief.session.source, 'model');
  const configured = (await poll(inbox, changed)).data;
  assert.equal(configured.views.pending[0].variants[0].current.maxRetries, 4);
  const saved = await read(session, {op:'session', sessionId:a, revision:brief.revision, maxRetries:2});
  assert.deepEqual(saved, await read(session));
  assert.deepEqual(Object.keys(saved).sort(), ['revision','session']);
  assert.equal(saved.session.maxRetries, 2);
  await request(session, {op:'session', sessionId:a, revision:brief.revision, maxRetries:3}, 409);
  console.log('PASS lightweight session GET/POST preserve effective settings and reject stale writes');

  const rule = {op:'error-rule', errorId:entries[0].groupId, scope:'session', sessionId:a, action:'keep', revision:saved.revision};
  const all = await read(short, rule);
  assert.equal(all.sessionId, null);
  assert.equal(all.rules[0].target, a);
  assert.equal(all.views.configured[0].count, 10);
  await poll(inbox, all, 204);
  const fromB = await read(scopeB);
  assert.deepEqual(fromB.rules, []);
  assert.deepEqual(fromB.views.configured, []);
  assert.deepEqual((await read('?errors=1&session=' + b)).rules, all.rules);
  await request(scopeB, {...rule,scope:'model',action:'allow',revision:all.revision}, 404);
  const modelRule = await read(session, {...rule, scope:'model', action:'deny', revision:all.revision});
  assert.equal(modelRule.sessionId, a);
  assert.deepEqual((await read(scopeB)).rules.map(rule => rule.scope), ['model']);
  const globalRule = await read(session, {...rule, scope:'global', action:'allow', confirmRisk:true, revision:modelRule.revision});
  assert.deepEqual((await read(scopeB)).rules.map(rule => rule.scope), ['model', 'global']);

  // All three rules match one signature. The session override hides the model
  // denial in configured errors, but not in the list of saved rules.
  const otherRules = (await poll(scopeB, fromB)).data;
  const originalView = structuredClone(globalRule);
  const deny = {action:'deny', scope:'model', text:'502 FAILURE'};
  const keep = {action:'keep', scope:'session'};
  const deniedRules = filterInbox(globalRule, 'rules', deny);
  assert.equal(deniedRules.total, 3);
  assert.equal(deniedRules.filtered, true);
  assert.deepEqual(deniedRules.items, [modelRule.rules.find(item => item.scope === 'model')]);
  assert.deepEqual(filterInbox(globalRule, 'rules', {action:'allow', scope:'global'}).items.map(item => item.target), ['*']);
  assert.deepEqual(filterInbox(globalRule, 'rules', keep).items, all.rules);
  assert.deepEqual(filterInbox(otherRules, 'rules', keep).items, []);
  assert.equal(filterInbox(globalRule,'rules',{scope:'global',text:provider+' '+a}).items.length,1);
  assert.equal(filterInbox(otherRules,'rules',{scope:'global',text:provider+' '+a}).items.length,0);
  assert.ok(Object.values(otherRules.ruleInfo).every(info=>info.count===0 && !info.history.length));
  assert.deepEqual(filterInbox(globalRule, 'configured', deny).items, []);
  assert.deepEqual(filterInbox(globalRule, 'configured', keep).items, all.views.configured);
  assert.deepEqual(globalRule, originalView);
  await poll(scopeA, globalRule, 204);

  const removed = await read(session, {op:'remove-error-rule', ruleId:all.rules[0].id, revision:globalRule.revision});
  assert.equal(removed.sessionId, a);
  assert.equal(removed.rules.length, 2);
  assert.deepEqual(filterInbox(removed, 'configured', keep).items, []);
  const deniedErrors = filterInbox(removed, 'configured', deny);
  assert.equal(deniedErrors.items.length, 1);
  assert.equal(deniedErrors.items[0].variants[0].current.ruleId, deniedRules.items[0].id);
  assert.equal(deniedErrors.items[0].variants[0].current.retryable, false);
  await poll(scopeA, removed, 204);
  console.log('PASS rule writes return the requested display scope, not the mutation target');
  console.log('PASS saved rule filters respect session isolation and distinguish overrides from effective denials');

  const hide = {op:'ignore-error', sessionId:a, errorId:entries[0].groupId, revision:removed.visibilityRevision};
  const hidden = await read(short, hide);
  assert.equal(hidden.sessionId, null);
  assert.equal(hidden.views.ignored[0].count, 1000);
  assert.equal(hidden.visibilityRevision, removed.visibilityRevision + 1);
  await request(short, hide, 409);
  await poll(inbox, hidden, 204);
  const expired = JSON.parse(await readFile(inboxFile, 'utf8'));
  for (const entry of expired.entries) entry.time -= ERROR_RETENTION_MS;
  await writeFile(inboxFile, JSON.stringify(expired));
  const pruned = (await poll(inbox, hidden)).data;
  assert.ok(pruned.inboxRevision > hidden.inboxRevision);
  assert.equal(pruned.views.ignored[0].summaryOnly, true);
  assert.equal(pruned.views.configured[0].summaryOnly, true);
  assert.deepEqual(pruned.views.ignored[0].variants[0].occurrences, []);
  const restored = await read(session, {op:'restore-error', familyKey:family.familyKey, revision:pruned.visibilityRevision});
  assert.equal(restored.sessionId, a);
  assert.deepEqual(restored.views.ignored, []);
  await poll(scopeA, restored, 204);
  console.log('PASS ignore, expiry, retained summaries and restoration invalidate conditional reads');

  let cancellation;
  const off = ctx.on('session/event', (sessionRef, event) => {
    if (sessionRef.id === a && event.type === 'llm/retry') {
      cancellation ??= read(session, {op:'cancel', sessionId:a, retryId:event.data.retryId});
    }
  });
  handle.agent.followup(llm.createUserMessage({content:[{type:'text', text:'cancel fixture'}], source:{kind:'user'}}));
  await handle.agent.whenIdle();
  off();
  const cancelled = await cancellation;
  assert.deepEqual(cancelled, await read(session));
  assert.equal(cancelled.session.active, null);
  await mount((await load('dsh-session-query')).default, {});
  const synced = await read(short, {op:'sync-errors', sessionId:a});
  assert.equal(synced.sessionId, null);
  assert.equal(synced.views.pending[0].count, 1);
  assert.equal(calls, 1);
  await poll(inbox, synced, 204);
  console.log('PASS compact cancellation prevents redelivery; sync preserves the selected scope');

  // Keep the same file revisions while exercising the real collector's write failure.
  await read(session, {op:'session', sessionId:a, revision:synced.revision, maxRetries:0});
  const beforeFailure = await read(inbox);
  const intact = await readFile(inboxFile, 'utf8');
  await writeFile(inboxFile, '{');
  handle.agent.followup(llm.createUserMessage({content:[{type:'text', text:'collector fixture'}], source:{kind:'user'}}));
  await handle.agent.whenIdle();
  await poll(inbox, beforeFailure, 500);
  await writeFile(inboxFile, intact);
  const failure = (await poll(inbox, beforeFailure)).data;
  assert.equal(failure.revision, beforeFailure.revision);
  assert.equal(failure.inboxRevision, beforeFailure.inboxRevision);
  assert.equal(beforeFailure.collectionError, null);
  assert.match(failure.collectionError, /写入失败/);
  await poll(inbox, failure, 204);
  console.log('PASS collection errors invalidate cursors even when both persisted revisions stay unchanged');

  // A real request was logged under a route that has since been removed.
  // A disconnected provider must not make the historical rule uneditable.
  const quota = amount => ({code:'AUTH',message:
    'Factory: Not enough quota to pre-consume for this request: ¥0.01 remaining, ¥'+amount+
    ' required (request-id=fixture) (HTTP 403, insufficient_user_quota)'});
  const historical = (failure, seq, boundary=true) => {
    const error=errorSignature(failure);
    return {id:a+':'+seq, sessionId:a, groupId:groupId(provider,model,error.fingerprint),
      provider, model, seq, turn:1, step:1, time:Date.now(), error, boundary, outcome:'terminal'};
  };
  const archived = [historical(quota(1),9001), historical(quota(2),9002),
    historical({code:'ABORTED',message:'cancelled'},9003), historical({code:'AUTH',message:'preparation'},9004,false)];
  // Only the older attempt actually reached request recovery. Newer preparation
  // failures displace it from the ten most recent visible occurrences.
  const mixedFailure={code:'AUTH',message:'same setup and request failure'};
  const mixed=Array.from({length:12},(_,i)=>historical(mixedFailure,9100+i,i===0));
  mixed.unshift({...historical(mixedFailure,9200,false),id:b+':9200',sessionId:b});
  const seed = JSON.parse(await readFile(inboxFile,'utf8'));
  seed.entries = [...mixed,...archived]; seed.ignored = []; seed.revision++;
  await writeFile(inboxFile,JSON.stringify(seed));
  disconnect();
  const offline = await read(scopeA);
  const variants = offline.views.pending.flatMap(f=>f.variants);
  const sample = variants.find(g=>g.id===archived[0].groupId);
  assert.equal(sample.providerAvailable,false);
  assert.equal(sample.current.canOverride,false);
  assert.equal(sample.canAllow,true);
  assert.equal(sample.requiresConfirmation,true);
  assert.equal(ruleEditor(sample,offline.rules,a,'pending').canAllow,true);
  const attempt = {op:'error-rule',scope:'model',action:'allow',sessionId:a,
    revision:offline.revision,errorId:sample.id};
  const mixedGroup = state => state.views.pending.flatMap(f=>f.variants).find(g=>g.id===mixed[0].groupId);
  const same=mixedGroup(offline);
  assert.equal(same.occurrences.length,10);
  assert.equal(same.canAllow,true);
  assert.equal(ruleEditor(same,offline.rules,a,'pending').canAllowFor('session'),true);
  const both=await read(inbox);
  const globalSample=mixedGroup(both);
  assert.equal(globalSample.latest.sessionId,b);
  const editor=ruleEditor(globalSample,both.rules,undefined,'pending');
  assert.equal(editor.canAllowFor('model'),true);
  assert.equal(editor.canAllowFor('global'),true);
  assert.equal(editor.canAllowFor('session'),false);
  assert.equal(mixedGroup(await read(scopeB)).canAllow,false);
  const otherScope={...attempt,errorId:same.id,sessionId:b,confirmRisk:true};
  await request(inbox,{...otherScope,scope:'session'},400);
  await request(scopeB,otherScope,400);
  console.log('PASS mixed request and setup failures retain only evidence within the selected scope');
  await request(scopeA,attempt,400);
  for (const entry of archived.slice(2)) {
    const group=variants.find(g=>g.id===entry.groupId);
    assert.equal(group.canAllow,false);
    await request(scopeA,{...attempt,errorId:entry.groupId,confirmRisk:true},400);
  }
  const allowed = await read(scopeA,{...attempt,confirmRisk:true});
  const savedQuota = allowed.rules.find(r=>r.error.code==='AUTH');
  assert.equal(savedQuota.error.status,403);
  assert.equal(allowed.ruleInfo[savedQuota.id].count,2);
  assert.equal(allowed.views.pending.flatMap(f=>f.variants).some(g=>g.id===sample.id),false);
  assert.equal(allowed.inboxRevision,offline.inboxRevision);
  assert.equal(calls,2);
  register();
  const online = (await poll(scopeA,allowed)).data;
  const current = online.views.configured.flatMap(f=>f.variants).find(g=>g.id===sample.id);
  assert.equal(current.providerAvailable,true);
  assert.equal(current.current.ruleId,savedQuota.id);
  console.log('PASS inactive route allows future confirmed 403 rules but not cancellation or pre-request overrides');

  const edit = (state,change={}) => ({op:'edit-error-rule',ruleId:savedQuota.id,revision:state.revision,
    scope:'model',target:savedQuota.target,action:'deny',...change});
  const denied = await read(scopeA,edit(online));
  const find = state=>state.rules.find(r=>r.id===savedQuota.id);
  assert.equal(find(denied).action,'deny'); assert.equal(find(denied).confirmedRisk,false);
  assert.equal(find(denied).createdAt,savedQuota.createdAt);
  assert.equal(denied.rules.length,online.rules.length);
  await request(scopeA,edit(online),409);
  await request(scopeA,edit(denied,{action:'allow'}),400);
  await request(scopeA,edit(denied,{scope:'session',target:b}),400);
  await request(scopeA,edit(denied,{ruleId:randomUUID()}),409);
  await request(scopeA,edit(denied,{target:JSON.stringify([provider,'invented'])}),400);
  await request(scopeA,edit(denied,{requestBoundary:true}),400);
  const duplicated=await read(scopeA,edit(denied,{scope:'session',target:a,copy:true}));
  const local=duplicated.rules.find(r=>r.scope==='session');
  assert.ok(local && local.id!==savedQuota.id);
  assert.equal(duplicated.rules.length,denied.rules.length+1);
  await request(scopeA,edit(duplicated,{scope:'session',target:a}),409);
  await request(scopeB,edit(duplicated,{ruleId:local.id,scope:'session',target:a}),409);
  await request(scopeB,{op:'remove-error-rule',ruleId:local.id,revision:duplicated.revision},409);
  const moved=await read(scopeA,edit(duplicated,{scope:'global',target:'*',action:'keep'}));
  assert.equal(find(moved).scope,'global');
  assert.equal(moved.rules.length,duplicated.rules.length);
  assert.equal(filterInbox(moved,'rules',{text:'403',scope:'global',action:'keep'}).items[0].id,savedQuota.id);
  console.log('PASS editing and copying rules keep stable identities, scoped targets and conflict protection');

  const withoutSamples=JSON.parse(await readFile(inboxFile,'utf8'));
  withoutSamples.entries=[]; withoutSamples.revision++;
  await writeFile(inboxFile,JSON.stringify(withoutSamples));
  const retained = await read(scopeA);
  assert.equal(retained.ruleInfo[local.id].count,0);
  assert.equal(retained.views.configured.length,0);
  const permit = edit(retained,{ruleId:local.id,scope:'session',target:a,action:'allow'});
  await request(scopeA,permit,400);
  const restoredRule=await read(scopeA,{...permit,confirmRisk:true});
  assert.equal(restoredRule.rules.find(r=>r.id===local.id).confirmedRisk,true);
  assert.equal(restoredRule.ruleInfo[local.id].count,0);
  assert.equal(restoredRule.inboxRevision,retained.inboxRevision);
  console.log('PASS configured rules remain editable by ID after the last error sample expires');

  // The next two attempts carry different pre-charge estimates. No sample is
  // added, even by history sync, and the official one-retry budget still wins.
  await read(session,{op:'session',sessionId:a,maxRetries:1,revision:restoredRule.revision});
  const beforeQuota=await read(scopeA), startCalls=calls;
  overrideFailure=()=>quota(10+calls);
  handle.agent.followup(llm.createUserMessage({content:[{type:'text',text:'limited quota fixture'}], source:{kind:'user'}}));
  await handle.agent.whenIdle();
  assert.equal(calls-startCalls,2);
  const afterQuota=await read(scopeA);
  assert.equal(afterQuota.inboxRevision,beforeQuota.inboxRevision);
  assert.equal(afterQuota.ruleInfo[local.id].count,0);
  const replay=await read(scopeA,{op:'sync-errors',sessionId:a});
  assert.equal(replay.ruleInfo[local.id].count,0);
  assert.equal(calls-startCalls,2);
  console.log('PASS confirmed quota rule retries with a finite budget and ignores changing amounts in live and replayed errors');
} finally {
  process.argv[1] = previousArg;
  await handle?.dispose();
  for (const fiber of fibers.reverse()) await fiber.dispose();
  await rm(dir, {recursive:true, force:true});
}
