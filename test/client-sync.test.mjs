import test from 'node:test';
import assert from 'node:assert/strict';
import { watch, sessionInterval, sameSession, sessionStatus, menuSelection, refreshFeedback, retryFeedback, inboxQuery,
  modelDraft, ruleEditor, savedEditor, filterInbox, inboxDrafts, nextStepLimit, errorLabels, ruleTargetLabel,
  confirmationView, ruleWarnings, retryDecisionLabel } from '../src/client-sync.cjs';
import { errorSignature, groupId, partitionErrorEntries, groupErrors, groupFamiliesFromGroups, errorFamilyKey } from '../src/errors.js';
import { decideFailure, needsRiskConfirmation, ruleSignature, ruleTarget } from '../src/rules.js';
import { effectivePolicy, modelKey } from '../src/policy.js';
import { describeRules, editSavedRule, observedFailures } from '../src/rule-management.js';

// Drive real visibility events and complete reads out of order, without sleeping.
function start(t, interval, {hidden=false, suspended=false} = {}) {
  const page = new EventTarget();
  page.hidden = hidden;
  const pending = [], accepted = [], errors = [], timers = new Map();
  const clock = {
    setTimeout(fn, ms) { const id = Symbol(); timers.set(id, {fn,ms}); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  const control = watch({page, clock, interval, suspended,
    read:signal => new Promise((resolve,reject) => pending.push({signal,resolve,reject})),
    accept:value => accepted.push(value), reject:error => errors.push(error.message)});
  t.after(() => control.close());
  return {control, pending, accepted, errors, timers,
    visible(show) { page.hidden = !show; page.dispatchEvent(new Event('visibilitychange')); },
    tick(ms) {
      assert.equal(timers.size, 1);
      const [[id, timer]] = timers;
      assert.equal(timer.ms, ms); timers.delete(id); timer.fn();
    }};
}

test('idle sessions read once without a timer; visibility and manual refresh still work', async t => {
  const {control, pending, accepted, timers, visible} = start(t, sessionInterval(false));
  assert.equal(pending.length, 1);
  pending[0].resolve(1); await Promise.resolve();
  assert.equal(timers.size, 0);
  visible(false); control.refresh();
  assert.equal(pending.length, 1);
  visible(true);
  pending[1].resolve(2); await Promise.resolve();
  control.refresh(); pending[2].resolve(3); await Promise.resolve();
  assert.deepEqual(accepted, [1,2,3]);
  assert.equal(timers.size, 0);
});

test('running sessions poll after completion and coalesce an overlapping refresh burst', async t => {
  const {control, pending, accepted, errors, timers, tick} = start(t, sessionInterval(true));
  assert.equal(timers.size, 0);
  pending[0].resolve(1); await Promise.resolve();
  tick(1500);
  control.refresh(); control.refresh(); control.refresh();
  assert.equal(pending.length, 2);
  assert.equal(timers.size, 0);
  pending[1].resolve(2); await Promise.resolve();
  assert.equal(pending.length, 3);
  pending[2].resolve(3); await Promise.resolve();
  assert.deepEqual(accepted, [1,3]);
  tick(1500);
  pending[3].reject(new Error('offline')); await Promise.resolve();
  assert.deepEqual(errors, ['offline']);
  tick(1500); assert.equal(pending.length, 5);
});

test('hidden and unmounted inboxes cancel requests, timers and stale results',async t => {
  const {control, pending, accepted, errors, timers, visible, tick} = start(t, 5000, {hidden:true});
  assert.equal(pending.length, 0);
  visible(true); visible(false);
  assert.equal(pending[0].signal.aborted, true);
  visible(true);
  pending[0].reject(new Error('stale')); pending[1].resolve(null); await Promise.resolve();
  assert.deepEqual(errors, []);
  assert.deepEqual(accepted, [null]);
  visible(false); assert.equal(timers.size, 0);
  visible(true); pending[2].resolve(3); await Promise.resolve();
  tick(5000); control.close();
  assert.equal(pending[3].signal.aborted, true);
  pending[3].resolve(4); await Promise.resolve();
  visible(false); visible(true); control.refresh();
  assert.equal(pending.length, 4);
  assert.deepEqual(accepted, [null,3]);
  assert.equal(timers.size, 0);
});

test('saves supersede old reads and only re-read on demand, including conflicts', async t => {
  const {control, pending, accepted, timers, tick} = start(t, 5000);
  control.suspend();
  assert.equal(pending[0].signal.aborted, true);
  control.resume();
  pending[0].resolve(0); await Promise.resolve();
  assert.deepEqual(accepted, []);
  assert.equal(pending.length, 1);
  tick(5000); control.suspend(); control.refresh(); control.refresh();
  assert.equal(pending.length, 2);
  control.resume();
  pending[2].resolve(2); pending[1].resolve(1); await Promise.resolve();
  assert.deepEqual(accepted, [2]);
  assert.equal(timers.size, 1);
  control.suspend(); control.close(); control.resume();
  assert.equal(timers.size, 0);
});

test('a watcher mounted during a save waits for it and then reads the new scope', async t => {
  const {control, pending, accepted} = start(t, 0, {suspended:true});
  assert.equal(pending.length, 0);
  control.resume();
  pending[0].resolve(42); await Promise.resolve();
  assert.deepEqual(accepted, [42]);
});

test('skip identical views, but not changes to policy, session, progress or revision', () => {
  const value = {revision:5,session:{sessionId:'s',provider:'p',model:'m',override:null,
    maxRetries:5,source:'default',retryIntervalMs:null,active:{retry:1,phase:'waiting',until:123}}};
  assert.equal(sameSession(null,value),false);
  assert.equal(sameSession(value,structuredClone(value)),true);
  assert.equal(sameSession(value,{...value,revision:6}),false);
  for (const [key, next] of Object.entries({sessionId:'new',provider:'other',model:'x',override:0,
    maxRetries:0,source:'session',retryIntervalMs:500,active:{...value.session.active,phase:'retrying'}})) {
    assert.equal(sameSession(value,{...value,session:{...value.session,[key]:next}}),false,key);
  }
});

test('provider availability changes without a revision; only active retries outrank preset mode', () => {
  const session = {sessionId:'s', provider:'p', model:'m', source:'provider', override:null, maxRetries:5, active:null};
  const view = providerAvailable => ({revision:4, session:{...session, providerAvailable}});
  assert.equal(sameSession(view(false),view(true)),false);
  assert.equal(sameSession(view(true),view(false)),false);
  assert.equal(sameSession(view(false),view(false)),true);
  assert.deepEqual(sessionStatus(session),sessionStatus(view(true).session)); // Older hosts omit the flag.
  assert.deepEqual(sessionStatus(session).label,['retryCount',{count:5}]);
  const offline = view(false).session;
  assert.deepEqual(sessionStatus(offline),{preset:true,count:null,label:['retryPreset']});
  for (const count of [0,3]) {
    const explicit = {...offline,source:'session',override:count,maxRetries:count};
    assert.deepEqual(sessionStatus(explicit),{preset:true,count,label:['retryPreset']});
  }
  assert.deepEqual(sessionStatus({...session,maxRetries:0}).label,['retryOff']);
  assert.deepEqual(sessionStatus({...offline,active:{retry:2,maxRetries:7}}),
    {preset:true,count:null,label:['retryProgress',{retry:2,total:7}]});
});

test('new step limits do not replace the retry budget of a waiting or running step', () => {
  for (const phase of ['waiting','retrying']) {
    const active = {retry:2,maxRetries:5,phase};
    for (const [providerAvailable,source,maxRetries,next] of [
      [true,'session',0,['nextOff']], [true,'default',3,['nextCount',{count:3}]],
      [false,'provider',5,['presetPending']], [false,'session',0,['presetCount',{count:0}]]
    ]) {
      const session = {providerAvailable,source,maxRetries,active};
      assert.deepEqual(sessionStatus(session).label,['retryProgress',{retry:2,total:5}]);
      assert.deepEqual(nextStepLimit(sessionStatus(session)),next);
      assert.deepEqual(nextStepLimit(sessionStatus({...session,active:null})),next);
    }
  }
});

test('an open retry menu cannot commit a previous selection against a new value or revision', () => {
  const options = ['inherit','0','3'].map(value=>({value}));
  const intent = {value:'inherit',revision:7,active:'inherit'};
  const current = menuSelection(options,intent,'inherit',7);
  assert.equal(current.stale,false); assert.equal(current.index,0);
  assert.equal(current.move(1),'0'); assert.equal(current.move(-1),'3');
  for (const [value,revision] of [['0',8],['0',7],['inherit',8]]) {
    const stale = menuSelection(options,intent,value,revision);
    assert.equal(stale.stale,true); assert.equal(stale.index,-1);
    assert.equal(stale.move(1),undefined);
  }
  const reopened = menuSelection(options,{value:'0',revision:8,active:'0'},'0',8);
  assert.equal(reopened.stale,false); assert.equal(reopened.index,1);
});

test('menu highlights follow IDs across catalog refreshes and never fall back after removal', () => {
  const select = values => menuSelection(values.map(value=>({value})), {value:'a',active:'b'}, 'a');
  assert.equal(select(['a','b','c']).index,1);
  assert.equal(select(['b','c','a']).index,0);
  const missing = select(['a','c']);
  assert.equal(missing.index,-1); // Enter has no selection until the user navigates again.
  assert.equal(missing.move(1),'a'); assert.equal(missing.move(-1),'c');
  assert.equal(select([]).move(1),undefined);
});

test('opening a session keeps an unseen write error but not an old success notice', () => {
  const failure = {error:'revision conflict'};
  const reopened = refreshFeedback(failure,false);
  assert.deepEqual(reopened,failure);
  assert.deepEqual(refreshFeedback(reopened,true),{});
  assert.deepEqual(refreshFeedback({saved:{session:'saved'}},false),{});
});

test('a new active retry clears the cancellation acknowledgment permanently, but not other feedback', () => {
  const requested = {saved:{cancel:true}};
  assert.equal(retryFeedback(requested,null),requested);
  for (const phase of ['waiting','retrying']) {
    const active = {retryId:'new',phase,retry:1,maxRetries:3};
    const next = retryFeedback(requested,active);
    assert.deepEqual(next,{saved:{}});
    assert.equal(retryFeedback(next,null),next);
    const failure = {error:'revision conflict'}, session = {saved:{session:'saved'}};
    assert.equal(retryFeedback(failure,active),failure);
    assert.equal(retryFeedback(session,active),session);
    assert.deepEqual(retryFeedback({saved:{cancel:true,session:'saved'}},active),session);
  }
  assert.deepEqual(requested,{saved:{cancel:true}});
  assert.deepEqual(refreshFeedback(requested,true),{});
  assert.deepEqual(refreshFeedback(requested,false),{});
});

test('the shared compact inbox query preserves the session and accepts a read cursor', () => {
  const base = {compact:'1', errors:'1', configured:'rules'};
  assert.deepEqual(Object.fromEntries(new URLSearchParams(inboxQuery())),base);
  const session = '会话 A+&configured=all';
  const query = inboxQuery(session);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(query)),{...base,session});
  assert.deepEqual(Object.fromEntries(new URLSearchParams(query+'&cursor=previous')),{...base,session,cursor:'previous'});
});

