import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { errorSignature, groupErrors, groupId } from '../src/errors.js';
import { effectivePolicy } from '../src/policy.js';
import { describeRules, editSavedRule, observedFailures, saveObservedRule } from '../src/rule-management.js';
import { decideFailure, errorRuleSchema, executionPolicy, needsRiskConfirmation, ruleTarget } from '../src/rules.js';
import { createStore } from '../src/state.js';

const permanent = [
  'ACCOUNT_QUOTA', 'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_TOKEN_INVALID', 'INVALID_CREDENTIAL', 'NO_CREDENTIAL_STORE',
  'INVALID_CONFIG', 'REQUEST_HEADERS', 'UNSUPPORTED_OPTION', 'UNSUPPORTED_REASONING_EFFORT'
];
const eligible = ['SERVER', 'INVALID_TOOL_ARGUMENTS', 'REQUEST_HEADERS_TEMPORARY', 'UNSUPPORTED_OPTIONAL', 'custom'];
const settings = {version:1, revision:7, defaultMaxRetries:null, retryIntervalMs:null, sessions:{}, models:{}};
const provider = {mode:'normal', maxRetries:3, retryableCodes:[...permanent, ...eligible], initialDelayMs:100, maxDelayMs:500, jitterRatio:0};
const {policy} = effectivePolicy(settings, 's', 'p', 'm', provider);
const signature = code => errorSignature({code, message:'diagnostic'});
const decide = (rules, error, available=true) => decideFailure(rules, error, 's', 'p', 'm', error, policy, available);
const saved = (code, scope='model') => ({id:randomUUID(), scope, target:ruleTarget(scope,'s','p','m'),
  action:'allow', error:signature(code), confirmedRisk:false, createdAt:1, updatedAt:1});
const payment = {code:'PI_AI_ERROR', message:'402 Payment Required'};
const {policy:httpPolicy} = effectivePolicy(settings, 's', 'p', 'm',
  {...provider, retryableCodes:[...eligible, 'RATE_LIMIT', 'TRANSPORT', 'PI_AI_ERROR']});
const httpDecision = (failure, rules=[], session='s') =>
  decideFailure(rules, errorSignature(failure), session, 'p', 'm', failure, httpPolicy);

test('only exact permanent codes are removed from inherited provider retries', () => {
  assert.deepEqual(policy.retryableCodes, eligible);
  assert.deepEqual(provider.retryableCodes, [...permanent, ...eligible]);
  for (const code of permanent) assert.equal(decide([],signature(code)).retryable, false, code);
  for (const code of eligible) {
    const error = errorSignature({code,message:'REQUEST_HEADERS, INVALID_CONFIG and UNSUPPORTED_OPTION'});
    assert.equal(decide([],error).retryable, true, code);
    assert.equal(needsRiskConfirmation(error), false, code);
  }
});

test('authentication and payment statuses suppress inheritance even for recoverable codes', () => {
  for (const [status, failure] of [
    [402, {code:'RATE_LIMIT', status:402, message:'Rate limit exceeded'}],
    [402, payment],
    [402, {code:'RATE_LIMIT', message:'provider API error (402): Rate limit exceeded'}],
    [401, {code:'RATE_LIMIT', status:401, message:'429 retry later'}],
    [403, {code:'SERVER', message:'403 request denied'}]
  ]) {
    const error = errorSignature(failure);
    assert.equal(error.status,status);
    const decision = httpDecision(failure);
    assert.equal(decision.baseRetryable,false,failure.message);
    assert.equal(decision.retryable,false);
    assert.equal(decision.canOverride,true);
    assert.equal(needsRiskConfirmation(error),true);
    const allow = {...saved(failure.code),error,confirmedRisk:true};
    assert.equal(httpDecision(failure,[allow]).retryable,true);
    assert.equal(httpDecision(failure,[allow,{...saved(failure.code,'session'),error,action:'keep'}]).retryable,false);
  }
});

test('status guards do not scan bodies, connection diagnostics or tool arguments', () => {
  const echo = {code:'INVALID_TOOL_ARGUMENTS', message:'Tool call: API error (402): parser echo'};
  for (const failure of [
    {code:'RATE_LIMIT', status:429, message:'402 Payment Required'},
    {code:'SERVER', message:'provider API error (502): upstream returned 402 Payment Required'},
    {code:'TRANSPORT', message:'connection closed after 402 bytes'},
    {code:'RATE_LIMIT', message:'Rate limit exceeded'},
    echo
  ]) {
    assert.equal(httpDecision(failure).retryable,true,failure.message);
    assert.equal(needsRiskConfirmation(errorSignature(failure)),false);
  }
  // The legacy tool fingerprint includes echoed status-like text, even when
  // the adapter did not report an actual status for that occurrence.
  const rule = {...saved(echo.code),error:errorSignature(echo)};
  const reported = {...echo,status:402};
  assert.equal(rule.error.status,undefined);
  assert.equal(rule.error.fingerprint,errorSignature(reported).fingerprint);
  assert.equal(httpDecision(echo,[rule]).retryable,true);
  assert.equal(httpDecision(reported,[rule]).retryable,false);
});

