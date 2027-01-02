import { createHash } from 'node:crypto';
import { z } from 'zod';
import { BLOCKED_CODES, normalizeRetryFailure } from './policy.js';

export const NEVER_OVERRIDE = new Set(['ABORTED', 'CONTEXT_WINDOW_EXCEEDED', 'IMAGE_OFFLOAD_REQUIRED']);
const RESTRICTED_HTTP_STATUSES = new Set([401, 402, 403]);
const restricted = /auth|credential|unauthori[sz]ed|forbidden|api.?key|quota|billing|balance|余额|配额|密钥|认证|权限/i;
// Keep the original storage contract: newly restricted failures may already have
// an unconfirmed allow. Loading that rule must not invalidate the entire file.
function storedRuleNeedsConfirmation(error) {
  return error.status === 401 || error.status === 403 || restricted.test(error.code + ' ' + error.message)
    || ['INVALID_REQUEST', 'MALFORMED_RESPONSE', 'UNKNOWN_MODEL', 'UNKNOWN_PROVIDER', 'MISSING_CREDENTIAL'].includes(error.code);
}
export function needsRiskConfirmation(error) {
  return RESTRICTED_HTTP_STATUSES.has(error.status) || (BLOCKED_CODES.has(error.code) && !NEVER_OVERRIDE.has(error.code))
    || storedRuleNeedsConfirmation(error);
}
// DSH can echo tool arguments in the parser diagnostic itself, even without a Received arguments suffix.
export function redactToolArguments(error) {
  if (error.code !== 'INVALID_TOOL_ARGUMENTS') return error;
  return {...error, message: `模型返回的工具参数无效，已省略原文（特征 ${error.fingerprint.slice(0, 8)}）`};
}
export const errorSignatureSchema = z.object({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/), code: z.string().min(1).max(160),
  status: z.number().int().min(100).max(599).optional(), message: z.string().min(1).max(4096)
}).strict().transform(redactToolArguments);
export const errorRuleSchema = z.object({
  id: z.string().uuid(), scope: z.enum(['session', 'model', 'global']), target: z.string().max(600),
  action: z.enum(['keep', 'allow', 'deny']), error: errorSignatureSchema,
  // A retained request marker lets an expired sample stay editable without
  // permitting a preparation-only failure to force recovery.
  requestBoundary: z.boolean().optional(),
  confirmedRisk: z.boolean(), createdAt: z.number().int().nonnegative(), updatedAt: z.number().int().nonnegative()
}).strict().refine(rule => (!NEVER_OVERRIDE.has(rule.error.code) || rule.action==='keep')
  && (rule.action!=='allow' || (rule.requestBoundary!==false && (!(storedRuleNeedsConfirmation(rule.error) || rule.scope==='global') || rule.confirmedRisk))), '风险错误需明确确认；取消和专属恢复错误不可强制重试');
export function ruleTarget(scope, sessionId, provider, model) {
  return scope === 'global' ? '*' : scope === 'session' ? sessionId : JSON.stringify([provider, model]);
}
// The pre-charge estimate changes on every request. Only new rules for this
// precise 403 template ignore the amount. Old exact rules keep their identity.
export function ruleSignature(error) {
  if (error.code !== 'AUTH' || (error.status != null && error.status !== 403)) return error;
  const template = /^(?:Factory: )?Not enough quota to pre-consume for this request: \[已脱敏\] remaining, [¥￥$]\d+(?:\.\d+)? required \(request-id=\[(?:请求)?标识\]\) \(HTTP 403, insufficient_user_quota\)$/i;
  if (!template.test(error.message)) return error;
  const message = error.message.replace('request-id=[请求标识]', 'request-id=[标识]')
    .replace(/([¥￥$])\d+(?:\.\d+)? required/i, '$1[金额] required');
  const fingerprint = createHash('sha256').update(JSON.stringify([error.code,403,message])).digest('hex');
  return {...error,status:403,message,fingerprint};
}

export function matchedRule(rules, error, sessionId, provider, model) {
  if (!rules?.length) return;
  const normalized = ruleSignature(error);
  for (const scope of ['session', 'model', 'global']) {
    const target = ruleTarget(scope, sessionId, provider, model);
    let template;
    for (const rule of rules) {
      if (rule.scope !== scope || rule.target !== target) continue;
      if (rule.error.fingerprint === error.fingerprint) return rule;
      if (rule.error.fingerprint === normalized.fingerprint) template = rule;
    }
    if (template) return template;
  }
}
function activeAllow(rule) {
  return rule.action === 'allow' && (rule.confirmedRisk || !needsRiskConfirmation(rule.error));
}
export function decideFailure(rules, error, sessionId, provider, model, failure, basePolicy, hasProviderPolicy = true) {
  const rule = matchedRule(rules, error, sessionId, provider, model);
  const normal = normalizeRetryFailure(failure);
  const canOverride = !NEVER_OVERRIDE.has(failure.code) && hasProviderPolicy;
  // An adapter can report RATE_LIMIT for an HTTP 402. Trust the signature's
  // status, not a scan of the body or the status of a stored rule alone.
  const restrictedStatus = RESTRICTED_HTTP_STATUSES.has(error.status);
  const baseRetryable = canOverride && !restrictedStatus && basePolicy.retryableCodes.includes(normal.code);
  const action = rule?.action ?? 'keep';
  // A pending allow still shadows broader rules, but cannot authorize a retry.
  const retryable = action === 'keep' ? baseRetryable
    : canOverride && activeAllow(rule) && (!restrictedStatus || rule.confirmedRisk);
  return {ruleId: rule?.id ?? null, action, source: rule?.scope ?? 'original',
    baseRetryable, retryable, canOverride, maxRetries: basePolicy.maxRetries,
    failure: action === 'allow' ? failure : normal};
}
export function executionPolicy(policy, rules) {
  // One stable key for the entire failed step, including failures with DIFFERENT codes.
  const codes = [...new Set([...policy.retryableCodes, ...(rules ?? []).filter(activeAllow).map(rule => rule.error.code)])];
  return Object.freeze({...policy, retryableCodes: Object.freeze(codes)});
}
