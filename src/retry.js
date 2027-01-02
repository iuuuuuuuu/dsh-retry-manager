import { effectivePolicy } from './policy.js';
import { errorSignature } from './errors.js';
import { decideFailure, executionPolicy, NEVER_OVERRIDE } from './rules.js';

// Refresh before an attempt can reach collection. Do not freeze a budget here:
// a local save before the first failure must still take effect.
export function createStepRefresh(store, lifetime, warn, collector) {
  let issued = 0, settled = 0, warned = false;
  return async (payload, next) => {
    // The Host has selected this model already. Later listeners can select
    // a different model for the next step, or throw before a header exists.
    collector?.prepare(payload);
    const {signal} = payload;
    const decision = await next();
    if (decision.kind !== 'enter' || signal.aborted || lifetime.aborted) return decision;
    const active = AbortSignal.any([signal, lifetime]);
    const order = ++issued;
    let failed = false;
    try {
      await store.refreshForStep(active);
    } catch {
      failed = true;
    }
    // A late success must not clear a newer warning, nor a late failure raise one.
    if (active.aborted || order < settled) return decision;
    settled = order;
    if (failed && !warned) warn('重试配置读取失败，沿用上次有效设置。请检查配置文件和存储权限。');
    warned = failed;
    return decision;
  };
}

// The official executor alone owns retry IDs, budgets, persistence and backoff.
// Capture one policy AND rule set for a failed step; edits affect the NEXT step.
export async function installExecutor(ctx, store, officialApply, collector) {
  ctx.on('agent/pre-step', createStepRefresh(store, ctx.fiber.signal, message => ctx.logger.warn(message), collector));
  const steps = new WeakMap();
  const adapter = new Proxy(ctx, {
    get(target, key) {
      if (key !== 'on') return Reflect.get(target, key, target);
      return (event, listener, options) => {
        if (event !== 'agent/request-finish') return target.on(event, listener, options);
        return target.on(event, (payload, next) => {
          // A retry here discards even a successful response. Never intercept non-errors.
          if (payload.reason.kind !== 'error') return next();
          if (payload.signal.aborted) return;
          const session = payload.agent.session;
          const { provider, model } = payload.config;
          const { failure } = payload.reason;
          let captured = steps.get(session);
          if (!captured || captured.turn !== payload.turn || captured.step !== payload.step) {
            const snapshot = store.retrySnapshot(session.id, provider, model);
            const resolved = effectivePolicy(snapshot, session.id, provider, model, payload.retryPolicy);
            const rules = snapshot.errorRules;
            captured = {turn:payload.turn, step:payload.step, policy:resolved.policy, rules, execution:executionPolicy(resolved.policy, rules)};
            steps.set(session, captured);
          }
          const decision = decideFailure(captured.rules, errorSignature(failure), session.id, provider, model,
            failure, captured.policy, payload.retryPolicy !== undefined);
          collector?.recover(payload, decision);
          if (NEVER_OVERRIDE.has(failure.code)) return next();
          if (decision.action === 'deny') return;
          if (!decision.retryable) return next();
          return listener({...payload, reason:{...payload.reason, failure:decision.failure}, retryPolicy:captured.execution}, next);
        }, options);
      };
    }
  });
  await officialApply(adapter, {});
}