test('model edits track list changes, preserve zero, and block stale or empty drafts', () => {
  assert.deepEqual(modelDraft(5,null), {amount:'5',conflict:false,canSave:false});
  assert.deepEqual(modelDraft(0,null), {amount:'0',conflict:false,canSave:false});
  assert.deepEqual(modelDraft(undefined,null), {amount:'3',conflict:false,canSave:true});
  const draft = {base:5,amount:'9'};
  assert.equal(modelDraft(5,draft).canSave,true);
  assert.deepEqual(modelDraft(0,draft), {amount:'9',conflict:true,canSave:false});
  assert.equal(modelDraft(undefined,draft).canSave,false);
  assert.equal(modelDraft(0,{base:0,amount:'9'}).canSave,true);
  assert.equal(modelDraft(0,{base:0,amount:''}).canSave,false);
});

test('same error in two sessions cannot carry an editor across partitions or targets', () => {
  const error = errorSignature({code:'SERVER',message:'unavailable'});
  const provider = 'p', model = 'm';
  const entries = ['A','B'].map((sessionId,index) => ({id:sessionId+':1',sessionId,time:index+1,seq:1,
    groupId:groupId(provider,model,error.fingerprint),provider,model,error}));
  const rules = [{scope:'session',target:'A',action:'deny',error}];
  const {configured, pending} = partitionErrorEntries(entries,rules,[]);
  const [a] = groupErrors(configured), [b] = groupErrors(pending);
  assert.equal(a.id,b.id);
  const first = ruleEditor(a,rules,undefined,'configured');
  const second = ruleEditor(b,rules,undefined,'pending');
  assert.equal(first.scope,'session'); assert.equal(first.session,'A');
  assert.equal(first.saved.session,'deny');
  assert.equal(second.session,'B'); assert.equal(second.scope,'model');
  assert.deepEqual(second.saved,{});
  assert.notEqual(first.key,second.key);
  assert.notEqual(first.key,ruleEditor(a,rules,undefined,'ignored').key);
  assert.notEqual(first.key,ruleEditor(b,rules,undefined,'configured').key);
  assert.equal(ruleEditor(b,rules,'A','configured').session,'A');
});

