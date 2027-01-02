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
exports.inboxQuery = sessionId => '?compact=1&errors=1&configured=rules' + (sessionId ? '&session=' + encodeURIComponent(sessionId) : '');

// Opening the panel rechecks the data, but must not dismiss a failed save.
exports.refreshFeedback = (previous, manual) => !manual && previous.error ? previous : {};

// The host acknowledges a cancellation request, not an idle session. Once
// another retry appears, the old notice must not return when it ends.
exports.retryFeedback = (previous, active) => {
  if (!active || !previous.saved?.cancel) return previous;
  const {cancel, ...saved} = previous.saved;
  return {...previous, saved};
};

// A background refresh must not reset a selection or an unsaved edit.
exports.sameSession = (before, after) => {
  if (!before || before.revision !== after.revision) return false;
  const a = before.session, b = after.session;
  return a.sessionId === b.sessionId && a.provider === b.provider && a.model === b.model
    && a.providerAvailable === b.providerAvailable
    && a.override === b.override && a.maxRetries === b.maxRetries && a.source === b.source
    && a.retryIntervalMs === b.retryIntervalMs && JSON.stringify(a.active) === JSON.stringify(b.active);
};

// A missing provider has no authoritative default. Explicit limits remain
// presets for future steps; an in-flight retry still has its own budget.
exports.sessionStatus = session => {
  const preset = session?.providerAvailable === false;
  const count = preset && session.source === 'provider' ? null : session?.maxRetries;
  const label = !session ? ['retrySettings']
    : session.active ? ['retryProgress', {retry:session.active.retry, total:session.active.maxRetries}]
    : preset ? ['retryPreset'] : count === 0 ? ['retryOff'] : ['retryCount', {count}];
  return {preset, count, label};
};

// The trigger may show an in-flight retry. The settings badge always refers
// to new steps, even when a new limit of zero has just been saved.
exports.nextStepLimit = ({preset, count}) => preset
  ? count === null ? ['presetPending'] : ['presetCount', {count}]
  : count === 0 ? ['nextOff'] : ['nextCount', {count}];

// Immediate saves are bound to the value and revision at open. A reordered
// catalog may move a choice, never transfer its highlight to another value.
exports.menuSelection = (matches, intent, value, revision) => {
  const stale = !intent || intent.value !== value || intent.revision !== revision;
  const index = stale ? -1 : matches.findIndex(item => item.value === intent.active);
  function move(delta) {
    if (stale || !matches.length) return;
    if (index < 0) return matches[delta > 0 ? 0 : matches.length - 1].value;
    return matches[(index + delta + matches.length) % matches.length].value;
  }
  return {stale, index, move};
};

// A pristine model editor follows the live rule. A draft must never silently
// acquire a newer revision and overwrite a change made from the list.
exports.modelDraft = (current, draft) => {
  const amount = draft?.amount ?? String(current ?? 3);
  const changed = amount !== '' && Number(amount) !== current;
  const conflict = !!draft && draft.base !== current;
  return {amount, conflict, canSave:changed && !conflict};
};

const unconfirmed = (rule, info) => rule?.action === 'allow' && !rule.confirmedRisk && !!info.requiresConfirmation;
const ruleDestination = (info, scope, target) => info?.targets?.find(item=>item.scope===scope && item.target===target);

exports.errorLabels = ({code,status,message,fingerprint}) => {
  const title = status == null ? code : code+' · HTTP '+status;
  return {title, detail:title+' · '+message, short:fingerprint ? title+' · #'+fingerprint.slice(0,8) : title};
};

function storedModel(target) {
  try {
    const pair = JSON.parse(target);
    return Array.isArray(pair) && pair.length===2 && pair.every(id=>typeof id==='string' && id) ? pair : null;
  } catch { return null; }
}

// Observed errors use the route and session captured when the dialog opened.
// Saved edits and removals instead carry the exact stored target.
exports.ruleTargetLabel = ({scope,target,sessionId}, group) => {
  if (scope==='global') return ['allTargets'];
  if (scope==='session') return ['sessionTarget',{id:target ?? sessionId}];
  const pair = target===undefined ? [group.provider,group.model] : storedModel(target);
  return pair ? ['modelTarget',{provider:pair[0],model:pair[1]}] : ['storedModelTarget',{target}];
};

