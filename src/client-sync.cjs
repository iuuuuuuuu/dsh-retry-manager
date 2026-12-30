// One request at a time. The caller owns payloads, save revisions and scope.
exports.watch = function watch({read, accept, reject, interval, page, clock = globalThis, suspended = false}) {
  let closed = false, timer, current, queued = false;
  function cancel() {
    clock.clearTimeout(timer);
    current?.abort();
    current = undefined;
    queued = false;
  }
  function schedule() {
    if (!closed && !suspended && interval && !page.hidden) timer = clock.setTimeout(refresh, interval);
  }
  async function refresh() {
    if (closed || page.hidden) return;
    if (suspended || current) { queued = true; return; }
    clock.clearTimeout(timer);
    const request = new AbortController();
    current = request;
    try {
      const next = await read(request.signal);
      if (!request.signal.aborted && !queued) accept(next);
    } catch (error) {
      if (!request.signal.aborted && !queued) reject(error);
    } finally {
      if (current === request) {
        current = undefined;
        if (queued) { queued = false; refresh(); }
        else schedule();
      }
    }
  }
  function visibility() {
    if (page.hidden) cancel();
    else refresh();
  }
  page.addEventListener('visibilitychange', visibility);
  refresh();
  return {
    refresh,
    suspend() { suspended = true; cancel(); },
    resume() {
      if (closed) return;
      suspended = false;
      if (queued) { queued = false; refresh(); }
      else schedule();
    },
    close() {
      closed = true; cancel(); page.removeEventListener('visibilitychange', visibility);
    }
  };
};

exports.sessionInterval = running => running ? 1500 : 0;

// A background refresh must not reset a selection or an unsaved edit.
exports.sameSession = (before, after) => {
  if (!before || before.revision !== after.revision) return false;
  const a = before.session, b = after.session;
  return a.sessionId === b.sessionId && a.provider === b.provider && a.model === b.model
    && a.override === b.override && a.maxRetries === b.maxRetries && a.source === b.source
    && a.retryIntervalMs === b.retryIntervalMs && JSON.stringify(a.active) === JSON.stringify(b.active);
};

// A pristine model editor follows the live rule. A draft must never silently
// acquire a newer revision and overwrite a change made from the list.
exports.modelDraft = (current, draft) => {
  const amount = draft?.amount ?? String(current ?? 3);
  const changed = amount !== '' && Number(amount) !== current;
  const conflict = !!draft && draft.base !== current;
  return {amount, conflict, canSave:changed && !conflict};
};

// Different tabs can show the same error fingerprint for different sessions.
// The editor must also reset when a refresh changes its target or saved action.
exports.ruleEditor = (group, rules, sessionId, view) => {
  const session = sessionId || group.latest.sessionId;
  const targets = {session, model:JSON.stringify([group.provider, group.model]), global:'*'};
  const saved = {};
  const canAllow = !group.protected && (group.canAllow ?? group.current?.canOverride ?? false);
  for (const rule of rules) {
    if (rule.target !== targets[rule.scope]) continue;
    if (rule.error.fingerprint === group.error.fingerprint) saved[rule.scope] = rule.action;
    else if (rule.error.fingerprint === group.ruleFingerprint) saved[rule.scope] ??= rule.action;
  }
  const scope = saved.session ? 'session' : saved.model ? 'model' : saved.global ? 'global' : 'model';
  const key = JSON.stringify([view, group.id, session, saved.session, saved.model, saved.global]);
  return {session, scope, saved, key, canAllow,
    canAllowFor:value=>canAllow && (value!=='session' || group.canAllowInSession!==false),
    canSave:(scope,action) => !!action && saved[scope]!==action};
};

// Use stable scope + target pairs. Never infer a target from the first record
// after a refresh or silently move a rule onto an existing one.
exports.savedEditor = (rule, info, rules, draft) => {
  const scope = draft?.scope ?? rule.scope;
  const action = draft?.action ?? rule.action;
  const target = draft?.target ?? rule.target;
  const destination = info.targets.find(item=>item.scope===scope && item.target===target);
  const moving = scope!==rule.scope || target!==rule.target;
  const collision = moving && rules.some(item=>item.id!==rule.id && item.scope===scope
    && item.target===target && item.error.fingerprint===rule.error.fingerprint);
  const allowed = value => value==='keep' || (!info.protected && (value==='deny' || (value==='allow' && !!destination?.canAllow)));
  const canSave = !!destination && !collision && allowed(action) && (moving || action!==rule.action);
  const confirm = action==='allow' && (scope==='global' || info.requiresConfirmation);
  return {scope,target,action,moving,collision,missingTarget:!destination,allowed,canSave,confirm,
    input:{op:'edit-error-rule',ruleId:rule.id,scope,target,action,copy:moving && !!draft?.copy}};
};

// Filter the snapshot, not individual rendered pages. A saved deny is different
// from a keep rule that happened not to retry under the provider policy.
const actionWords = {deny:'拒绝重试 不重试 deny retry', allow:'允许重试 allow retry', keep:'采用原始策略 保持原规则 keep original policy'};
const scopeWords = {session:'会话 对话 session',model:'提供商 模型 provider model',global:'全局 global'};

exports.filterInbox = function filterInbox(data, tab, {text='', action='', scope=''} = {}) {
  const rules = tab === 'rules';
  const byRule = rules || tab === 'configured';
  const source = (rules ? data?.rules : data?.views?.[tab]) ?? [];
  const words = text.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const filtered = words.length > 0 || (byRule && !!(action || scope));
  if (!filtered) return {items:source, total:source.length, filtered};

  function matches(error, target, kind, level) {
    if (byRule && ((action && kind !== action) || (scope && level !== scope))) return false;
    if (!words.length) return true;
    const fields = [error.code, error.status && 'HTTP '+error.status, error.message, target];
    if (byRule) fields.push(actionWords[kind], scopeWords[level]);
    const query = fields.join(' ').toLocaleLowerCase();
    return words.every(word => query.includes(word));
  }

  if (rules) {
    const items = source.filter(rule => {
      if (matches(rule.error,rule.target,rule.action,rule.scope)) return true;
      // All terms must describe the same visible record, not unrelated sessions.
      return words.length && data.ruleInfo?.[rule.id]?.history.some(entry => matches(rule.error,
        [rule.target,entry.provider,entry.model,entry.sessionId].join(' '),rule.action,rule.scope));
    });
    return {items, total:source.length, filtered};
  }
  const items = [];
  for (const family of source) {
    // A family may include both denied and allowed variants. Never match a
    // keyword in one variant and an action in another, or edit a hidden variant.
    const variants = family.variants.filter(group => matches(group.error,
      [group.provider, group.model, group.latest.sessionId].join(' '), group.current.action, group.current.source));
    if (!variants.length) continue;
    if (variants.length === family.variants.length) { items.push(family); continue; }
    items.push({...family, variants, count:variants.reduce((n, v) => n + v.count, 0),
      lastSeen:Math.max(...variants.map(v=>v.lastSeen)), summaryOnly:variants.every(v => v.summaryOnly)});
  }
  return {items, total:source.length, filtered};
};