test('existing exact rules load by scope, and cannot be submitted unchanged', () => {
  const error = errorSignature({code:'SERVER',message:'offline'});
  const group = {id:'one',provider:'p',model:'m',error,latest:{sessionId:'s'}};
  const rules = ['global','model'].map(scope => ({scope,action:scope==='model'?'deny':'keep',
    target:ruleTarget(scope,'s',group.provider,group.model),error}));
  const editor = ruleEditor(group,rules,'s','configured');
  assert.deepEqual(editor.saved,{model:'deny',global:'keep'});
  assert.equal(editor.scope,'model');
  assert.equal(editor.canSave('model','deny'),false);
  assert.equal(editor.canSave('global','keep'),false);
  assert.equal(editor.canSave('session',''),false);
  assert.equal(editor.canSave('session','keep'),true);
  assert.equal(editor.canSave('model','allow'),true);
  rules[1].action='allow';
  assert.notEqual(editor.key,ruleEditor(group,rules,'s','configured').key);
  const other = {...group, error:errorSignature({code:'SERVER',message:'not the same error'})};
  assert.deepEqual(ruleEditor(other,rules,'s','pending').saved,{});
});

test('stored rules combine action, scope, HTTP status and target before pagination', () => {
  const rules = Array.from({length:12}, (_, i) => ({id:String(i), action:i%2 ? 'deny' : 'allow',
    scope:'model',target:ruleTarget('model','s','Blue','route-'+i),
    error:errorSignature({code:'SERVER',status:502,message:'Unavailable'})}));
  rules.push({...rules[1],id:'global',scope:'global',target:'*'});
  rules.push({...rules[1],id:'session',scope:'session',target:'chat-a',action:'keep'});
  const data = {rules}, copy = structuredClone(data);
  const result = filterInbox(data,'rules',{action:'deny',scope:'model',text:'  BLUE   HTTP 502  '});
  assert.equal(result.total,14);
  assert.equal(result.filtered,true);
  assert.deepEqual(result.items.map(r=>r.id),['1','3','5','7','9','11']);
  assert.equal(filterInbox(data,'rules',{text:'拒绝重试 route-11'}).items[0].id,'11');
  assert.equal(filterInbox(data,'rules',{text:'不重试 全局'}).items[0].id,'global');
  assert.equal(filterInbox(data,'rules',{text:'chat-A 原始策略'}).items[0].id,'session');
  assert.equal(filterInbox(data,'rules',{text:'拒绝重试',scope:'session'}).items.length,0);
  assert.equal(filterInbox(data,'rules',{action:'allow',scope:'global'}).items.length,0);
  const reset = filterInbox(data,'rules',{text:'  ',action:'',scope:''});
  assert.equal(reset.filtered,false); assert.equal(reset.items,rules);
  assert.deepEqual(data,copy);
});

test('configured groups match one exact variant, not the combined family or retry outcome', () => {
  function variant(action,source,count,lastSeen,message) {
    return {id:message,provider:'blue',model:'m',latest:{sessionId:'chat-A'},count,lastSeen,
      error:errorSignature({code:'SERVER',status:502,message}),
      current:{action,source,retryable:action==='allow'}};
  }
  const allow=variant('allow','global',4,300,'upstream'), deny=variant('deny','session',2,200,'gateway');
  const keep=variant('keep','model',3,100,'temporary');
  const configured = [{familyKey:'server',count:9,lastSeen:300,variants:[allow,deny,keep]}];
  const data = {views:{configured}}, copy=structuredClone(data);
  const filtered = filterInbox(data,'configured',{action:'deny',scope:'session',text:'SERVER 502 gateway'});
  assert.equal(filtered.total,1);
  assert.deepEqual(filtered.items[0].variants,[deny]);
  assert.equal(filtered.items[0].count,2);
  assert.equal(filtered.items[0].lastSeen,200);
  assert.equal(filterInbox(data,'configured',{action:'deny',text:'upstream'}).items.length,0);
  assert.equal(filterInbox(data,'configured',{action:'deny',scope:'model'}).items.length,0);
  assert.deepEqual(filterInbox(data,'configured',{action:'keep'}).items[0].variants,[keep]);
  assert.deepEqual(filterInbox(data,'configured',{scope:'global',text:'blue CHAT-a'}).items[0].variants,[allow]);
  assert.deepEqual(data,copy);
});

test('filtering to one variant does not narrow ignore, or make configured records pending on restore', () => {
  const entries = [['A','blue'],['A','green'],['B','blue']].map(([sessionId,message],i)=>{
    const error=errorSignature({code:'SERVER',status:502,message});
    return {id:String(i),sessionId,provider:'p',model:'m',time:i,seq:i,error,groupId:groupId('p','m',error.fingerprint)};
  });
  const groups=groupErrors(entries).map(group=>({...group,current:{action:'keep',source:'original'}}));
  const pending=groupFamiliesFromGroups(groups);
  const [match]=filterInbox({views:{pending}},'pending',{text:'green'}).items;
  assert.equal(match.variants.length,1); assert.equal(match.count,1);
  assert.equal(pending[0].variants.length,2); assert.equal(pending[0].count,3);
  assert.deepEqual(partitionErrorEntries(entries,[],[{key:match.familyKey}]).ignored,entries);
  const rules=groups.map(({error})=>({scope:'global',target:'*',action:'deny',error}));
  const restored=partitionErrorEntries(entries,rules,[]);
  assert.deepEqual(restored.configured,entries); assert.deepEqual(restored.pending,[]);
});

