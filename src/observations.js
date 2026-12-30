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
  function remember(session, event, route, previous) {
    const data = event.data;
    const failure = attemptFailure(event);
    if (failure) {
      const signature = errorSignature(failure);
      return {id:session.id+':'+event.seq, groupId:groupId(route?.provider ?? '', route?.model ?? '', signature.fingerprint),
        sessionId:session.id, provider:route?.provider ?? '', model:route?.model ?? '', turn:data.turn, step:data.step,
        seq:event.seq, time:event.time, error:signature, boundary:true, outcome:'observed'};
    }
    if (event.type === 'llm/retry' || event.type === 'llm/retry-started') {
      if (previous?.turn === data.turn && previous.step === data.step) {
        return {...previous, outcome:event.type === 'llm/retry' ? 'scheduled' : 'retrying'};
      }
    }
    if (event.type === 'turn/end' && data.reason?.kind === 'error') {
      const signature = errorSignature(data.reason.error);
      if (previous?.turn === data.turn && previous.error.fingerprint === signature.fingerprint) {
        return {...previous, outcome:'terminal'};
      }
      // Preparation/middleware errors do not necessarily cross the request recovery hook.
      return {id:session.id+':'+event.seq, groupId:groupId(route?.provider ?? '', route?.model ?? '', signature.fingerprint),
        sessionId:session.id, provider:route?.provider ?? '', model:route?.model ?? '', turn:data.turn, step:previous?.turn === data.turn ? previous.step : 0,
        seq:event.seq, time:event.time, error:signature, boundary:false, outcome:'terminal'};
    }
  }
  return {
    observe(session, event) {
      if (event.type === 'step/start' || event.type === 'turn/start') { live.delete(session); return; }
      if (!['assistant/attempt', 'llm/retry', 'llm/retry-started', 'turn/end'].includes(event.type)) return;
      const route = session.requestHeader()?.config;
      const value = remember(session, event, route, live.get(session));
      if (value) live.set(session, capture(value, write));
    },
    recover(payload, decision) {
      const session = payload.agent.session;
      const value = live.get(session);
      if (!value || value.turn !== payload.turn || value.step !== payload.step) return;
      const {failure: ignored, ...facts} = decision;
      live.set(session, capture({...value, decision:facts}, write));
    },
    async sync(sessionId) {
      const query = ctx.get('sessionQuery');
      if (!query) throw new Error('当前宿主没有被动会话读取能力；仍会自动收集新错误。');
      const observation = await query.observeSession(sessionId, {projectionMode:'none'});
      const batch = [];
      const enqueue = value => batch.push(value);
      try {
        const session = {id:sessionId}; let route, previous;
        const {events, inheritedEventCount} = observation;
        const start = Math.max(inheritedEventCount, events.length-2000);
        // The first attempt can inherit a route from before the replay window.
        for (let i = start - 1; i >= 0; i--) {
          if (events[i].type === 'request/header') { route = events[i].data.header.config; break; }
        }
        for (let i = start; i < events.length; i++) {
          const event = events[i];
          if (event.type === 'request/header') route = event.data.header.config;
          if (event.type === 'step/start' || event.type === 'turn/start') previous = undefined;
          const value = remember(session, event, route, previous);
          if (value) previous = capture(value, enqueue);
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