test('a pending 402 allow shadows a confirmed model rule only in its session', () => {
  const failure = {code:'RATE_LIMIT',status:402,message:'Rate limit exceeded'};
  const error = errorSignature(failure);
  const pending = errorRuleSchema.parse({...saved(failure.code,'session'),error});
  const model = errorRuleSchema.parse({...saved(failure.code),error,confirmedRisk:true});
  const rules = [model,pending];
  const local = httpDecision(failure,rules);
  assert.equal(local.ruleId,pending.id);
  assert.equal(local.retryable,false);
  assert.equal(httpDecision(failure,rules,'elsewhere').retryable,true);
  assert.equal(httpDecision({...failure,message:'different'},rules,'elsewhere').retryable,false);
  assert.equal(httpDecision({...failure,status:429},rules).retryable,true);
});

test('model and session exceptions require explicit confirmation and match only one failure', () => {
  for (const error of [...permanent.map(signature), errorSignature(payment)]) {
    const {code} = error;
    assert.equal(needsRiskConfirmation(error), true, code);
    const entry = {id:'s:1', sessionId:'s', provider:'p', model:'m', error, boundary:true, groupId:groupId('p','m',error.fingerprint)};
    const observed = observedFailures({entries:[entry],ignored:[]});
    const [group] = groupErrors(observed.samples);
    for (const scope of ['session','model']) {
      const rules = [];
      const save = confirmRisk => saveObservedRule(rules,{scope, action:'allow', confirmRisk},group,observed);
      assert.throws(() => save(false), {status:400}, code);
      assert.equal(rules.length,0);
      save(true);
      assert.equal(errorRuleSchema.parse(rules[0]).confirmedRisk,true);
      assert.equal(decide(rules,error).retryable,true);
      assert.ok(executionPolicy(policy,rules).retryableCodes.includes(code));
      assert.equal(decide(rules,error,false).retryable,false);
      assert.equal(decide(rules,errorSignature({code,message:'other'})).retryable,false);
    }
  }
});

test('previously invalid unconfirmed rules remain invalid, including old status and message checks', () => {
  const old = saved('REQUEST_HEADERS');
  for (const code of ['AUTH','QUOTA','INVALID_REQUEST','ACCOUNT_QUOTA','INVALID_CREDENTIAL','NO_CREDENTIAL_STORE']) {
    assert.throws(() => errorRuleSchema.parse(saved(code)), code);
  }
  for (const extra of [{status:401},{status:403},{message:'Invalid API key'}]) {
    assert.throws(() => errorRuleSchema.parse({...old,error:errorSignature({...old.error,...extra})}));
  }
  assert.throws(() => errorRuleSchema.parse(saved('REQUEST_HEADERS','global')));
  assert.throws(() => errorRuleSchema.parse({...old,requestBoundary:false,confirmedRisk:true}));
});

test('pending legacy allows survive real storage, shield wider rules and require an explicit edit', async () => {
  const dir = await mkdtemp(join(process.env.DSH_TEST_ROOT || tmpdir(), 'retry-permanent-'));
  try {
    const file = join(dir,'state.json');
    const pending = {...saved('REQUEST_HEADERS'),requestBoundary:true};
    const legacy = [pending, saved('ACCOUNT_SIGN_IN_REQUIRED'), saved('ACCOUNT_TOKEN_INVALID','session'),
      saved('INVALID_CONFIG'), saved('UNSUPPORTED_OPTION'), saved('UNSUPPORTED_REASONING_EFFORT'),
      {...saved(payment.code,'session'),error:errorSignature(payment)}];
    const original = JSON.stringify({...settings,errorRules:legacy});
    await writeFile(file,original);
    const store = await createStore(file);
    assert.equal(await readFile(file,'utf8'),original);
    await store.update(settings.revision, draft => {draft.defaultMaxRetries=2;});
    const reopened = await createStore(file);
    const {revision,errorRules} = reopened.snapshot();
    assert.deepEqual(errorRules,legacy);
    const inbox = {entries:[],ignored:[]};
    const info = describeRules(errorRules,inbox);
    for (const rule of errorRules) {
      assert.equal(info[rule.id].requiresConfirmation,true);
      assert.equal(decide(errorRules,rule.error).retryable,false);
    }
    assert.deepEqual(executionPolicy(policy,errorRules).retryableCodes,eligible);
    const wider = {...saved('REQUEST_HEADERS','global'),confirmedRisk:true};
    const decision = decide([wider,...errorRules],pending.error);
    assert.equal(decision.ruleId,pending.id);
    assert.equal(decision.action,'allow');
    assert.equal(decision.source,pending.scope);
    assert.equal(decision.canOverride,true);
    assert.equal(decision.retryable,false);
    const edit = confirmRisk => reopened.update(revision, draft => editSavedRule(draft.errorRules,
      {ruleId:pending.id,scope:pending.scope,target:pending.target,action:'allow',confirmRisk},inbox));
    await assert.rejects(edit(false),{status:400});
    assert.deepEqual(JSON.parse(await readFile(file,'utf8')).errorRules,legacy);
    await edit(true);
    const confirmed = (await createStore(file)).snapshot().errorRules;
    assert.equal(confirmed[0].id,pending.id);
    assert.equal(confirmed[0].confirmedRisk,true);
    assert.deepEqual(confirmed.slice(1),legacy.slice(1));
    assert.equal(decide(confirmed,pending.error).retryable,true);
    assert.ok(executionPolicy(policy,confirmed).retryableCodes.includes('REQUEST_HEADERS'));
  } finally {await rm(dir,{recursive:true,force:true});}
});
