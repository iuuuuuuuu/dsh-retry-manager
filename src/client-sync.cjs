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
  for (const rule of rules) {
    if (rule.target === targets[rule.scope] && rule.error.fingerprint === group.error.fingerprint) {
      saved[rule.scope] = rule.action;
    }
  }
  const scope = saved.session ? 'session' : saved.model ? 'model' : saved.global ? 'global' : 'model';
  const key = JSON.stringify([view, group.id, session, saved.session, saved.model, saved.global]);
  return {session, scope, saved, key, canSave:(scope, action) => !!action && saved[scope] !== action};
};