test('ignored summaries remain discoverable; rule-only filters do not hide pending errors', () => {
  const error = errorSignature({code:'AUTH',status:401,message:'token expired'});
  const sample = {id:'v',count:0,lastSeen:200,summaryOnly:true,error,latest:{sessionId:'s'},
    current:{action:'deny',source:'model'},provider:'one',model:'two'};
  const pending = {...sample,id:'p',summaryOnly:false,count:2,current:{action:'keep',source:'original'}};
  const family = {familyKey:'auth',count:2,lastSeen:200,variants:[pending,sample]};
  const data = {views:{pending:[{...family,variants:[pending]}],ignored:[family],configured:[family]}};
  const summary = filterInbox(data,'configured',{action:'deny'}).items[0];
  assert.equal(summary.summaryOnly,true); assert.equal(summary.count,0);
  assert.equal(filterInbox(data,'pending',{action:'deny',scope:'model'}).items,data.views.pending);
  assert.equal(filterInbox(data,'ignored',{text:'expired 401'}).items[0],family);
  assert.equal(filterInbox(data,'ignored',{text:'missing'}).items.length,0);
  assert.deepEqual(filterInbox(null,'rules'),{items:[],total:0,filtered:false});
  assert.deepEqual(filterInbox(null,'configured',{action:'deny'}),{items:[],total:0,filtered:true});
});

test('offline routes permit future request rules, never a forced retry for protected events', () => {
  const group = {id:'q',provider:'old',model:'route',error:{fingerprint:'sample'},latest:{sessionId:'A'},
    current:{canOverride:false},canAllow:true,ruleFingerprint:'quota'};
  const rule = {scope:'global',target:'*',action:'deny',error:{fingerprint:'quota'}};
  const editor = ruleEditor(group,[rule],undefined,'pending');
  assert.equal(editor.canAllow,true);
  assert.equal(editor.saved.global,'deny');
  assert.equal(ruleEditor({...group,protected:true},[],undefined,'pending').canAllow,false);
  assert.equal(ruleEditor({...group,canAllow:false},[],undefined,'pending').canAllow,false);
});

test('an incomplete route only offers the actual session and global, never an empty model target', () => {
  const error = errorSignature({code:'UNKNOWN_PROVIDER',message:'unavailable'});
  const global = {scope:'global',target:'*',action:'deny',error};
  for (const [provider,model] of [['','m'],['p',''],['',''],[undefined,'m'],['p',undefined]]) {
    const group = {id:'q',provider,model,error,latest:{sessionId:'observed'},canAllow:true};
    const legacy = {scope:'model',target:ruleTarget('model','observed',provider,model),action:'allow',error};
    const editor = ruleEditor(group,[legacy,global],undefined,'ignored');
    assert.equal(editor.scope,'session'); assert.equal(editor.session,'observed');
    assert.deepEqual(editor.scopes,['session','global']);
    assert.equal(editor.canSave('model','keep'),false); assert.equal(editor.canAllowFor('model'),false);
    assert.equal(editor.canSave('session','deny'),true); assert.equal(editor.canSave('global','keep'),true);
    assert.equal(ruleEditor(group,[],'here','pending').session,'here');
    const info = {targets:[{scope:'model',target:legacy.target,canAllow:true}]};
    assert.equal(savedEditor(legacy,info,[legacy],{action:'keep'}).canSave,true);
  }
});

test('a stored request boundary applies only to the same scope, target and error', () => {
  const error = errorSignature({code:'SERVER',message:'offline'});
  const group = {id:'one',provider:'p',model:'m',error,latest:{sessionId:'s'},canAllow:false,canAllowInSession:false};
  const scopes = ['session','model','global'];
  for (const scope of scopes) {
    const rule = {scope,target:ruleTarget(scope,'s','p','m'),action:'deny',requestBoundary:true,error};
    const editor = ruleEditor(group,[rule],undefined,'ignored');
    for (const target of scopes) assert.equal(editor.canAllowFor(target),target===scope);
    assert.equal(ruleEditor({...group,protected:true},[rule],undefined,'ignored').canAllowFor(scope),false);
    assert.equal(ruleEditor(group,[{...rule,target:'other'}],undefined,'ignored').canAllowFor(scope),false);
    const different = {...rule,error:errorSignature({code:'SERVER',message:'unrelated'})};
    assert.equal(ruleEditor(group,[different],undefined,'ignored').canAllowFor(scope),false);
  }
  const legacy = {scope:'session',target:'s',action:'allow',error};
  assert.equal(ruleEditor(group,[legacy],'s','ignored').canAllowFor('session'),true);
  assert.equal(ruleEditor(group,[legacy],'other','ignored').canAllowFor('session'),false);
  assert.equal(ruleEditor(group,[{...legacy,requestBoundary:false}],'s','ignored').canAllowFor('session'),false);
  assert.equal(ruleEditor(group,[{...legacy,action:'keep'}],'s','ignored').canAllowFor('session'),false);
  const visible = ruleEditor({...group,canAllow:true},[],undefined,'ignored');
  assert.equal(visible.canAllowFor('session'),false); assert.equal(visible.canAllowFor('model'),true);
});