exports.confirmationView = ({input,group,previousAction}, revision, status, ruleInfo) => {
  const removing = input.op==='remove-error-rule', editing = input.op==='edit-error-rule';
  const moving = editing && (input.scope!==group.scope || input.target!==group.target);
  const selected = removing ? group : input;
  const target = exports.ruleTargetLabel(selected,group);
  const source = editing ? {target:exports.ruleTargetLabel(group),action:group.action}
    : previousAction ? {target,action:previousAction} : null;
  // A request may expire without a settings change. Recheck only the exact
  // saved approval against the full snapshot, never a filtered page or history count.
  const info = ruleInfo?.[input.ruleId];
  const lostEvidence = editing && ruleInfo!==undefined && (info?.protected || ruleDestination(info,input.scope,input.target)?.canAllow!==true);
  const stale = input.revision!==revision || [400,404,409].includes(status) || lostEvidence;
  return {removing, stale, source, target, action:selected.action,
    transfer:moving ? input.copy ? 'copyRule' : 'moveRule' : null, error:exports.errorLabels(group.error).detail};
};

exports.ruleWarnings = (group, scope, session) => {
  const notes = [];
  if (group.providerAvailable===false) notes.push(['missingPolicy']);
  if (group.current?.maxRetries===0) notes.push(['budgetZero',{session}]);
  if (notes.length && (scope==='model' || scope==='global')) notes.push([scope==='model' ? 'otherModelRequests' : 'otherRequests']);
  return notes;
};

// Eligibility needs both policy and budget; only the recorded outcome says what ran.
exports.retryDecisionLabel = decision => decision
  ? [decision.retryable && decision.maxRetries>0 ? 'canRetry' : 'cannotRetry', {count:decision.maxRetries}] : null;

// Saved rules retain their own signature even when moved or copied. Only
// the normalized AUTH template from ruleSignature ignores a changing amount.
const quotaTemplate = error => error.code === 'AUTH' && error.status === 403 &&
  /^(?:Factory: )?Not enough quota to pre-consume for this request: \[已脱敏\] remaining, [¥￥$]\[金额\] required \(request-id=\[(?:请求)?标识\]\) \(HTTP 403, insufficient_user_quota\)$/i.test(error.message);

// Different tabs can show the same error fingerprint for different sessions.
// The editor must also reset when a refresh changes its target or saved action.
exports.ruleEditor = (group, rules, sessionId, view, ruleInfo) => {
  const session = sessionId || group.latest.sessionId;
  const model = group.provider && group.model && JSON.stringify([group.provider, group.model]);
  const targets = {model, session, global:'*'};
  const scopes = Object.keys(targets).filter(scope=>targets[scope]);
  const matched = {};
  const canAllow = !group.protected && (group.canAllow ?? group.current?.canOverride ?? false);
  let current;
  for (const rule of rules) {
    if (rule.id && rule.id === group.current?.ruleId) current = rule;
    if (!targets[rule.scope] || rule.target !== targets[rule.scope]) continue;
    if (matched[rule.scope]?.error.fingerprint === group.error.fingerprint) continue;
    if (rule.error.fingerprint === group.error.fingerprint) matched[rule.scope] = rule;
    else if (rule.error.fingerprint === group.ruleFingerprint) matched[rule.scope] ??= rule;
  }
  const saved = Object.fromEntries(Object.entries(matched).map(([scope,rule]) => [scope,rule.action]));
  function canAllowFor(scope) {
    if (group.protected || !scopes.includes(scope)) return false;
    if (canAllow && (scope !== 'session' || group.canAllowInSession !== false)) return true;
    // A saved template can have a visible request at another amount. Never
    // borrow its evidence for a new target or a higher-priority exact rule.
    const rule = matched[scope];
    if (!rule) return false;
    const info = rule.id && ruleInfo?.[rule.id];
    return !info?.protected && (rule.requestBoundary === true || (rule.requestBoundary === undefined && rule.action === 'allow')
      || ruleDestination(info, scope, rule.target)?.canAllow === true);
  }
  // A missing route must not default to a wider (global) write.
  const scope = !model ? (session ? 'session' : '')
    : saved.session ? 'session' : saved.model ? 'model' : saved.global ? 'global' : 'model';
  const key = JSON.stringify([view, group.id, session, model, !!group.summaryOnly, saved.session, saved.model, saved.global]);
  return {session, scope, scopes, saved, key, canAllow, canAllowFor, unconfirmed:unconfirmed(current, group),
    usesTemplate:scope => !!group.ruleFingerprint && matched[scope]?.error.fingerprint !== group.error.fingerprint,
    canSave:(scope,action) => scopes.includes(scope) && !!action && saved[scope]!==action};
};

