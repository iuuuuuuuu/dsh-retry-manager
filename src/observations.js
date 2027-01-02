import { errorSignature, groupId } from './errors.js';

// Only terminal model failure facts are read. Text/reasoning/tool deltas are never retained.
export function attemptFailure(event) {
  if (event.type !== 'assistant/attempt') return;
  const stream = event.data.stream ?? [];
  for (let i = stream.length - 1; i >= 0; i--) {
    const record = stream[i];
    const chunk = record.type === 'chunk' ? record.chunk : undefined;
    if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') return chunk.reason.failure;
  }
}

function routeOf(value) {
  if (value?.provider && value.model) return {provider:value.provider, model:value.model};
}
function sameRoute(left, right) {
  return left?.provider === right?.provider && left?.model === right?.model;
}

const HISTORY_LIMIT = 2000;
const markers = new Set([
  'model/selection', 'request/header', 'turn/start', 'step/start', 'step/end',
  'agent/inbox/spliced', 'assistant/message', 'tool/result'
]);
const observed = new Set([...markers, 'assistant/attempt', 'llm/retry', 'llm/retry-started', 'turn/end']);
// Session recovery supplies these results for calls left open by a failed step.
const interruptedTools = new Set(['TOOL_NOT_STARTED', 'TOOL_OUTCOME_UNKNOWN']);

// Model capture precedes prompt assembly and step/start. Until the step is
// admitted, the Host still reports the previous step number (initially zero).
function propose(state, turn, step, route) {
  state.active = {turn,step:step-1,route};
  state.next = {turn,step,route};
  state.previous = state.outside = undefined;
}

function mark(state, {type,data}) {
  const {active,next} = state;
  if (type === 'model/selection') {
    state.pending = routeOf(data);
  } else if (type === 'request/header') {
    state.header = routeOf(data.header.config);
    if (active && state.header) { active.route = state.header; active.requested = true; }
    if (sameRoute(state.pending,state.header)) state.pending = undefined;
  } else if (type === 'turn/start') {
    propose(state,data.turn,1,state.pending ?? state.current?.() ?? state.header);
  } else if (type === 'agent/inbox/spliced') {
    // A pure removal claims input for preparation; canceled removals do not.
    if (next && data.removedCount > 0) {
      if (data.outcome === 'canceled') next.ambiguous = false;
      else propose(state,next.turn,next.step,state.pending ?? state.current?.() ?? next.route);
    }
  } else if (type === 'step/end') {
    // step/end also runs on failure. Do not move an error to a hypothetical
    // continuation until a claim, pre-step or step/start confirms it.
    state.next = {turn:data.turn,step:data.step+1,route:state.pending ?? state.header ?? active?.route};
    // A fully answered tool batch may lead to an empty (unlogged) claim.
    // A cold reader cannot distinguish its pre-step failure from a late error
    // in the old step. Do not let the old header overwrite a known live route.
    if (active?.unanswered?.size === 0 && state.pending && !sameRoute(active.route,state.pending)) {
      state.next.ambiguous = true;
    }
  } else if (type === 'step/start') {
    state.active = next?.turn === data.turn && next.step === data.step ? next
      : {turn:data.turn,step:data.step,route:state.pending ?? state.current?.() ?? state.header};
    state.previous = state.outside = state.next = undefined;
  } else if (type === 'assistant/message') {
    state.previous = state.outside = undefined;
    if (!active || active.turn !== data.turn || active.step !== data.step) return;
    active.requested = true;
    if (state.current || data.interrupted || data.message.role !== 'assistant') return;
    // Only replay needs to pair calls. Keep IDs, never arguments or output.
    for (const block of data.message.content) {
      if (block.type === 'tool-call') (active.unanswered ??= new Set()).add(block.id);
    }
  } else if (type === 'tool/result' && active?.unanswered && active.turn === data.turn && active.step === data.step) {
    // An ordinary failure (even with a structured error) can still continue.
    const {message,error} = data;
    if (message.role === 'tool' && message.toolCallId === message.source?.callId && !interruptedTools.has(error?.code)) {
      active.unanswered.delete(message.toolCallId);
    }
  }
}

// Reconstruct only the open step’s routing markers, including its pre-start
// selection. No out-of-window ID, outcome, decision or rule check is imported.
function beforeWindow(events, start) {
  const state = {};
  let from = start, opened = false;
  while (from > 0 && events[from-1].type !== 'turn/end') {
    const {type} = events[--from];
    if (type === 'turn/start' || (opened && type === 'step/end')) break;
    if (type === 'step/start') opened = true;
  }
  for (let i = from-1; i >= 0; i--) {
    const event = events[i];
    if (event.type === 'request/header') state.header ??= routeOf(event.data.header.config);
    if (event.type === 'model/selection') state.pending ??= routeOf(event.data);
    if (state.header && (state.pending || event.type === 'turn/start' || event.type === 'step/end')) break;
  }
  for (let i = from; i < start; i++) {
    const event = events[i];
    if (markers.has(event.type)) mark(state,event);
    else if (event.type === 'assistant/attempt') state.outside = event;
  }
  return state;
}