test('ignored drafts can use another visible amount only for the matching saved quota rule and target', () => {
  const sessionId = 's', provider = 'p', model = 'm';
  function row(amount, boundary) {
    const error = errorSignature({code:'AUTH',status:boundary ? 403 : undefined,message:
      'Factory: Not enough quota to pre-consume for this request: ¥0 remaining, ¥'+amount+
      ' required (request-id=fixture) (HTTP 403, insufficient_user_quota)'});
    return {id:'entry-'+amount,sessionId,provider,model,error,boundary,time:amount,seq:amount,
      groupId:groupId(provider,model,error.fingerprint)};
  }
  const request = row(1,true), sample = row(2,false);
  const inbox = {entries:[request],ignored:[{sample,key:errorFamilyKey(provider,model,sample.error)}]};
  assert.notEqual(inbox.ignored[0].key,errorFamilyKey(provider,model,request.error));
  const observed = observedFailures(inbox,sessionId);
  const group = {...groupErrors([sample])[0],summaryOnly:true,canAllow:observed.requests.has(sample.groupId),
    ruleFingerprint:ruleSignature(sample.error).fingerprint,requiresConfirmation:true};
  assert.equal(group.canAllow,false);
  const scopes = ['session','model','global'];
  for (const scope of scopes) {
    const target = ruleTarget(scope,sessionId,provider,model);
    const rule = {id:'template',scope,target,action:'deny',requestBoundary:false,error:ruleSignature(request.error)};
    const rules = [rule], ruleInfo = describeRules(rules,inbox,sessionId);
    const saved = savedEditor(rule,ruleInfo.template,rules,{action:'allow'});
    assert.equal(saved.canSave,true); assert.equal(saved.confirm,true);
    const ignored = ruleEditor(group,rules,sessionId,'ignored',ruleInfo);
    for (const choice of scopes) assert.equal(ignored.canAllowFor(choice),choice===scope);
    assert.equal(ruleEditor(group,rules,sessionId,'ignored').canAllowFor(scope),false);
    assert.equal(ruleEditor(group,[],sessionId,'ignored',ruleInfo).canAllowFor(scope),false);
    assert.equal(ruleEditor({...group,protected:true},rules,sessionId,'ignored',ruleInfo).canAllowFor(scope),false);
    const wrong = {template:{targets:[{scope,target:'other',canAllow:true},
      {scope:scope==='session'?'model':'session',target,canAllow:true}]}};
    assert.equal(ruleEditor(group,rules,sessionId,'ignored',wrong).canAllowFor(scope),false);
    const exact = {...rule,id:'exact',error:sample.error};
    for (const both of [[rule,exact],[exact,rule]]) {
      const info = describeRules(both,inbox,sessionId);
      assert.equal(ruleEditor(group,both,sessionId,'ignored',info).canAllowFor(scope),false);
    }
    const data = {sessionId,revision:1,rules,ruleInfo,views:{ignored:groupFamiliesFromGroups([group])}};
    const drafts = new Map([['ignored'+group.id,{sessionId,revision:1,key:ignored.key,scope,action:'allow'}]]);
    assert.deepEqual(inboxDrafts(drafts,data),drafts);
    const hidden = describeRules(rules,{...inbox,entries:[{...request,sessionId:'elsewhere'}]},sessionId);
    assert.equal(inboxDrafts(drafts,{...data,ruleInfo:hidden}).size,0);
    assert.equal(inboxDrafts(drafts,{...data,ruleInfo:undefined}).size,0);
  }
});

test('an exact rule shadows template evidence in either order, without borrowing its proof', () => {
  const error = errorSignature({code:'AUTH',status:403,message:
    'Not enough quota to pre-consume for this request: ¥0 remaining, ¥1 required (request-id=fixture) (HTTP 403, insufficient_user_quota)'});
  const normalized = ruleSignature(error);
  assert.notEqual(normalized.fingerprint,error.fingerprint);
  const group = {id:'quota',provider:'p',model:'m',latest:{sessionId:'s'},error,ruleFingerprint:normalized.fingerprint,canAllow:false};
  const template = {scope:'model',target:ruleTarget('model','s','p','m'),action:'deny',requestBoundary:true,error:normalized};
  const exact = {...template,action:'keep',requestBoundary:false,error};
  const select = rules => ruleEditor(group,rules,'s','ignored');
  assert.equal(select([template]).canAllowFor('model'),true);
  assert.equal(select([]).usesTemplate('model'),true);
  assert.equal(select([template]).usesTemplate('model'),true);
  for (const rules of [[template,exact],[exact,template]]) {
    const editor = select(rules);
    assert.equal(editor.saved.model,'keep');
    assert.equal(editor.canAllowFor('model'),false);
    assert.equal(editor.usesTemplate('model'),false);
    assert.equal(editor.usesTemplate('session'),true);
    assert.equal(editor.usesTemplate('global'),true);
  }
  const info = {targets:[{scope:'global',target:'*',canAllow:true}],requiresConfirmation:true};
  const hint = rule => savedEditor(rule,info,[rule],{scope:'global',target:'*',action:'allow'}).usesTemplate;
  assert.equal(hint(template),true); assert.equal(hint(exact),false);
  assert.equal(hint({...template,error:{...normalized,message:'unrelated [金额] required'}}),false);
  assert.equal(hint({...template,error:{...normalized,code:'QUOTA'}}),false);
  assert.equal(hint({...template,error:{...normalized,status:401}}),false);
  assert.equal(select([exact,{...exact,requestBoundary:true}]).canAllowFor('model'),false); // First exact match wins.
  assert.equal(select([{...template,requestBoundary:false},{...exact,requestBoundary:true}]).canAllowFor('model'),true);
});

test('same-message HTTP 402 and 429 stay distinct in approvals, edits and removals at the same target', () => {
  const rules=[402,429].map(status=>({id:'id'+status,scope:'global',target:'*',action:'deny',requestBoundary:true,
    error:errorSignature({code:'RATE_LIMIT',status,message:'Request failed'})}));
  const info=describeRules(rules,{entries:[],ignored:[]});
  assert.notEqual(rules[0].error.fingerprint,rules[1].error.fingerprint);
  assert.deepEqual(rules.map(rule=>needsRiskConfirmation(rule.error)),[true,false]);
  for (const rule of rules) {
    const {error}=rule, title='RATE_LIMIT · HTTP '+error.status;
    const labels=errorLabels(error);
    assert.deepEqual(labels,{title,detail:title+' · Request failed',short:title+' · #'+error.fingerprint.slice(0,8)});
    const edit=savedEditor(rule,info[rule.id],rules,{action:'allow'});
    assert.ok(edit.canSave && edit.confirm);
    const group={error,provider:'p',model:'m'};
    for (const choice of [
      {group,input:{op:'error-rule',scope:'global',sessionId:'A',action:'allow',revision:0}},
      {group:rule,input:{...edit.input,revision:0}},
      {group:rule,input:{op:'remove-error-rule',ruleId:rule.id,revision:0}}
    ]) {
      const view=confirmationView(choice,0);
      assert.equal(view.error,labels.detail); assert.deepEqual(view.target,['allTargets']);
      assert.equal(view.removing,choice.input.op==='remove-error-rule');
      assert.equal(view.action,view.removing?'deny':'allow'); assert.equal(view.transfer,null);
      assert.equal(view.stale,false); assert.equal(confirmationView(choice,1).stale,true);
      assert.equal(confirmationView(choice,0,409).stale,true); // Refresh still pending or failed.
      assert.equal(confirmationView(choice,0,500).stale,false);
      assert.equal(choice.input.revision,0); assert.equal(Object.hasOwn(choice.input,'confirmRisk'),false);
    }
  }
  const plain=errorLabels(errorSignature({code:'SERVER',message:'Unavailable'}));
  assert.equal(plain.detail,'SERVER · Unavailable'); assert.doesNotMatch(plain.short,/HTTP|Unavailable/);
});