// Use stable scope + target pairs. Never infer a target from the first record
// after a refresh or silently move a rule onto an existing one.
exports.savedEditor = (rule, info, rules, draft, revision) => {
  const scope = draft?.scope ?? rule.scope;
  const action = draft?.action ?? rule.action;
  const target = draft?.target ?? rule.target;
  const destination = ruleDestination(info, scope, target);
  const moving = scope!==rule.scope || target!==rule.target;
  const collision = moving && rules.some(item=>item.id!==rule.id && item.scope===scope
    && item.target===target && item.error.fingerprint===rule.error.fingerprint);
  const allowed = value => value==='keep' || (!info.protected && (value==='deny' || (value==='allow' && !!destination?.canAllow)));
  const pending = unconfirmed(rule, info);
  const conflict = !!draft && revision !== undefined && draft.revision !== revision;
  const canSave = !!destination && !conflict && !collision && allowed(action) && (moving || action!==rule.action || pending);
  const confirm = action==='allow' && (scope==='global' || info.requiresConfirmation);
  return {scope,target,action,moving,conflict,collision,missingTarget:!destination,allowed,canSave,confirm,
    unconfirmed:pending, usesTemplate:quotaTemplate(rule.error),
    input:{op:'edit-error-rule',ruleId:rule.id,scope,target,action,copy:moving && !!draft?.copy}};
};

// Only the unfiltered snapshot bounds the lifetime of an editor, not which
// five cards happen to be mounted. Selections never include risk consent.
exports.inboxDrafts = (drafts, data) => {
  if (!drafts.size) return drafts;
  const kept = new Map();
  if (!data) return kept;
  const {sessionId, revision, rules} = data;
  for (const rule of rules) {
    const draft = drafts.get(rule.id), info = data.ruleInfo?.[rule.id];
    if (!draft || !info || draft.sessionId !== sessionId) continue;
    // Keep the conflict/expired-target warning, not the old write intent.
    if (draft.revision !== revision) kept.set(rule.id, {sessionId, revision:draft.revision});
    else {
      const edit = exports.savedEditor(rule, info, rules, draft);
      if (edit.missingTarget) kept.set(rule.id, {sessionId, revision, target:''});
      else if (edit.allowed(edit.action)) kept.set(rule.id, draft);
    }
  }
  for (const view of ['pending','ignored']) for (const family of data.views?.[view] ?? []) {
    const key = view + family.familyKey, selected = drafts.get(key);
    for (const group of family.variants) {
      if (selected?.id === group.id && selected.sessionId === sessionId && selected.revision === revision
        && selected.session === (sessionId || group.latest.sessionId)) kept.set(key, selected);
      const id = view + group.id, draft = drafts.get(id);
      if (!draft || draft.sessionId !== sessionId || draft.revision !== revision) continue;
      const editor = exports.ruleEditor(group, rules, sessionId, view, data.ruleInfo);
      if (draft.key !== editor.key || !editor.scopes.includes(draft.scope)) continue;
      if (draft.action === 'allow' && !editor.canAllowFor(draft.scope)) continue;
      if (group.protected && draft.action === 'deny') continue;
      kept.set(id, draft);
    }
  }
  return kept;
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
