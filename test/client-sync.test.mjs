import test from 'node:test';
import assert from 'node:assert/strict';
import { watch, sessionInterval, sameSession, modelDraft, ruleEditor, savedEditor, filterInbox } from '../src/client-sync.cjs';
import { errorSignature, groupId, partitionErrorEntries, groupErrors } from '../src/errors.js';
import { ruleTarget } from '../src/rules.js';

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