test('saved move and copy previews keep the original action and identify the actual destination', () => {
  const sessionId='session-A', provider='vendor', model='family/model';
  const error=errorSignature({code:'RATE_LIMIT',status:402,message:'Request failed'});
  const entry={id:'one',sessionId,provider,model,error,boundary:true,groupId:groupId(provider,model,error.fingerprint)};
  const inbox={entries:[entry],ignored:[]};
  const rule={id:'old',scope:'model',target:ruleTarget('model',sessionId,provider,model),action:'deny',error};
  const info=describeRules([rule],inbox).old;
  const original=['modelTarget',{provider,model}];
  assert.deepEqual(ruleTargetLabel(rule),original);
  assert.deepEqual(ruleTargetLabel({scope:'model',target:'old/model'}),['storedModelTarget',{target:'old/model'}]);
  for (const copy of [false,true]) for (const scope of ['global','session']) {
    const target=ruleTarget(scope,sessionId,provider,model);
    const edit=savedEditor(rule,info,[rule],{scope,target,copy,action:'allow',revision:7},7);
    assert.ok(edit.canSave && edit.confirm);
    const choice={input:{...edit.input,revision:7},group:rule};
    const view=confirmationView(choice,7);
    assert.deepEqual(view.source,{target:original,action:'deny'});
    assert.deepEqual(view.target,scope==='global'?['allTargets']:['sessionTarget',{id:sessionId}]);
    assert.equal(view.action,'allow'); assert.equal(view.transfer,copy?'copyRule':'moveRule');
    assert.equal(confirmationView(choice,8).stale,true); assert.equal(choice.input.revision,7);
    const stored=[structuredClone(rule)];
    editSavedRule(stored,{...choice.input,confirmRisk:true},inbox);
    assert.deepEqual(ruleTargetLabel(stored.at(-1)),view.target); assert.equal(stored.at(-1).action,view.action);
    assert.equal(stored.length,copy?2:1);
    if (copy) assert.deepEqual(stored[0],rule); else assert.equal(stored[0].id,rule.id);
  }
  const group={error,provider,model,latest:{sessionId:'newer-session'}};
  const input={op:'error-rule',scope:'model',action:'allow',sessionId,revision:7};
  const view=confirmationView({input,group,previousAction:'keep'},7);
  assert.deepEqual(view.source,{target:original,action:'keep'}); assert.deepEqual(view.target,original);
  assert.deepEqual(confirmationView({group,input:{...input,scope:'session'}},7).target,['sessionTarget',{id:sessionId}]);
});

test('an open saved approval loses only its exact destination when request evidence expires', () => {
  const error=errorSignature({code:'RATE_LIMIT',status:402,message:'Please retry'});
  const rule={id:'r',scope:'global',target:'*',action:'deny',error,requestBoundary:true};
  const entry={id:'A:2',sessionId:'A',provider:'blue',model:'small',error,boundary:true,seq:2,time:2,
    groupId:groupId('blue','small',error.fingerprint)};
  const other={...entry,id:'B:2',sessionId:'B'};
  const snapshot=(entries,ignored=[])=>({revision:7,rules:[rule],ruleInfo:describeRules([rule],{entries,ignored})});
  const before=snapshot([entry]);
  const draft={revision:7,scope:'session',target:'A',action:'allow',copy:true};
  const edit=savedEditor(rule,before.ruleInfo.r,before.rules,draft,before.revision);
  assert.ok(edit.canSave && edit.confirm);
  const choice={group:rule,input:{...edit.input,revision:7}};
  const preview=(data,status)=>confirmationView(choice,data.revision,status,data.ruleInfo);
  const unchanged={...snapshot([other,entry]),inboxRevision:8,visibilityRevision:4};
  assert.deepEqual(filterInbox(unchanged,'rules',{action:'allow'}).items,[]);
  assert.equal(preview(unchanged).stale,false); assert.equal(preview(unchanged,500).stale,false);
  assert.equal(preview(unchanged,400).stale,true); // Server rejected the target before the next read.
  assert.equal(preview(snapshot([],[{sample:entry}])).stale,false); // Summary only, still eligible.
  for (const entries of [[],[other],[{...entry,boundary:false},other]]) {
    const data=snapshot(entries), actual=[structuredClone(rule)];
    assert.equal(savedEditor(rule,data.ruleInfo.r,data.rules,draft,7).canSave,false);
    assert.throws(()=>editSavedRule(actual,{...choice.input,confirmRisk:true},{entries,ignored:[]}),{status:400});
    assert.deepEqual(actual,[rule]);
    const view=preview(data);
    assert.equal(view.stale,true); assert.deepEqual(view.target,['sessionTarget',{id:'A'}]);
    assert.equal(view.transfer,'copyRule'); assert.equal(choice.input.revision,7);
  }
  assert.equal(preview({...before,ruleInfo:{other:before.ruleInfo.r}}).stale,true);
  const remove={group:rule,input:{op:'remove-error-rule',ruleId:rule.id,revision:7}};
  assert.equal(confirmationView(remove,7,undefined,snapshot([]).ruleInfo).stale,false);
});

test('an expired observation or invalid write cannot be resubmitted; offline presets and server errors can', () => {
  const group={providerAvailable:false,error:errorSignature({code:'AUTH',status:401,message:'Request failed'})};
  const choice={group,input:{op:'error-rule',scope:'session',sessionId:'A',action:'allow',revision:7}};
  for (const status of [undefined,500,503]) assert.equal(confirmationView(choice,7,status,{}).stale,false);
  for (const status of [404,400,409]) assert.equal(confirmationView(choice,7,status,{}).stale,true);
});

