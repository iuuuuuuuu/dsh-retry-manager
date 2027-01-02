import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {errorSignature,createInbox,groupId,groupErrors,groupErrorFamilies,errorFamilyKey,partitionErrorEntries} from '../src/errors.js';
import {decideFailure,executionPolicy,ruleTarget,ruleSignature,errorRuleSchema} from '../src/rules.js';
import {describeRules,editSavedRule} from '../src/rule-management.js';
import {createStore} from '../src/state.js';
const policy={mode:'normal',maxRetries:3,retryableCodes:['SERVER','TRANSPORT'],initialDelayMs:100,maxDelayMs:100,jitterRatio:0};
const f={code:'PI_AI_ERROR',message:'Gateway failed an unclassified request'};
const error=errorSignature(f);
const rule=(scope,action,session='s')=>({id:randomUUID(),scope,target:ruleTarget(scope,session,'p','m'),action,error,confirmedRisk:false,createdAt:1,updatedAt:1});
test('scoped rule resolution: keep blocks wider overrides, removal restores inheritance',()=>{
 const global=rule('global','allow'),model=rule('model','deny'),session=rule('session','keep');
 const decide=(rules,s='s',p='p',m='m')=>decideFailure(rules,error,s,p,m,f,policy);
 assert.equal(decide([]).retryable,false);assert.equal(decide([global]).retryable,true);
 assert.equal(decide([global,model]).retryable,false);assert.equal(decide([global,model,session]).retryable,false);
 assert.equal(decide([global,model,session]).source,'session');assert.equal(decide([global,model],'other').source,'model');
 assert.equal(decide([global,model],'s','different').source,'global');assert.equal(decide([global],'s','different').retryable,true);
 const exact=errorSignature({...f,message:'A different gateway failure'});assert.equal(decideFailure([global],exact,'s','p','m',{...f,message:exact.message},policy).retryable,false);
 assert.equal(decideFailure([global],error,'s','p','m',f,policy,false).retryable,false);
});
test('risk confirmation enforced by persisted schema; protected lifecycle codes never allowed',()=>{
 assert.throws(()=>errorRuleSchema.parse(rule('global','allow')));
 const auth={code:'AUTH',message:'401 invalid_api_key',status:401};const r={...rule('model','allow'),error:errorSignature(auth)};
 assert.throws(()=>errorRuleSchema.parse(r));assert.equal(errorRuleSchema.parse({...r,confirmedRisk:true}).action,'allow');
 for(const code of ['ABORTED','CONTEXT_WINDOW_EXCEEDED','IMAGE_OFFLOAD_REQUIRED']){
  const e=errorSignature({code,message:'protected'});const override={...rule('global','allow'),error:e,confirmedRisk:true};
  assert.throws(()=>errorRuleSchema.parse(override));assert.equal(decideFailure([override],e,'s','p','m',{code,message:'protected'},policy).retryable,false);
 }
});
test('execution key is independent of which failure matched and preserves original failure facts',()=>{
 const r=rule('global','allow'),p=executionPolicy(policy,[r]);const original=Object.freeze({...f,status:503,providerRetryAfterMs:75,requestId:'diag'});
 const actual=decideFailure([r],error,'s','p','m',original,policy);assert.equal(actual.failure,original);
 assert.deepEqual(p.retryableCodes,['SERVER','TRANSPORT','PI_AI_ERROR']);assert.equal(p.maxRetries,3);assert.equal(policy.retryableCodes.length,2);
});
test('redaction removes nested JSON credentials, bearer values, URL query and request body',()=>{
 const fake='fake-value-never-a-real-secret';
 const sig=errorSignature({code:'AUTH',message:'401: '+JSON.stringify({code:'invalid_api_key',api_key:fake,'x-api-key':fake,clientSecret:fake,'x-access-token':fake,error:{message:'token='+fake,authorization:'Bearer '+fake,headers:{authorization:fake}},request:{messages:[{text:'private prompt'}]},url:'https://example.invalid/v1/'+fake+'?api_key='+fake,request_id:'random123'})});
 assert.equal(sig.status,401);assert.ok(!JSON.stringify(sig).includes(fake));assert.ok(!JSON.stringify(sig).includes('private prompt'));assert.ok(sig.message.includes('invalid_api_key'));
 const second=errorSignature({code:'AUTH',message:'401: '+JSON.stringify({code:'invalid_api_key',api_key:'other-secret','x-api-key':'other-secret',clientSecret:'other-secret','x-access-token':'other-secret',error:{message:'token=other-secret',authorization:'Bearer other-secret',headers:{authorization:'other-secret'}},request:{messages:[]},url:'https://example.invalid/v1/other-secret?api_key=other-secret',request_id:'random456'})});
 assert.equal(sig.fingerprint,second.fingerprint);
 assert.notEqual(errorSignature({code:'TRANSPORT',message:'TLS close_notify'}).fingerprint,sig.fingerprint);
});
test('invalid tool arguments hide parser echoes and model output without widening existing exact rules',()=>{
 const code='INVALID_TOOL_ARGUMENTS';
 const message="Tool call \"sample\": unexpected token near \"PARSER_ECHO\"";
 const failure=Object.freeze({code,message});
 const other={code,message:'Tool call "sample": PARSER_ECHO\n\nReceived arguments:\n["MODEL_OUTPUT"]'};
 const malformed={code,message:'Tool call "sample": API error (403): PARSER_ECHO\n\nReceived arguments:\n{"command":"MODEL_OUTPUT"'};
 const first=errorSignature(failure), second=errorSignature(other);
 for(const signature of [first,second,errorSignature(malformed)]){
  assert.doesNotMatch(signature.message,/PARSER_ECHO|MODEL_OUTPUT|Received arguments/);
  assert.equal(signature.code,code);assert.equal(signature.status,undefined);
 }
 assert.equal(errorSignature({...malformed,status:400}).status,400);
 assert.notEqual(first.fingerprint,second.fingerprint);
 // A rule saved by 0.4.1 must still match just its original failure.
 const old={code,message,fingerprint:'757d75c0eeaae004b9e022d245af2a7ca7588fc75ab58bcd460151daf6a8e42b'};
 const saved=errorRuleSchema.parse({...rule('model','allow'),error:old});
 assert.deepEqual(saved.error,first);
 const decision=decideFailure([saved],first,'s','p','m',failure,policy);
 assert.equal(decision.failure,failure);assert.equal(decision.retryable,true);
 assert.equal(decideFailure([saved],second,'s','p','m',other,policy).retryable,false);
});
test('inbox persists, deduplicates exact attempt seq, retains distinct TLS and AUTH attempts, and does not write configuration',async()=>{
 const dir=await mkdtemp(join(process.env.DSH_TEST_ROOT||tmpdir(),'error-inbox-'));try{
  const file=join(dir,'errors.json'),config=await createStore(join(dir,'state.json')),inbox=await createInbox(file);
  const entry=(seq,code='AUTH')=>{const e=errorSignature({code,message:code==='AUTH'?'401 invalid_api_key':'TLS closed'});return{id:'s:'+seq,groupId:groupId('p','m',e.fingerprint),sessionId:'s',provider:'p',model:'m',turn:1,step:1,seq,time:Date.now(),error:e,boundary:true,outcome:'observed'}};
  await inbox.record(entry(1));await inbox.record({...entry(1),outcome:'retrying'});await inbox.record(entry(1));await inbox.record(entry(2));await inbox.record(entry(3,'TRANSPORT'));
  assert.equal(inbox.snapshot().entries.length,3);assert.equal(inbox.snapshot().entries.find(x=>x.seq===1).outcome,'retrying');assert.equal(groupErrors(inbox.snapshot().entries).find(x=>x.error.code==='AUTH').count,2);
  assert.equal(groupErrors(inbox.snapshot().entries).length,2);assert.equal(groupErrors(inbox.snapshot().entries,'other').length,0);assert.equal(config.snapshot().revision,0);
  await inbox.record({...entry(1),outcome:'terminal'});await inbox.record({...entry(1),outcome:'scheduled'});assert.equal(inbox.snapshot().entries.find(x=>x.seq===1).outcome,'terminal');
  assert.equal((await createInbox(file)).snapshot().entries.length,3);assert.ok(!JSON.stringify(inbox.snapshot()).includes('private prompt'));
  await writeFile(file,'broken');await assert.rejects(createInbox(file),/读取失败/);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('retention prunes expired entries from disk at startup',async()=>{
 const dir=await mkdtemp(join(process.env.DSH_TEST_ROOT||tmpdir(),'error-expiry-'));try{
  const e=errorSignature({code:'SERVER',message:'old gateway error'}),file=join(dir,'errors.json');
  const entry={id:'old:1',groupId:groupId('p','m',e.fingerprint),sessionId:'s',provider:'p',model:'m',turn:1,step:1,seq:1,time:Date.now()-31*86400000,error:e,boundary:true,outcome:'observed'};
  await writeFile(file,JSON.stringify({version:1,revision:1,entries:[entry]}));const inbox=await createInbox(file);
  assert.equal(inbox.snapshot().entries.length,0);assert.equal(JSON.parse(await readFile(file,'utf8')).entries.length,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('inbox cap discards only oldest attempts and recognizes the actual adapter status wrapper',async()=>{
 assert.equal(errorSignature({code:'AUTH',message:'fixture API error (401): {"code":"invalid_api_key"}'}).status,401);
 const dir=await mkdtemp(join(process.env.DSH_TEST_ROOT||tmpdir(),'error-cap-'));try{
  const file=join(dir,'errors.json'),e=errorSignature({code:'SERVER',message:'bounded error'}),now=Date.now();
  const make=i=>({id:'cap:'+i,groupId:groupId('p','m',e.fingerprint),sessionId:'s',provider:'p',model:'m',turn:1,step:1,seq:i,time:now-1000+i,error:e,boundary:true,outcome:'observed'});
  await writeFile(file,JSON.stringify({version:1,revision:1,entries:Array.from({length:1000},(_,i)=>make(999-i))}));const inbox=await createInbox(file);await inbox.record(make(1000));
  assert.equal(inbox.snapshot().entries.length,1000);assert.equal(inbox.snapshot().entries[0].id,'cap:1000');assert.ok(!inbox.snapshot().entries.some(x=>x.id==='cap:0'));
  assert.equal(JSON.parse(await readFile(file,'utf8')).entries.length,1000);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('display families merge same provider/model status while retaining exact variants for rules',()=>{
 const a=errorSignature({code:'SERVER',status:502,message:'502 connection closed before message completed'});
 const b=errorSignature({code:'SERVER',status:502,message:'502 peer closed connection without TLS close_notify'});
 const c=errorSignature({code:'SERVER',status:503,message:'503 service unavailable'});
 const make=(id,error)=>({id,groupId:groupId('p','m',error.fingerprint),sessionId:'s',provider:'p',model:'m',turn:1,step:1,seq:Number(id),time:Date.now()+Number(id),error,boundary:true,outcome:'observed'});
 const families=groupErrorFamilies([make('1',a),make('2',b),make('3',c)]);
 assert.equal(families.length,2);const f502=families.find(x=>x.error.status===502);assert.equal(f502.count,2);assert.equal(f502.variantCount,2);assert.equal(f502.variants.length,2);assert.notEqual(f502.variants[0].id,f502.variants[1].id);
});

test('family display is stable, newest-first, session-isolated, and never counts the same event twice',()=>{
 const a=errorSignature({code:'SERVER',status:502,message:'502 closed'}),b=errorSignature({code:'SERVER',status:502,message:'502 TLS interrupted'});
 const make=(seq,error,provider='p',model='m',sessionId='s')=>({id:sessionId+':'+seq,groupId:groupId(provider,model,error.fingerprint),sessionId,provider,model,turn:1,step:1,seq,time:1000+seq,error,boundary:true,outcome:'terminal'});
 const older=make(1,a),newer=make(4,b),duplicate={...newer};
 const entries=[older,make(2,a,'other'),make(3,b,'p','other'),newer,duplicate,make(5,b,'p','m','other-session')];
 const scoped=groupErrorFamilies(entries,'s');assert.equal(scoped.length,3);const family=scoped.find(x=>x.provider==='p'&&x.model==='m');
 assert.equal(family.count,2);assert.equal(family.latest.seq,4);assert.equal(family.variants[0].error.fingerprint,b.fingerprint);assert.equal(family.firstSeen,1001);assert.equal(family.lastSeen,1004);
 assert.equal(groupErrors(entries,'s').find(x=>x.error.fingerprint===b.fingerprint&&x.model==='m').count,1);
 const key=family.familyKey;assert.equal(groupErrorFamilies([...entries,make(6,a)],'s')[0].familyKey,key);
 assert.equal(groupErrorFamilies(entries,'absent').length,0);
 const una=errorSignature({code:'AUTH',status:401,message:'401 invalid key'}),forbidden=errorSignature({code:'AUTH',status:403,message:'403 forbidden'});
 assert.equal(groupErrorFamilies([make(7,una),make(8,forbidden)]).length,2);
 const x=errorSignature({code:'PI_AI_ERROR',message:'unknown x'}),y=errorSignature({code:'PI_AI_ERROR',message:'unknown y'});
 assert.equal(groupErrorFamilies([make(9,x),make(10,y)]).length,2);
});

test('pending hides only applicable explicit rules, never another session or the provider default',()=>{
 const e=errorSignature({code:'SERVER',status:502,message:'502 gateway failure'});
 const make=(sessionId,provider='p',model='m')=>({id:sessionId+provider+model,groupId:groupId(provider,model,e.fingerprint),sessionId,provider,model,turn:1,step:1,seq:1,time:Date.now(),error:e,boundary:true,outcome:'terminal'});
 const entries=[make('s'),make('other'),make('third','p','other-model')];
 assert.equal(partitionErrorEntries(entries,[],[]).pending.length,3);
 const sessionRule={...rule('session','keep'),error:e};let result=partitionErrorEntries(entries,[sessionRule],[]);
 assert.equal(result.configured.length,1);assert.equal(result.pending.length,2);assert.equal(result.configured[0].sessionId,'s');
 const key=errorFamilyKey('p','m',e);result=partitionErrorEntries(entries,[sessionRule],[{key}]);
 assert.equal(result.pending.length,1);assert.equal(result.pending[0].model,'other-model');assert.equal(result.ignored.length,2);
 const modelRule={...rule('model','deny'),error:e};assert.equal(partitionErrorEntries(entries,[modelRule],[]).configured.length,2);
 const globalRule={...rule('global','keep'),error:e};assert.equal(partitionErrorEntries(entries,[globalRule],[]).pending.length,0);
});
test('ignore is reversible, survives reload and history expiry, and has a revision independent of new failures',async()=>{
 const dir=await mkdtemp(join(process.env.DSH_TEST_ROOT||tmpdir(),'error-visibility-'));try{
  const file=join(dir,'errors.json'),config=await createStore(join(dir,'state.json')),e=errorSignature({code:'SERVER',status:502,message:'502 failed'});
  const entry=seq=>({id:'s:'+seq,groupId:groupId('p','m',e.fingerprint),sessionId:'s',provider:'p',model:'m',turn:1,step:1,seq,time:Date.now(),error:e,boundary:true,outcome:'terminal'});
  let inbox=await createInbox(file);await inbox.record(entry(1));const key=errorFamilyKey('p','m',e);await inbox.setIgnored(0,key,entry(1));
  const saved=inbox.snapshot();assert.equal(saved.visibilityRevision,1);assert.equal(saved.ignored.length,1);assert.equal(config.snapshot().revision,0);
  await inbox.record(entry(2));assert.equal(inbox.snapshot().visibilityRevision,1);assert.equal(inbox.snapshot().ignored[0].sample.id,'s:2');
  await assert.rejects(inbox.setIgnored(0,key,null),e=>e.status===409);assert.equal(inbox.snapshot().ignored.length,1);
  inbox=await createInbox(file);assert.equal(partitionErrorEntries(inbox.snapshot().entries,[],inbox.snapshot().ignored).pending.length,0);
  await inbox.setIgnored(1,key,null);assert.equal(inbox.snapshot().ignored.length,0);assert.equal(inbox.snapshot().entries.length,2);assert.equal(config.snapshot().revision,0);
  await inbox.setIgnored(2,key,entry(2));const disk=JSON.parse(await readFile(file,'utf8'));for(const event of disk.entries)event.time=Date.now()-31*86400000;disk.ignored[0].sample.time=Date.now()-31*86400000;await writeFile(file,JSON.stringify(disk));
  inbox=await createInbox(file);assert.equal(inbox.snapshot().entries.length,0);assert.equal(inbox.snapshot().ignored.length,1);assert.equal(inbox.snapshot().ignored[0].sample.error.fingerprint,e.fingerprint);
  await inbox.setIgnored(inbox.snapshot().visibilityRevision,key,null);assert.equal(inbox.snapshot().ignored.length,0);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('ignoring while a newer occurrence is queued preserves the latest redacted summary',async()=>{
 const dir=await mkdtemp(join(process.env.DSH_TEST_ROOT||tmpdir(),'ignore-queue-'));try{
  const e=errorSignature({code:'SERVER',status:502,message:'502 failure'}),key=errorFamilyKey('p','m',e);
  const entry=seq=>({id:'s:'+seq,groupId:groupId('p','m',e.fingerprint),sessionId:'s',provider:'p',model:'m',turn:1,step:1,seq,time:Date.now()+seq,error:e,boundary:true,outcome:'terminal'});
  const inbox=await createInbox(join(dir,'errors.json')),older=entry(1),newer=entry(2);await inbox.record(older);
  const recording=inbox.record(newer),ignoring=inbox.setIgnored(0,key,older);await Promise.all([recording,ignoring]);
  assert.equal(inbox.snapshot().ignored[0].sample.id,newer.id);assert.equal(inbox.snapshot().visibilityRevision,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('only the confirmed 403 pre-charge template ignores changing amounts and redacted request ids',()=>{
  const quota=(amount,id='fixture')=>({code:'AUTH',message:
    'Factory: Not enough quota to pre-consume for this request: ¥0.01 remaining, ¥'+amount+
    ' required (request-id='+id+') (HTTP 403, insufficient_user_quota)'});
  const first=errorSignature(quota(1));
  const second=errorSignature({...quota(2.34),status:403});
  const third=errorSignature(quota(9,randomUUID()));
  const normalized=ruleSignature(first);
  assert.notEqual(first.fingerprint,second.fingerprint);
  assert.equal(normalized.status,403);
  assert.ok(normalized.message.includes('¥[金额] required'));
  assert.deepEqual(normalized,ruleSignature(second));
  assert.deepEqual(normalized,ruleSignature(third));
  assert.equal(ruleSignature(normalized),normalized);
  const allowed={...rule('model','allow'),error:normalized,confirmedRisk:true,requestBoundary:true};
  assert.throws(()=>errorRuleSchema.parse({...allowed,requestBoundary:false}));
  assert.throws(()=>errorRuleSchema.parse({...allowed,confirmedRisk:false}));
  const decision=(rules,sample,available=true)=>decideFailure(rules,sample,'s','p','m',sample,policy,available);
  assert.equal(decision([allowed],second).retryable,true);
  assert.equal(decision([allowed],second,false).retryable,false);
  const original=quota(1);
  for (const failure of [{...original,status:401}, {...original,code:'INVALID_REQUEST'},
    {...original,message:original.message.replace('403','401')},
    {...original,message:original.message.replace('insufficient_user_quota','permission_denied')},
    {...original,message:original.message+' extra'}, {code:'AUTH',status:403,message:'insufficient_user_quota'}]) {
    const other=errorSignature(failure);
    assert.equal(ruleSignature(other),other);
    assert.equal(decision([allowed],other).ruleId,null);
    assert.equal(decision([allowed],other).retryable,false);
  }
  const exact={...rule('model','deny'),error:first};
  assert.equal(decision([exact],second).ruleId,null);
  assert.equal(decision([allowed,exact],first).ruleId,exact.id);
  assert.equal(decision([exact,allowed],second).ruleId,allowed.id);
  const local={...rule('session','keep'),error:normalized};
  assert.equal(decision([exact,local],first).ruleId,local.id);
});

test('expired legacy rules use only genuine request evidence for future overrides',()=>{
  const inbox={entries:[],ignored:[]};
  const keep=rule('model','keep');
  const change={scope:'model',target:keep.target,ruleId:keep.id,action:'allow',confirmRisk:true};
  const canAllow=()=>describeRules([keep],inbox)[keep.id].targets.find(t=>t.scope===keep.scope).canAllow;
  assert.equal(canAllow(),false);
  assert.throws(()=>editSavedRule([keep],change,inbox),{status:400});
  editSavedRule([keep],{...change,action:'deny'},inbox);
  assert.equal(keep.action,'deny');
  inbox.entries.push({id:'1',error,sessionId:'s',provider:'p',model:'m',boundary:true});
  assert.equal(canAllow(),true);
  assert.throws(()=>editSavedRule([keep],change,inbox,'different'),{status:400});
  editSavedRule([keep],change,inbox,'s');
  assert.equal(keep.requestBoundary,true);
  inbox.entries=[];
  const legacy=rule('model','allow');
  editSavedRule([legacy],{...change,ruleId:legacy.id,action:'deny'},inbox);
  assert.equal(legacy.requestBoundary,true);
  editSavedRule([legacy],{...change,ruleId:legacy.id},inbox);
  assert.equal(legacy.action,'allow');
  const protectedRule={...rule('model','keep'),error:errorSignature({code:'ABORTED',message:'cancelled'}),requestBoundary:true};
  for (const action of ['deny','allow']) assert.throws(()=>editSavedRule([protectedRule],
    {...change,ruleId:protectedRule.id,action},inbox),{status:400});
});
