import { randomUUID } from 'node:crypto';
import { NEVER_OVERRIDE, needsRiskConfirmation, ruleTarget, ruleSignature } from './rules.js';

function fail(message, status=400) { throw Object.assign(new Error(message), {status}); }
const key = (scope, target) => JSON.stringify([scope, target]);
// Legacy allows predate the marker. Reuse this evidence only on the original rule.
const savedRequest = rule => rule?.requestBoundary ?? (rule?.action === 'allow');

// Keep rules independently addressable after retention expires. Reconstruct
// narrower targets only from the matching records visible in this window.
export function describeRules(rules, inbox, sessionId) {
  const bySignature = new Map();
  const seen = new Set();
  function index(entry, summary) {
    if (seen.has(entry.id) || (sessionId && entry.sessionId !== sessionId)) return;
    seen.add(entry.id);
    const {sessionId:id,provider,model,error} = entry;
    const modelTarget = ruleTarget('model', id, provider, model);
    for (const fp of new Set([error.fingerprint,ruleSignature(error).fingerprint])) {
      if (!bySignature.has(fp)) bySignature.set(fp, []);
      bySignature.get(fp).push({entry,modelTarget,summary});
    }
  }
  const result = {};
  if (!rules.length) return result;
  for (const entry of inbox.entries) index(entry,false);
  for (const item of inbox.ignored) index(item.sample,true);
  for (const rule of rules) {
    const protectedCode = NEVER_OVERRIDE.has(rule.error.code);
    const targets = new Map();
    function add(scope,target,boundary) {
      const id = key(scope,target);
      const previous = targets.get(id);
      targets.set(id, {scope,target,canAllow:!protectedCode && !!(boundary || previous?.canAllow)});
    }
    add(rule.scope,rule.target,savedRequest(rule));
    if (rule.scope !== 'global') add('global','*',false);
    const history = [];
    let count = 0;
    for (const {entry,modelTarget,summary} of bySignature.get(rule.error.fingerprint) ?? []) {
      if (rule.scope === 'session' && rule.target !== entry.sessionId) continue;
      if (rule.scope === 'model' && rule.target !== modelTarget) continue;
      add('session',entry.sessionId,entry.boundary);
      if (entry.provider && entry.model) add('model',modelTarget,entry.boundary);
      add('global','*',entry.boundary);
      if (summary) continue;
      count++;
      if (history.length < 10) {
        const {id,time,sessionId,provider,model,turn,step,seq,outcome} = entry;
        history.push({id,time,sessionId,provider,model,turn,step,seq,outcome});
      }
    }
    result[rule.id] = {targets:[...targets.values()], protected:protectedCode,
      requiresConfirmation:needsRiskConfirmation(rule.error), count, history};
  }
  return result;
}

function destinationFor(rule, inbox, displaySession, {scope,target}=rule) {
  const {targets} = describeRules([rule],inbox,displaySession)[rule.id];
  return targets.find(t=>t.scope===scope && t.target===target);
}

function validateAction(input, error, boundary) {
  if (input.action !== 'keep' && NEVER_OVERRIDE.has(error.code)) fail('取消或专属恢复错误只能采用原始策略');
  if (input.action !== 'allow') return;
  if (!boundary) fail('没有可重试的模型请求记录，不能强制放行');
  if ((needsRiskConfirmation(error) || input.scope === 'global') && !input.confirmRisk) {
    fail('放行认证／配额等风险错误或全局规则需要额外确认；每次重试可能产生费用');
  }
}

function sameRule(rule,scope,target,error) {
  return rule.scope===scope && rule.target===target && rule.error.fingerprint===error.fingerprint;
}

function save(rules, previous, input, target, error, boundary) {
  validateAction(input,error,boundary);
  const now = Date.now();
  const updated = {id:previous?.id ?? randomUUID(), scope:input.scope, target, action:input.action, error,
    confirmedRisk:input.action==='allow' && input.confirmRisk, requestBoundary:boundary,
    createdAt:previous?.createdAt ?? now, updatedAt:now};
  if (previous) Object.assign(previous,updated);
  else rules.push(updated);
}

// Session and model/global choices use the same request evidence as the
// save path, including attempts outside the ten most recent occurrences.
export function observedFailures(inbox, displaySession) {
  const samples = [...inbox.entries, ...inbox.ignored.map(item=>item.sample)]
    .filter(entry=>!displaySession || entry.sessionId===displaySession);
  const requests = new Map();
  for (const entry of samples) {
    if (!entry.boundary) continue;
    if (!requests.has(entry.groupId)) requests.set(entry.groupId,new Set());
    requests.get(entry.groupId).add(entry.sessionId);
  }
  return {samples, requests};
}

export function saveObservedRule(rules, input, group, {samples,requests}) {
  const session = input.sessionId ?? group.latest.sessionId;
  if (input.scope === 'session' && !samples.some(e=>e.groupId===group.id && e.sessionId===session)) {
    fail('目标会话没有该错误记录');
  }
  const evidence = requests.get(group.id);
  const boundary = input.scope === 'session' ? !!evidence?.has(session) : !!evidence;
  const target = ruleTarget(input.scope, session, group.provider, group.model);
  const normalized = ruleSignature(group.error);
  const existing = rules.find(r => sameRule(r,input.scope,target,group.error))
    ?? rules.find(r => sameRule(r,input.scope,target,normalized));
  if (!existing && input.scope === 'model' && (!group.provider || !group.model)) {
    fail('该错误缺少提供商或模型，不能新建模型规则，请选择会话或全局范围');
  }
  // Only a saved rule can use evidence beyond this exact group. The samples
  // already respect the display session; summaries count equally for eligibility.
  const proof = boundary || savedRequest(existing)
    || !!(existing && destinationFor(existing,{entries:samples,ignored:[]}).canAllow);
  save(rules,existing,input,target,existing?.error ?? normalized,proof);
}

export function findVisibleRule(rules, id, displaySession) {
  const rule = rules.find(r => r.id===id);
  if (!rule || (displaySession && rule.scope==='session' && rule.target!==displaySession)) {
    fail('该规则已移除或不在当前会话范围内，请刷新',409);
  }
  return rule;
}

export function editSavedRule(rules, input, inbox, displaySession) {
  const previous = findVisibleRule(rules,input.ruleId,displaySession);
  const destination = destinationFor(previous,inbox,displaySession,input);
  if (!destination) fail('没有对应的错误记录，不能切换到该范围，请刷新');
  if (rules.some(r => (input.copy || r!==previous) && sameRule(r,input.scope,input.target,previous.error))) {
    fail('目标范围已有这条错误规则，请直接修改该规则',409);
  }
  save(rules,input.copy ? null : previous,input,input.target,previous.error,destination.canAllow);
}