test('current and historical eligibility use the recorded limit as well as the policy decision', () => {
  const failure={code:'SERVER',status:502,message:'Please retry'}, error=errorSignature(failure);
  const inherited={mode:'normal',maxRetries:5,retryableCodes:['SERVER']};
  function decision(overrides,rules=[]) {
    const state={sessions:{},models:{},defaultMaxRetries:3,...overrides};
    const {policy}=effectivePolicy(state,'A','blue','small',inherited);
    const current=decideFailure(rules,error,'A','blue','small',failure,policy);
    const {failure:ignored,...recorded}=current;
    assert.deepEqual(retryDecisionLabel(recorded),retryDecisionLabel(current));
    return recorded;
  }
  for (const overrides of [{defaultMaxRetries:0},{models:{[modelKey('blue','small')]:0}},{sessions:{A:0}}]) {
    const zero=decision(overrides);
    assert.equal(zero.retryable,true);
    assert.deepEqual(retryDecisionLabel(zero),['cannotRetry',{count:0}]);
  }
  assert.deepEqual(retryDecisionLabel(decision({})),['canRetry',{count:3}]);
  const denied=decision({},[{id:'deny',scope:'global',target:'*',action:'deny',error}]);
  assert.equal(denied.action,'deny');
  assert.deepEqual(retryDecisionLabel(denied),['cannotRetry',{count:3}]);
  assert.equal(retryDecisionLabel(undefined),null);
});

test('a record with a zero limit or missing policy does not disable other eligible requests', () => {
  const error=errorSignature({code:'RATE_LIMIT',status:402,message:'Request failed'});
  const allow={scope:'global',target:'*',action:'allow',confirmedRisk:true,error};
  const provider={mode:'normal',maxRetries:5,retryableCodes:['RATE_LIMIT']};
  const state={sessions:{A:0},models:{},defaultMaxRetries:3,retryIntervalMs:500};
  function record(id,providerAvailable=true) {
    const route=providerAvailable?'ready':'offline';
    const {policy}=effectivePolicy(state,id,route,'m',providerAvailable?provider:undefined);
    return {providerAvailable,current:decideFailure([allow],error,id,route,'m',error,policy,providerAvailable)};
  }
  const eligible=({current})=>current.retryable && current.maxRetries>0;
  const zero=record('A'), ready=record('B'), offline=record('B',false);
  assert.deepEqual([zero,ready,offline].map(eligible),[false,true,false]);
  const local=['budgetZero',{session:'A'}];
  assert.deepEqual(ruleWarnings(zero,'session','A'),[local]);
  assert.deepEqual(ruleWarnings(zero,'model','A'),[local,['otherModelRequests']]);
  assert.deepEqual(ruleWarnings(zero,'global','A'),[local,['otherRequests']]);
  assert.deepEqual(ruleWarnings(offline,'global','B'),[['missingPolicy'],['otherRequests']]);
  assert.deepEqual(ruleWarnings(record('A',false),'model','A'),[['missingPolicy'],local,['otherModelRequests']]);
  assert.deepEqual(ruleWarnings(ready,'global','B'),[]);
});

test('saved rule changes preserve identity and require a real target, changed value and confirmation', () => {
  const rule = {id:'one',action:'deny',scope:'model',target:'p/m',error:{fingerprint:'f'}};
  const info = {targets:[{scope:'model',target:'p/m',canAllow:true},{scope:'global',target:'*',canAllow:true},
    {scope:'session',target:'a',canAllow:false}],requiresConfirmation:true};
  const initial=savedEditor(rule,info,[rule]);
  assert.equal(initial.action,'deny'); assert.equal(initial.canSave,false);
  const allow=savedEditor(rule,info,[rule],{action:'allow'});
  assert.equal(allow.canSave,true); assert.equal(allow.confirm,true);
  assert.deepEqual(allow.input,{op:'edit-error-rule',ruleId:'one',scope:'model',target:'p/m',action:'allow',copy:false});
  const move={scope:'global',target:'*',action:'allow',copy:true};
  const global=savedEditor(rule,{...info,requiresConfirmation:false},[rule],move);
  assert.equal(global.input.copy,true); assert.equal(global.confirm,true);
  const conflict=savedEditor(rule,info,[rule,{...rule,id:'two',scope:'global',target:'*'}],move);
  assert.equal(conflict.canSave,false); assert.equal(conflict.collision,true);
  assert.equal(savedEditor(rule,info,[rule],{scope:'session',target:'a',action:'allow'}).canSave,false);
  assert.equal(savedEditor(rule,info,[rule],{scope:'session',target:'b',action:'deny'}).canSave,false);
  assert.equal(savedEditor(rule,info,[rule],{scope:'session',target:'b',action:'deny'}).missingTarget,true);
  assert.equal(savedEditor(rule,{...info,protected:true},[rule],{action:'allow'}).canSave,false);
});

test('an old allow newly requiring confirmation can be resubmitted in place, but never self-authorizes', () => {
  const error = errorSignature({code:'INVALID_CONFIG',message:'fixture'});
  const rule = {id:'one',action:'allow',confirmedRisk:false,scope:'session',target:'s',error};
  const here = {scope:'session',target:'s',canAllow:true};
  const inbox = {entries:[],ignored:[]}, rules = [structuredClone(rule)];
  const info = describeRules(rules,inbox)[rule.id];
  assert.equal(info.requiresConfirmation,true);
  const edit = savedEditor(rule,info,[rule],{action:'allow'});
  assert.equal(edit.unconfirmed,true); assert.equal(edit.canSave,true); assert.equal(edit.confirm,true);
  assert.deepEqual(edit.input,{op:'edit-error-rule',ruleId:'one',scope:'session',target:'s',action:'allow',copy:false});
  assert.equal(savedEditor(rule,info,[rule],{action:'allow',revision:1},2).canSave,false);
  const retryable = () => decideFailure(rules,error,'s','p','m',error,{retryableCodes:[],maxRetries:3}).retryable;
  assert.equal(retryable(),false);
  assert.throws(()=>editSavedRule(rules,edit.input,inbox),/确认/);
  assert.equal(retryable(),false);
  editSavedRule(rules,{...edit.input,confirmRisk:true},inbox);
  assert.equal(retryable(),true); assert.equal(rules[0].id,rule.id);
  const confirmed = savedEditor({...rule,confirmedRisk:true},info,[rule]);
  assert.equal(confirmed.unconfirmed,false); assert.equal(confirmed.canSave,false);
  const ordinary = savedEditor(rule,{...info,requiresConfirmation:false},[rule]);
  assert.equal(ordinary.unconfirmed,false); assert.equal(ordinary.canSave,false);
  for (const blocked of [{protected:true},{targets:[]},{targets:[{...here,canAllow:false}]}]) {
    assert.equal(savedEditor(rule,{...info,...blocked},[rule]).canSave,false);
  }
  assert.equal(savedEditor(rule,info,[rule],{scope:'global',target:'*'}).canSave,false);
  const deny = savedEditor(rule,info,[rule],{action:'deny'});
  assert.equal(deny.canSave,true); assert.equal(deny.confirm,false);
  const group = {id:'q',provider:'p',model:'m',error,latest:{sessionId:'s'},requiresConfirmation:true,current:{ruleId:'one'}};
  assert.equal(ruleEditor(group,[rule],undefined,'ignored').unconfirmed,true);
  assert.equal(ruleEditor(group,[{...rule,confirmedRisk:true}],undefined,'ignored').unconfirmed,false);
  assert.equal(ruleEditor(group,[{...rule,id:'other'}],undefined,'ignored').unconfirmed,false);
});

