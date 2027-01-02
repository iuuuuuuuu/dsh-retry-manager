import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {errorSignature, groupErrors, groupId} from '../src/errors.js';
import {describeRules, editSavedRule, observedFailures, saveObservedRule} from '../src/rule-management.js';
import {errorRuleSchema, ruleSignature, ruleTarget} from '../src/rules.js';

const error = errorSignature({code:'AUTH',status:401,message:'401 rejected'});
const target = ruleTarget('model','a','p','m');
const empty = {entries:[],ignored:[]};
const quota = (amount,status) => errorSignature({code:'AUTH',status,message:
  'Factory: Not enough quota to pre-consume for this request: ¥0.01 remaining, ¥'+amount+
  ' required (request-id=fixture) (HTTP 403, insufficient_user_quota)'});
function sample(signature=error, sessionId='b', boundary=false, provider='p', model='m', seq=1) {
  return {id:sessionId+':'+seq, sessionId, provider, model, error:signature, boundary,
    groupId:groupId(provider,model,signature.fingerprint), seq, time:seq};
}
function saved(fields={}) {
  return errorRuleSchema.parse({id:randomUUID(),scope:'model',target,action:'deny',error,
    confirmedRisk:false,createdAt:1,updatedAt:1,...fields});
}
function fromSummary(rules, entry, changes={}, entries=[], displaySession=entry.sessionId) {
  const observed = observedFailures({entries,ignored:[{sample:entry}]},displaySession);
  const group = groupErrors(observed.samples).find(row=>row.id===entry.groupId);
  saveObservedRule(rules,{scope:'model',sessionId:entry.sessionId,action:'allow',confirmRisk:true,...changes},group,observed);
}

test('ignored and configured edits both preserve a past request after the last real sample expires', () => {
  const rules = [];
  fromSummary(rules,sample(error,'a',true));
  const original = rules[0];
  assert.equal(original.requestBoundary,true);
  const edit = {ruleId:original.id,scope:'model',target,action:'deny',confirmRisk:false};
  for (const source of ['ignored','configured']) {
    const list = structuredClone(rules);
    if (source==='ignored') fromSummary(list,sample(),{action:'deny',confirmRisk:false});
    else editSavedRule(list,edit,{entries:[],ignored:[{sample:sample()}]},'b');
    assert.equal(list.length,1);
    assert.deepEqual(errorRuleSchema.parse(list[0]),{...original,action:'deny',confirmedRisk:false,updatedAt:list[0].updatedAt});
    const allow = {...edit,action:'allow'};
    assert.throws(()=>editSavedRule(list,allow,empty),/额外确认/);
    editSavedRule(list,{...allow,confirmRisk:true},empty);
    assert.equal(list[0].action,'allow');
  }
});

test('a legacy allow and an existing 403 template retain evidence without waiving confirmation', () => {
  const template = ruleSignature(quota(1)), next = quota(2);
  assert.notEqual(template.fingerprint,next.fingerprint);
  const legacy = saved({action:'allow',confirmedRisk:true});
  fromSummary([legacy],sample(),{action:'keep',confirmRisk:false});
  assert.equal(legacy.requestBoundary,true);
  const rule = saved({error:template,requestBoundary:true});
  assert.throws(()=>fromSummary([rule],sample(next),{confirmRisk:false}),/额外确认/);
  fromSummary([rule],sample(next));
  assert.equal(rule.action,'allow');
  assert.deepEqual(rule.error,template);
  for (const exactFirst of [true,false]) {
    const exact = saved({error:next,requestBoundary:false});
    const list = exactFirst ? [exact,rule] : [rule,exact];
    assert.throws(()=>fromSummary(list,sample(next)),/模型请求记录/);
    assert.equal(exact.action,'deny');
    fromSummary(list,sample(next,'b',true));
    assert.equal(exact.requestBoundary,true);
    assert.equal(exact.action,'allow');
    assert.deepEqual(exact.error,next);
  }
});

test('edits to an existing 403 template keep the same visible request evidence across amounts and expiry', () => {
  const request = sample(quota(1,403),'b',true), latest = sample(quota(2),'b',false,'p','m',2);
  const inbox = {entries:[latest,request], ignored:[{sample:latest}]};
  assert.notEqual(request.error.status,latest.error.status);
  assert(!observedFailures(inbox,'b').requests.has(latest.groupId));
  const list = [];
  assert.throws(()=>fromSummary(list,latest,{},inbox.entries),/模型请求记录/);
  fromSummary(list,latest,{action:'deny',confirmRisk:false},inbox.entries);
  const original = errorRuleSchema.parse(list[0]);
  assert.equal(original.requestBoundary,false);
  assert.equal(original.error.fingerprint,ruleSignature(request.error).fingerprint);
  assert.throws(()=>fromSummary(list,latest,{},[sample(request.error,'hidden',true)]),/模型请求记录/);
  const edit = {ruleId:original.id, scope:'model', target, action:'keep', confirmRisk:false};
  for (const source of ['configured','ignored']) {
    const rules = [structuredClone(original)];
    if (source === 'configured') editSavedRule(rules,edit,inbox,'b');
    else fromSummary(rules,latest,{action:'keep',confirmRisk:false},inbox.entries);
    const persisted = errorRuleSchema.parse(rules[0]);
    assert.deepEqual(persisted,{...original,action:'keep',requestBoundary:true,updatedAt:persisted.updatedAt});
    const allow = {...edit,action:'allow'};
    assert.throws(()=>editSavedRule([persisted],allow,empty,'b'),/额外确认/);
    editSavedRule([persisted],{...allow,confirmRisk:true},empty,'b');
    assert.equal(persisted.action,'allow');
  }
  assert.throws(()=>fromSummary(list,latest,{confirmRisk:false},inbox.entries),/额外确认/);
  assert.deepEqual(list,[original]);
  fromSummary(list,latest,{},inbox.entries);
  assert.equal(list.length,1); assert.equal(list[0].id,original.id);
  assert.equal(list[0].requestBoundary,true); assert.equal(list[0].confirmedRisk,true);
});