export function createCollector(ctx, inbox, store) {
  const live = new WeakMap();
  let error = null;
  const pending = new Set();
  const write = value => {
    const task = inbox.record(value).catch(() => { error = '错误收件箱写入失败；重试策略未改变，请检查存储权限后重新加载插件。'; })
      .finally(() => pending.delete(task));
    pending.add(task);
    return task;
  };
  function capture(value, record) {
    // Keep a skipped attempt as the owner of its follow-ups, even if the rule
    // is removed mid-step. A new attempt or a different terminal error starts fresh.
    if (value.skipped || store?.hasErrorRule(value)) {
      return {skipped:true, turn:value.turn, step:value.step, error:{fingerprint:value.error.fingerprint}};
    }
    record(value);
    return value;
  }
  function remember(sessionId, event, state) {
    const data = event.data;
    const {previous,header,pending,active,outside} = state;
    if (event.type === 'llm/retry' || event.type === 'llm/retry-started') {
      if (previous?.turn === data.turn && previous.step === data.step) {
        return {...previous, outcome:event.type === 'llm/retry' ? 'scheduled' : 'retrying'};
      }
      return;
    }
    const terminal = event.type === 'turn/end' && data.reason?.kind === 'error';
    const failure = terminal ? data.reason.error : attemptFailure(event);
    if (!failure) return;
    const signature = errorSignature(failure);
    if (terminal) {
      if (previous?.turn === data.turn && previous.error.fingerprint === signature.fingerprint) {
        return {...previous, outcome:'terminal'};
      }
      // Never import an earlier/inherited attempt or update its ID via a follow-up.
      if (!previous && outside?.data.turn === data.turn) {
        const prior = attemptFailure(outside);
        if (prior && errorSignature(prior).fingerprint === signature.fingerprint) return;
      }
    }
    const current = active?.turn === data.turn ? active : undefined;
    const choice = current ? current.route : pending;
    // An attempt uses the request envelope. Preparation can fail before it changes.
    const route = terminal
      ? state.hints?.get(event.seq) ?? (state.next?.ambiguous ? undefined : choice ?? header)
      : header ?? choice;
    const {provider='', model=''} = route ?? {};
    const step = data.step ?? current?.step ?? (previous?.turn === data.turn ? previous.step : 0);
    return {id:sessionId+':'+event.seq, groupId:groupId(provider,model,signature.fingerprint),
      sessionId, provider, model, turn:data.turn, step, seq:event.seq, time:event.time, error:signature,
      boundary:!terminal, outcome:terminal ? 'terminal' : 'observed'};
  }
  function collect(state, sessionId, event, record) {
    if (markers.has(event.type)) return mark(state,event);
    if (event.type === 'assistant/attempt') {
      if (state.active) state.active.requested = true;
      state.previous = state.outside = undefined;
    }
    const value = remember(sessionId,event,state);
    if (value) {
      // A skipped preparation may have no persisted route (initial options,
      // or an empty inbox claim). Save only the route, not the rule verdict.
      if (state.current && value.boundary === false && !state.active?.requested && state.active?.route) {
        (state.hints ??= new Map()).set(event.seq,state.active.route);
      }
      state.previous = capture(value,record);
    }
    if (event.type === 'turn/end') {
      state.active = state.previous = state.outside = state.next = undefined;
    }
  }
  function liveState(session) {
    let state = live.get(session);
    if (!state) {
      state = {header:routeOf(session.requestHeader()?.config),
        current:() => routeOf(ctx.agents?.get(session.id)?.model.current())};
      live.set(session,state);
    }
    return state;
  }
  return {
    prepare({agent, modelSelection, turn, step}) {
      const route = routeOf(modelSelection);
      if (route) propose(liveState(agent.session),turn,step,route);
    },
    observe(session, event) {
      const hints = live.get(session)?.hints;
      if (hints?.size) {
        for (const seq of hints.keys()) {
          if (seq > event.seq - HISTORY_LIMIT) break;
          hints.delete(seq);
        }
      }
      if (observed.has(event.type)) collect(liveState(session),session.id,event,write);
    },
    recover(payload, decision) {
      const session = payload.agent.session;
      const state = live.get(session);
      const value = state?.previous;
      if (!value || value.turn !== payload.turn || value.step !== payload.step) return;
      const {failure: ignored, ...facts} = decision;
      state.previous = capture({...value, decision:facts}, write);
    },
    async sync(sessionId) {
      const query = ctx.get('sessionQuery');
      if (!query) throw new Error('当前宿主没有被动会话读取能力；仍会自动收集新错误。');
      const observation = await query.observeSession(sessionId, {projectionMode:'none'});
      const batch = [];
      const enqueue = value => batch.push(value);
      try {
        const {events, inheritedEventCount} = observation;
        const start = Math.max(inheritedEventCount, events.length-HISTORY_LIMIT);
        if (start < events.length) {
          const state = beforeWindow(events,start);
          if (observation.source === 'live') state.hints = live.get(ctx.agents?.get(sessionId)?.session)?.hints;
          for (let i = start; i < events.length; i++) {
            if (observed.has(events[i].type)) collect(state,sessionId,events[i],enqueue);
          }
        }
      } finally { observation[Symbol.dispose](); }
      try { await inbox.recordMany(batch); }
      catch (cause) { throw new Error('历史错误写入失败，请检查收件箱文件及存储权限；重试策略未改变。', {cause}); }
      await this.drain();
    },
    status: () => error,
    async drain() { await Promise.allSettled([...pending]); await inbox.drain(); }
  };
}
