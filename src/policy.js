export const MAX_RETRIES = 100;
export const MIN_RETRY_INTERVAL_MS = 100;
export const MAX_RETRY_INTERVAL_MS = 3600000;
export const TRANSIENT_CODES = Object.freeze(['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT']);
export const BLOCKED_CODES = new Set([
  'ABORTED', 'CONTEXT_WINDOW_EXCEEDED', 'IMAGE_OFFLOAD_REQUIRED',
  'AUTH', 'AUTHENTICATION', 'UNAUTHORIZED', 'FORBIDDEN', 'QUOTA',
  'ACCOUNT_QUOTA', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID',
  'MISSING_CREDENTIAL', 'INVALID_CREDENTIAL', 'NO_CREDENTIAL_STORE',
  'INVALID_CONFIG', 'REQUEST_HEADERS', 'UNSUPPORTED_OPTION', 'UNSUPPORTED_REASONING_EFFORT',
  'INVALID_REQUEST', 'UNKNOWN_MODEL', 'UNKNOWN_PROVIDER', 'MALFORMED_RESPONSE'
]);
export function count(value) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_RETRIES) throw new TypeError('重试次数必须是 0–100 的整数');
  return value;
}
// The Responses adapter can discard the provider status and leave these exact
// transient messages as PI_AI_ERROR. Do not retry arbitrary adapter errors.
const TEMPORARY_UPSTREAM = /^(?:(?:Error Code )?server_error:\s*)?(?:Upstream service temporarily unavailable|Upstream request failed, please try again later)[.!]?$/i;
export function normalizeRetryFailure(failure) {
  if (failure.code !== 'PI_AI_ERROR' || typeof failure.message !== 'string') return failure;
  if (failure.status !== undefined && (!Number.isInteger(failure.status) || failure.status < 500 || failure.status > 599)) return failure;
  if (!TEMPORARY_UPSTREAM.test(failure.message.trim())) return failure;
  return Object.freeze({...failure, code: 'SERVER'});
}
export const modelKey = (provider, model) => JSON.stringify([provider, model]);
export function effectivePolicy(state, sessionId, provider, model, inherited) {
  const session = Object.hasOwn(state.sessions, sessionId) ? state.sessions[sessionId] : undefined;
  const key = modelKey(provider, model);
  const modelRule = Object.hasOwn(state.models, key) ? state.models[key] : undefined;
  const selected = session !== undefined ? { source: 'session', maxRetries: session }
    : modelRule !== undefined ? { source: 'model', maxRetries: modelRule }
    : state.defaultMaxRetries !== null ? { source: 'default', maxRetries: state.defaultMaxRetries }
    : { source: 'provider', maxRetries: inherited?.mode === 'normal' ? Math.min(inherited.maxRetries, MAX_RETRIES) : 5 };
  const interval = state.retryIntervalMs ?? null;
  const eligible = inherited?.mode === 'normal' ? inherited.retryableCodes : TRANSIENT_CODES;
  return { source: selected.source, policy: Object.freeze({
    mode: 'normal', maxRetries: selected.maxRetries,
    retryableCodes: Object.freeze(eligible.filter(code => !BLOCKED_CODES.has(code))),
    initialDelayMs: interval ?? inherited?.initialDelayMs ?? 500,
    maxDelayMs: interval ?? inherited?.maxDelayMs ?? 10000,
    jitterRatio: interval === null ? inherited?.jitterRatio ?? 0.1 : 0
  }) };
}