test('only a saved scope covering both models may use a request from another model', () => {
  const latest = sample(error,'b',false,'p','m',2), alternate = sample(error,'b',true,'p','other');
  const hidden = sample(error,'a',true,'p','other');
  const unrelated = sample(errorSignature({code:'AUTH',status:401,message:'different failure'}),'b',true);
  for (const scope of ['session','global']) {
    const current = saved({scope,target:ruleTarget(scope,'b','p','m'),requestBoundary:false});
    assert.throws(()=>fromSummary([current],latest,{scope},[hidden]),/模型请求记录/);
    assert.throws(()=>fromSummary([current],latest,{scope},[unrelated]),/模型请求记录/);
    if (scope === 'session') assert.throws(()=>fromSummary([current],latest,{scope},[hidden],null),/模型请求记录/);
    assert.throws(()=>fromSummary([current],latest,{scope,confirmRisk:false},[alternate]),/额外确认/);
    fromSummary([current],latest,{scope},[alternate]);
    assert.equal(current.requestBoundary,true); assert.equal(current.action,'allow');
  }
  const global = saved({scope:'global',target:'*',requestBoundary:false});
  fromSummary([global],latest,{scope:'global'},[hidden],null);
  assert.equal(global.requestBoundary,true);
  assert.throws(()=>fromSummary([saved()],latest,{},[alternate]),/模型请求记录/);
  assert.throws(()=>fromSummary([global],latest,{scope:'session'},[alternate]),/模型请求记录/);
});

test('an exact rule cannot borrow a visible template request or expired history', () => {
  const request = sample(quota(1),'b',true), latest = sample(quota(2),'b',false,'p','m',2);
  const template = saved({error:ruleSignature(request.error),requestBoundary:false});
  assert.throws(()=>fromSummary([template],latest),/模型请求记录/);
  for (const exactFirst of [true,false]) {
    const exact = saved({error:latest.error,requestBoundary:false});
    const list = exactFirst ? [exact,template] : [template,exact];
    assert.throws(()=>fromSummary(list,latest,{},[request]),/模型请求记录/);
    fromSummary(list,latest,{action:'keep'},[request]);
    assert.equal(exact.action,'keep'); assert.equal(exact.requestBoundary,false);
    assert.equal(template.action,'deny'); assert.equal(template.requestBoundary,false);
  }
});

test('preparation failures cannot borrow evidence from other rules, legacy denials or protected codes', () => {
  const rule = saved({requestBoundary:true});
  const other = errorSignature({code:'AUTH',status:401,message:'401 different'});
  for (const change of [{scope:'session'}, {scope:'global'}]) {
    assert.throws(()=>fromSummary([rule],sample(),change),/模型请求记录/);
  }
  for (const entry of [sample(other),sample(error,'b',false,'p','other')]) {
    assert.throws(()=>fromSummary([rule],entry),/模型请求记录/);
  }
  const local = saved({scope:'session',target:'a',requestBoundary:true});
  assert.throws(()=>fromSummary([local],sample(),{scope:'session'}),/模型请求记录/);
  fromSummary([local],sample(error,'a'),{scope:'session'});
  assert.equal(local.action,'allow');
  assert.throws(()=>fromSummary([saved()],sample()),/模型请求记录/);
  const aborted = errorSignature({code:'ABORTED',message:'stopped'});
  const keep = saved({action:'keep',requestBoundary:true,error:aborted});
  assert.throws(()=>fromSummary([keep],sample(aborted)),/专属恢复/);
});

test('a move or copy to global requires visible request evidence only for allow', () => {
  const rule = saved({requestBoundary:true});
  const inbox = {entries:[sample(error,'a',true),sample()],ignored:[]};
  const global = {ruleId:rule.id,scope:'global',target:'*',action:'allow',confirmRisk:true};
  const flags = id => describeRules([rule],inbox,id)[rule.id].targets.find(t=>t.scope==='global').canAllow;
  assert.equal(flags('b'),false);
  assert.equal(flags('a'),true);
  for (const copy of [true,false]) {
    const list = [structuredClone(rule)];
    assert.throws(()=>editSavedRule(list,{...global,copy},inbox,'b'),/模型请求记录/);
    editSavedRule(list,{...global,copy,action:copy?'keep':'deny'},empty);
    assert.equal(list.at(-1).requestBoundary,false);
    assert.equal(list.length,copy?2:1);
  }
  const list = [rule];
  editSavedRule(list,global,inbox,'a');
  editSavedRule(list,{...global,action:'deny'},empty);
  editSavedRule(list,global,empty);
  assert.equal(list[0].action,'allow');
});

test('a missing route blocks empty model targets but not session rules', () => {
  for (const [provider,model] of [['','m'],['p',''],['','']]) {
    const list = [], entry = sample(error,'b',false,provider,model);
    assert.throws(()=>fromSummary(list,entry,{action:'deny'}),{status:400});
    assert.equal(list.length,0);
    fromSummary(list,entry,{scope:'session',action:'deny'});
    assert.equal(list[0].target,'b');
    assert.equal(list[0].requestBoundary,false);
    const legacy = saved({target:ruleTarget('model','b',provider,model)});
    fromSummary([legacy],entry,{action:'keep'});
    assert.equal(legacy.action,'keep');
  }
});