test('the sixth family can displace an editor without losing its selected variant or leaking into another session', () => {
  const entry = (n,model='route-'+n) => {
    const error = errorSignature({code:'SERVER',status:502,message:'message-'+n});
    return {id:'entry-'+n,sessionId:'A',seq:n,time:n,provider:'p',model,error,groupId:groupId('p',model,error.fingerprint)};
  };
  const stamp = {sessionId:null,revision:7};
  const rows = [entry(0,'route-1'),...[1,2,3,4,5].map(n=>entry(n))];
  const snapshot = entries => ({...stamp,inboxRevision:entries.length,rules:[],views:{ignored:[],
    pending:groupFamiliesFromGroups(groupErrors(entries).map(g=>({...g,canAllow:true,current:{action:'keep',source:'original'}})))}});
  const before = snapshot(rows), after = snapshot([entry(6),...rows]);
  const family = filterInbox(before,'pending').items[4], chosen = family.variants[1];
  assert.equal(filterInbox(after,'pending').items[5].familyKey,family.familyKey);
  const familyKey = 'pending'+family.familyKey, key = 'pending'+chosen.id;
  const editor = ruleEditor(chosen,[],undefined,'pending');
  const drafts = new Map([[familyKey,{...stamp,id:chosen.id,session:editor.session}],
    [key,{...stamp,key:editor.key,scope:'session',action:'allow'}]]);
  const hidden = filterInbox(after,'pending',{text:'message-1'}).items[0];
  assert.equal(hidden.variants.length,1); assert.notEqual(hidden.variants[0].id,chosen.id);
  const restored = inboxDrafts(drafts,after);
  assert.deepEqual(restored,drafts);
  assert.equal(restored.has('pending'+hidden.variants[0].id),false);
  assert.equal(inboxDrafts(drafts,{...after,revision:8}).size,0);
  assert.equal(inboxDrafts(drafts,{...after,sessionId:'B'}).size,0);
  assert.equal(inboxDrafts(drafts,{...after,views:{ignored:[family],pending:[]}}).size,0);
  assert.equal(inboxDrafts(drafts,snapshot([...rows,{...rows[0],id:'new',sessionId:'B',time:12}])).size,0);
  const expired = inboxDrafts(drafts,snapshot(rows.slice(1)));
  assert.equal(expired.size,0); assert.equal(inboxDrafts(expired,before).size,0);
  for (const change of [{summaryOnly:true},{protected:true},{canAllowInSession:false}]) {
    const stale = structuredClone(after);
    Object.assign(stale.views.pending[5].variants[1],change);
    assert.equal(inboxDrafts(drafts,stale).has(key),false);
  }
});

test('saved drafts retain only visible destinations and never inherit a new version or risk consent', () => {
  const error = errorSignature({code:'AUTH',message:'credentials'});
  const rule = {id:'rule',scope:'global',target:'*',action:'deny',error};
  const entry = {id:'entry',provider:'p',model:'m',sessionId:'A',error,boundary:true};
  const stamp = {sessionId:'A',revision:2};
  const snapshot = entries => ({...stamp,rules:[rule],ruleInfo:describeRules([rule],{entries,ignored:[]},'A')});
  const data = snapshot([entry]), draft = {...stamp,scope:'session',target:'A',action:'allow',copy:true};
  const drafts = new Map([[rule.id,draft]]);
  assert.deepEqual(filterInbox(data,'rules',{action:'allow'}).items,[]);
  const retained = inboxDrafts(drafts,data);
  const edit = savedEditor(rule,data.ruleInfo.rule,data.rules,retained.get(rule.id),data.revision);
  assert.equal(edit.canSave,true); assert.equal(edit.confirm,true); assert.equal(edit.input.copy,true);
  assert.equal('confirmRisk' in edit.input,false);
  const conflict = inboxDrafts(drafts,{...data,revision:3}).get(rule.id);
  assert.deepEqual(conflict,stamp);
  const stale = savedEditor(rule,data.ruleInfo.rule,data.rules,conflict,3);
  assert.equal(stale.conflict,true); assert.equal(stale.canSave,false);
  const expired = inboxDrafts(drafts,snapshot([]));
  assert.deepEqual(expired.get(rule.id),{...stamp,target:''});
  assert.equal(inboxDrafts(expired,data).get(rule.id).target,'');
  assert.equal(inboxDrafts(drafts,snapshot([{...entry,boundary:false}])).size,0);
  assert.equal(inboxDrafts(drafts,{...data,sessionId:'B'}).size,0);
  assert.equal(inboxDrafts(drafts,{...data,rules:[]}).size,0);
  assert.equal(inboxDrafts(drafts,null).size,0);
});

test('a saved rule is searchable by one visible related record without mixing two targets',()=>{
  const rule={id:'r',scope:'global',target:'*',action:'deny',error:{code:'AUTH',status:403,message:'declined'}};
  const data={rules:[rule],ruleInfo:{r:{history:[{sessionId:'A12',provider:'blue',model:'one'},
    {sessionId:'B23',provider:'green',model:'two'}]}}};
  const search=text=>filterInbox(data,'rules',{action:'deny',text}).items;
  assert.deepEqual(search('403 Blue A12 one'),[rule]);
  assert.deepEqual(search('403 blue B23'),[]);
  assert.deepEqual(search('403 two green'),[rule]);
  data.ruleInfo.r.history=[];
  assert.deepEqual(search('403 blue'),[]);
  assert.deepEqual(search('403'),[rule]);
});
