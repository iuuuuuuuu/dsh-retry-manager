import assert from 'node:assert/strict';
import http from 'node:http';
import { createTestHost, llm, load, requireDsh } from './test-host.mjs';
import {mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises';
import { join } from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import * as plugin from '../lib/index.js';
import {attemptFailure} from '../lib/observations.js';

const pi = await load('dsh-llm-pi-ai');
const dir=await mkdtemp(join(process.env.DSH_TEST_ROOT||tmpdir(),'retry-rules-'));
const stateFile=join(dir,'state.json'),inboxFile=join(dir,'errors.json');
const { ctx, fibers, mount, start } = createTestHost();
const handles=[],plans=new Map(),calls=new Map(),sideEffects=new Map(),records=new Map(),passes=[];
const previousArg=process.argv[1],oldKey=process.env.DSH_ERROR_RULE_FIXTURE_KEY;
process.argv[1]=requireDsh.resolve('@deepseek-ai/dsh/lib/bin.js');process.env.DSH_ERROR_RULE_FIXTURE_KEY='fixture-not-a-real-key';
const invalidArgument='fixture-tool-arguments-not-for-storage';
const secret='private-fixture-credential';
const server=http.createServer(async(req,res)=>{
 try {
  assert.equal(req.url,'/v1/responses');let raw='';for await(const chunk of req)raw+=chunk;
  const marker=[...raw.matchAll(/CASE_[A-Z0-9]+/g)].at(-1)?.[0];const plan=plans.get(marker);assert.ok(plan,'undeclared test request');
  const n=(calls.get(marker)||0)+1;calls.set(marker,n);
  const spec=plan.events[Math.min(n-1,plan.events.length-1)];
  if(spec==='gateway-a'||spec==='gateway-b'||spec==='gateway-c'){res.writeHead(502,{'content-type':'application/json'});res.end(JSON.stringify({code:'upstream_unconfirmed',message:spec==='gateway-a'?'connection closed before message completed':spec==='gateway-b'?'peer closed connection without TLS close_notify':'error writing a body to connection'}));return;}
  if(spec==='auth-http'){res.writeHead(401,{'content-type':'application/json'});res.end(JSON.stringify({code:'invalid_api_key',message:'Selected key invalid',api_key:secret,request_id:randomUUID()}));return;}
  if(spec==='payment'){res.writeHead(402,{'content-type':'application/json'});res.end(JSON.stringify({code:'payment_required',message:'Payment Required: Rate limit exceeded'}));return;}
  if(spec==='retry-after'){res.writeHead(429,{'content-type':'application/json','retry-after':'30'});res.end(JSON.stringify({code:'rate_limit',message:'too many requests'}));return;}
  res.writeHead(200,{'content-type':'text/event-stream'});let seq=0;
  const event=(type,data)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,sequence_number:seq++,...data})+'\n\n');
  event('response.created',{response:{id:marker+'-'+n,object:'response',status:'in_progress',output:[]}});
  const isTool=spec==='tool'||spec==='invalid-tool';
  if(spec==='ok'||isTool){
   const item=isTool?{id:'tool-'+marker,type:'function_call',call_id:'call-'+marker,name:'record_error_rule_side_effect',
    arguments:JSON.stringify(spec==='invalid-tool'?[invalidArgument]:{marker}),status:'completed'}
    :{id:'message-'+marker,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'OK '+marker,annotations:[]}]};
   event('response.output_item.added',{output_index:0,item:{...item,status:'in_progress',...isTool?{arguments:''}:{content:[]}}});
   if(isTool)event('response.function_call_arguments.delta',{output_index:0,item_id:item.id,delta:item.arguments});
   else event('response.output_text.delta',{output_index:0,item_id:item.id,content_index:0,delta:item.content[0].text});
   event('response.output_item.done',{output_index:0,item});
   event('response.completed',{response:{id:marker+'-'+n,object:'response',status:'completed',output:[item],usage:{input_tokens:1,output_tokens:1,total_tokens:2}}});
  }else{
   const text=spec==='transport'?'connection closed before stream completed':spec==='temporary'?'Upstream service temporarily unavailable':spec==='custom'?'Gateway unclassified failure':spec==='different'?'Another unrelated gateway failure':spec==='quota'?'Insufficient quota':spec==='auth'?'Selected API key unavailable':String(spec);
   event('error',{code:spec==='auth'?'invalid_api_key':spec==='quota'?'insufficient_quota':'server_error',message:text});
  }
  res.end();
 }catch(error){console.error('FIXTURE ERROR',error);process.exitCode=1;res.destroy(error);}
});
const sockets=new Set();server.on('connection',s=>{sockets.add(s);s.once('close',()=>sockets.delete(s));});
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
const retryPath='/api/dsh-retry-manager';
const routes=new Map();const emitted=[];
const report=name=>{passes.push(name);console.log('PASS '+name)};
try{
 await start();
 const base={api:'openai-responses',baseURL:'http://127.0.0.1:'+server.address().port+'/v1',apiKeyEnv:'DSH_ERROR_RULE_FIXTURE_KEY',models:[{id:'m',contextWindow:1000000,maxTokens:1000},{id:'m2',contextWindow:1000000,maxTokens:1000}],retryPolicy:{mode:'normal',maxRetries:3,backoff:{initialDelayMs:100,maxDelayMs:100,jitterRatio:0}}};
 await mount(pi,{providers:{'rule-fixture':base,'other-fixture':base}});
 ctx.provide('connection');ctx.set('connection',{fetch:{register(route){
  assert.ok(!routes.has(route.path),'a second active handler must not replace the first');
  routes.set(route.path,route);return()=>routes.delete(route.path);
 }}});
 const toolGates=new Map(), toolFailures=new Set();
 await mount({name:'rule-test-effects',inject:['tools'],apply(child){
  child.tools.register({name:'record_error_rule_side_effect',description:'real once-only test side effect',
   parameters:{type:'object',properties:{marker:{type:'string'}},required:['marker'],additionalProperties:false},
   output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},
   execute:async({marker},{signal})=>{
    sideEffects.set(marker,(sideEffects.get(marker)||0)+1);
    if(toolFailures.has(marker))throw new Error('fixture tool failure');
    const gate=toolGates.get(marker);
    if(gate){
     // A broken cancel waits for agent idle. Let its abort unblock this very tool.
     signal.throwIfAborted();
     signal.addEventListener('abort',gate.release.resolve,{once:true});
     try {gate.entered.resolve(signal);await gate.release.promise;signal.throwIfAborted();}
     finally {signal.removeEventListener('abort',gate.release.resolve);}
    }
    return 'done';
   }
  });
  child.on('session/event',(session,event)=>{emitted.push({sessionId:session.id,event});const old=records.get(session.id)??[];old.push(event);records.set(session.id,old);});
 }});
 let retryHandle=await mount(plugin,{stateFile});
 async function unmountRetry() {
  const oldRoute=routes.get(retryPath);
  assert.ok(oldRoute,'expected an active retry handler');
  await retryHandle.dispose();
  assert.equal(routes.has(retryPath),false,'unmount must unregister the retry handler');
  assert.equal((await oldRoute.fetch(new Request('http://local'+retryPath))).status,503,'disposed handler must reject requests');
 }
 async function request(body,query='') {const route=routes.get(retryPath);assert.ok(route,'real host API route registered');const res=await route.fetch(new Request('http://local'+retryPath+query,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined));return {status:res.status,value:await res.json()};}
 async function view(sessionId){const x=await request(undefined,'?errors=1'+(sessionId?'&session='+sessionId:''));assert.equal(x.status,200);assert.equal(x.value.collectionError,null);return x.value;}
 async function inboxSnapshot() {
  const {inboxRevision,groups}=await view();
  const file=await readFile(inboxFile,'utf8');
  const {ino,mtimeNs}=await stat(inboxFile,{bigint:true});
  assert.equal(inboxRevision,JSON.parse(file).revision);
  return {inboxRevision,counts:groups.map(g=>[g.id,g.count]),ino,mtimeNs,file};
 }
 async function syncWithoutWrites(test,before) {
  const callCount=calls.get(test.marker);
  const sync=await request({op:'sync-errors',sessionId:test.agent.id});
  assert.equal(sync.status,200,JSON.stringify(sync.value));
  assert.equal(calls.get(test.marker),callCount);
  assert.deepEqual(await inboxSnapshot(),before,'sync must not re-add configured failures');
  return sync.value;
 }
 async function configure(change){const old=(await request()).value;const x=await request({...change,revision:old.revision});assert.equal(x.status,200,JSON.stringify(x.value));return x.value;}
 async function setRule(group,scope,action,sessionId,confirmRisk=false){const old=await view();const x=await request({op:'error-rule',errorId:group.id,scope,action,sessionId,confirmRisk,revision:old.revision});assert.equal(x.status,200,JSON.stringify(x.value));return x.value;}
 async function removeRules(){for(const r of (await view()).rules){const x=await request({op:'remove-error-rule',ruleId:r.id,revision:(await view()).revision});assert.equal(x.status,200);}}
 async function agent(events,provider='rule-fixture',model='m') {const marker='CASE_'+randomUUID().replaceAll('-','').toUpperCase();plans.set(marker,{events});const handle=await ctx.get('agents').create({sessionId:'rule-test-'+randomUUID(),agentOptions:{provider,model},meta:{cwd:dir}});handles.push(handle);return {agent:handle.agent,marker,provider,model};}
 async function run(test,events){plans.set(test.marker,{events});calls.set(test.marker,0);const before=emitted.length;test.agent.followup(llm.createUserMessage({content:[{type:'text',text:test.marker}],source:{kind:'user'}}));await test.agent.whenIdle();await view();return emitted.slice(before).filter(e=>e.sessionId===test.agent.id).map(e=>e.event);}
 const kind=events=>events.filter(e=>e.type==='turn/end').at(-1)?.data.reason.kind;
 const retries=events=>events.filter(e=>e.type==='llm/retry');
 await configure({op:'default',maxRetries:2,retryIntervalMs:100});
 let a=await agent(['custom']),events=await run(a,['custom']);assert.equal(calls.get(a.marker),1);assert.equal(kind(events),'error');let groups=await view(a.agent.id);let custom=groups.groups.find(x=>x.error.message.includes('Gateway unclassified'));assert.ok(custom);assert.equal(custom.count,1);assert.equal(custom.current.action,'keep');assert.equal(custom.current.retryable,false);report('unclassified failure automatically archived without changing original recovery');
 const configRevision=groups.revision;await run(a,['custom']);groups=await view(a.agent.id);assert.equal(groups.revision,configRevision);assert.equal(groups.groups[0].count,2);report('same-error attempts deduplicate by event, aggregate, and never change settings revision');
 const customCount=async test=>(await view(test.agent.id)).groups.find(g=>g.error.fingerprint===custom.error.fingerprint)?.count??0;
 const beforeAllow=await inboxSnapshot();
 await setRule(custom,'model','allow',a.agent.id);assert.equal(calls.get(a.marker),1,'rule save must not restart previous failed turn');events=await run(a,['custom','ok']);assert.equal(calls.get(a.marker),2);assert.equal(kind(events),'completed');assert.equal(retries(events).length,1);assert.equal(retries(events)[0].data.failure.code,'PI_AI_ERROR');report('model-specific explicit allow retries the real Responses request and preserves original code');
 let b=await agent(['custom','ok']);events=await run(b,['custom','ok']);assert.equal(calls.get(b.marker),2);
 assert.deepEqual(await inboxSnapshot(),beforeAllow,'model allow must leave existing samples unchanged across sessions');
 let other=await agent(['custom','ok'],'other-fixture');await run(other,['custom','ok']);assert.equal(calls.get(other.marker),1);let secondModel=await agent(['custom','ok'],'rule-fixture','m2');await run(secondModel,['custom','ok']);assert.equal(calls.get(secondModel.marker),1);report('model rule matches exact provider+model, not another provider or model');
 assert.equal(await customCount(other),1);
 assert.equal(await customCount(secondModel),1);
 const beforeOverrides=await inboxSnapshot();
 await setRule(custom,'session','keep',a.agent.id);events=await run(a,['custom','ok']);assert.equal(calls.get(a.marker),1);assert.equal(kind(events),'error');const sRule=(await view()).rules.find(r=>r.scope==='session');await configure({op:'remove-error-rule',ruleId:sRule.id});events=await run(a,['custom','ok']);assert.equal(calls.get(a.marker),2);report('session keep masks wider allow; removing it restores inherited model rule');
 await removeRules();const globalRequest=await request({op:'error-rule',revision:(await view()).revision,errorId:custom.id,scope:'global',action:'allow',sessionId:a.agent.id});assert.equal(globalRequest.status,400);report('global allow cannot bypass explicit risk confirmation through the API');await setRule(custom,'global','allow',a.agent.id,true);events=await run(other,['custom','ok']);assert.equal(calls.get(other.marker),2);await setRule(custom,'model','deny',a.agent.id);events=await run(b,['custom','ok']);assert.equal(calls.get(b.marker),1);await setRule(custom,'session','allow',a.agent.id);events=await run(a,['custom','ok']);assert.equal(calls.get(a.marker),2);report('global allow, model deny and session allow resolve in declared specificity order');
 assert.deepEqual(await inboxSnapshot(),beforeOverrides,'global and more specific overrides must not write matching failures');
 await removeRules();events=await run(a,['temporary','ok']);assert.equal(calls.get(a.marker),2);const transient=(await view(a.agent.id)).groups.find(g=>g.error.message==='Upstream service temporarily unavailable');assert.ok(transient);await setRule(transient,'model','deny',a.agent.id);events=await run(a,['temporary','ok']);assert.equal(calls.get(a.marker),1);assert.equal(kind(events),'error');await setRule(transient,'model','keep',a.agent.id);events=await run(a,['temporary','ok']);assert.equal(calls.get(a.marker),2);report('deny excludes a normally retryable SERVER signature; keep restores the original transient recovery');
 await removeRules();await setRule(custom,'model','allow',a.agent.id);events=await run(a,['different','ok']);assert.equal(calls.get(a.marker),1);assert.equal(kind(events),'error');report('allowing one PI_AI_ERROR signature never opens the entire error code');
 events=await run(a,['temporary','custom','custom']);assert.equal(calls.get(a.marker),3);assert.deepEqual(retries(events).map(e=>e.data.retry),[1,2]);assert.equal(new Set(retries(events).map(e=>e.data.retryId)).size,1);assert.equal(kind(events),'error');report('mixed native SERVER and custom PI_AI_ERROR share one finite official budget');
 await configure({op:'session',sessionId:a.agent.id,maxRetries:0});events=await run(a,['custom','ok']);assert.equal(calls.get(a.marker),1);await configure({op:'session',sessionId:a.agent.id,maxRetries:null});report('explicit allow still respects session retry count zero');
 let cancel=await agent(['custom']);const off=ctx.on('session/event',(session,event)=>{if(session.id===cancel.agent.id&&event.type==='llm/retry')cancel.agent.cancel({kind:'user'},{keepInbox:true});});events=await run(cancel,['custom']);off();assert.equal(calls.get(cancel.marker),1);assert.equal(kind(events),'aborted');report('custom error recovery remains cancellable before the next request');
 await removeRules();let auth=await agent(['transport','auth-http']);events=await run(auth,['transport','auth-http']);assert.equal(calls.get(auth.marker),2);const authView=await view(auth.agent.id);const authGroup=authView.groups.find(x=>x.error.code==='AUTH'),transport=authView.groups.find(x=>x.error.code==='TRANSPORT');assert.ok(authGroup&&transport);assert.equal(authGroup.count,1);assert.equal(transport.count,1);assert.equal(authGroup.latest.outcome,'terminal');assert.equal(transport.latest.outcome,'retrying');assert.ok(authGroup.requiresConfirmation);assert.ok(!JSON.stringify(authView).includes(secret));assert.ok(!(await readFile(inboxFile,'utf8')).includes(secret));report('TLS-like transport and subsequent actual HTTP 401 stay distinct; credentials absent from inbox and disk');
 const rejected=await request({op:'error-rule',revision:authView.revision,errorId:authGroup.id,scope:'model',action:'allow',sessionId:auth.agent.id});assert.equal(rejected.status,400);await setRule(authGroup,'model','allow',auth.agent.id,true);events=await run(auth,['auth-http','ok']);assert.equal(calls.get(auth.marker),2);assert.equal(kind(events),'completed');events=await run(auth,['auth','ok']);assert.equal(calls.get(auth.marker),1);report('AUTH override requires backend risk confirmation and matches only the selected 401 signature');
 const stale=(await view()).revision;await configure({op:'default',maxRetries:2});const conflict=await request({op:'error-rule',revision:stale,errorId:custom.id,scope:'model',action:'allow',sessionId:a.agent.id});assert.equal(conflict.status,409);report('stale rule writes conflict instead of overwriting another window');
 await removeRules();await setRule(custom,'model','allow',a.agent.id);let edit;const stop=ctx.on('session/event',(session,event)=>{if(session.id===a.agent.id&&event.type==='llm/retry'&&!edit)edit=setRule(custom,'model','deny',a.agent.id);});events=await run(a,['custom']);stop();await edit;assert.equal(calls.get(a.marker),3);assert.deepEqual(retries(events).map(e=>e.data.retry),[1,2]);events=await run(a,['custom','ok']);assert.equal(calls.get(a.marker),1);report('rule edits during backoff do not reset or replace captured step policy; next step sees them');
 await removeRules();await setRule(custom,'model','allow',a.agent.id);let tool=await agent(['tool','custom','ok']);events=await run(tool,['tool','custom','ok']);assert.equal(kind(events),'completed');assert.equal(calls.get(tool.marker),3);assert.equal(sideEffects.get(tool.marker),1);report('custom-rule recovery never repeats an already executed tool');
 {
  const sequence=['custom','tool','ok'];
  const delayed=await agent(sequence),sessionId=delayed.agent.id;
  const gate={entered:Promise.withResolvers(),release:Promise.withResolvers()};
  toolGates.set(delayed.marker,gate);
  const deadline=Promise.withResolvers();
  const timer=setTimeout(()=>deadline.reject(new Error('Timed out checking cancellation during the retried tool call')),10000);
  const bounded=(...operations)=>Promise.race([...operations,deadline.promise]);
  const finished=run(delayed,sequence);
  let cancellation;
  try {
   const signal=await bounded(gate.entered.promise,finished.then(()=>{throw new Error('Turn ended before the retried tool started');}));
   const log=records.get(sessionId);
   const retryId=retries(log)[0]?.data.retryId;
   assert.ok(retryId,'use the retry id issued before the tool call');
   assert.deepEqual(log.filter(e=>['llm/retry','llm/retry-started','assistant/message','tool/call','tool/result'].includes(e.type)).map(e=>e.type),
    ['llm/retry','llm/retry-started','assistant/message','tool/call']);
   const query='?compact=1&session='+encodeURIComponent(sessionId);
   const current=await bounded(request(undefined,query));
   assert.equal(current.status,200);
   cancellation=request({op:'cancel',sessionId,retryId},query);
   const stale=await bounded(cancellation);
   gate.release.resolve();
   const completed=await bounded(finished);
   const results=completed.filter(e=>e.type==='tool/result');
   assert.deepEqual({active:current.value.session.active,status:stale.status,aborted:signal.aborted,turn:kind(completed)},
    {active:null,status:409,aborted:false,turn:'completed'},'a finished retry must not allow cancellation of its tool');
   assert.equal(calls.get(delayed.marker),3);
   assert.equal(retries(completed).length,1);
   assert.equal(sideEffects.get(delayed.marker),1);
   assert.equal(results.length,1);
   assert.ok(!results[0].data.message.isError);
   assert.deepEqual(results[0].data.message.content,[{type:'text',text:'done'}]);
   report('successful retry expires before tool execution; stale cancel returns 409 and the tool completes once');
  } finally {
   gate.release.resolve();
   toolGates.delete(delayed.marker);
   try {await bounded(Promise.all([finished,cancellation]));}
   finally {clearTimeout(timer);}
  }
 }
 const beforePersist=await view();const beforeEntries=beforePersist.groups.reduce((n,g)=>n+g.count,0);
 await unmountRetry();
 retryHandle=await mount(plugin,{stateFile});
 const resumed=await view();assert.equal(resumed.rules.length,beforePersist.rules.length);assert.equal(resumed.groups.reduce((n,g)=>n+g.count,0),beforeEntries);
 events=await run(a,['custom','ok']);assert.equal(calls.get(a.marker),2);assert.equal(retries(events).length,1);assert.equal(kind(events),'completed');
 report('inbox and rule configuration survive plugin reactivation with one retry handler');
 // Exercise the actual passive-history API with a live observed log, no Agent activation or prompt.
 const queryModule=await load('dsh-session-query');await mount(queryModule.default,{});
 // All failures in b match the model rule; a also has failures whose rules were removed.
 const beforeSync=await inboxSnapshot();
 const matchedSync=await syncWithoutWrites(b,beforeSync);
 assert.equal(matchedSync.groups.length,0);
 report('manual history import skips matching failures without rewriting the inbox');
 const sync=await request({op:'sync-errors',sessionId:a.agent.id});assert.equal(sync.status,200,JSON.stringify(sync.value));assert.equal(calls.get(a.marker),2);const afterSync=(await view(a.agent.id)).groups.reduce((n,g)=>n+g.count,0);const again=await request({op:'sync-errors',sessionId:a.agent.id});assert.equal(again.status,200);assert.equal((await view(a.agent.id)).groups.reduce((n,g)=>n+g.count,0),afterSync);report('passive history import is idempotent and never reruns previous requests');
 assert.equal(await customCount(a),2,'mixed history must retain only the two original custom samples');
 await removeRules();
 await setRule(custom,'session','keep',a.agent.id);
 const beforeKeep=await inboxSnapshot();
 events=await run(a,['custom','ok']);assert.equal(calls.get(a.marker),1);assert.equal(kind(events),'error');
 assert.deepEqual(await inboxSnapshot(),beforeKeep,'an explicit keep alone suppresses recording');
 await syncWithoutWrites(a,beforeKeep);
 await run(b,['custom','ok']);assert.equal(calls.get(b.marker),1);assert.equal(await customCount(b),1);
 // The same two historical failures are now out of scope. Import both without duplicating the live sample.
 const otherSync=await request({op:'sync-errors',sessionId:b.agent.id});
 assert.equal(otherSync.status,200,JSON.stringify(otherSync.value));
 assert.equal(await customCount(b),3);
 assert.equal(calls.get(b.marker),1);
 await removeRules();
 assert.equal(await customCount(a),2,'removing the rule itself must not change existing samples');
 await run(a,['custom','ok']);assert.equal(calls.get(a.marker),1);assert.equal(await customCount(a),3);
 report('session keep spares other sessions and removing the last rule resumes collection');
 const displayTest=await agent(['gateway-a']);events=await run(displayTest,['gateway-a','ok']);assert.equal(calls.get(displayTest.marker),2);
 events=await run(displayTest,['gateway-b','ok']);assert.equal(calls.get(displayTest.marker),2);
 const familyView=await view(displayTest.agent.id),family=familyView.families.find(f=>f.error.status===502);
 assert.ok(family);assert.equal(family.count,2);assert.equal(family.variants.length,2);assert.equal(familyView.groups.filter(g=>g.error.status===502).length,2);
 const beforeDeny=await inboxSnapshot();
 const selected=family.variants.find(g=>g.error.message.includes('connection closed before message'));assert.ok(selected);await setRule(selected,'model','deny',displayTest.agent.id);
 events=await run(displayTest,['gateway-a','ok']);assert.equal(calls.get(displayTest.marker),1);
 assert.deepEqual(await inboxSnapshot(),beforeDeny,'denying one 502 signature must preserve its original sample');
 await syncWithoutWrites(displayTest,beforeDeny);
 for(let i=0;i<2;i++){
  events=await run(displayTest,['gateway-b','ok']);assert.equal(calls.get(displayTest.marker),2);
 }
 const check=await view(displayTest.agent.id),currentFamily=check.families.find(f=>f.error.status===502);assert.equal(currentFamily.count,4);assert.equal(currentFamily.variants.find(g=>g.id===selected.id).current.action,'deny');
 assert.equal(currentFamily.variants.find(g=>g.id===selected.id).count,1);
 assert.equal(currentFamily.variants.find(g=>g.error.message.includes('peer closed connection')).count,3);
 assert.equal(currentFamily.variants.find(g=>g.id!==selected.id).current.action,'keep');report('deduplicated 502 display keeps per-signature decisions and exact API compatibility');
 const pending502=check.views.pending.find(f=>f.error.status===502);assert.ok(pending502);assert.equal(pending502.variants.length,1);assert.ok(check.views.configured.find(f=>f.error.status===502).variants.some(g=>g.id===selected.id));
 const configBeforeIgnore=(await request()).value,archiveCount=check.groups.reduce((n,g)=>n+g.count,0);
 const ignoredResult=await request({op:'ignore-error',revision:check.visibilityRevision,errorId:pending502.variants[0].id,sessionId:displayTest.agent.id});assert.equal(ignoredResult.status,200);
 let visibility=await view(displayTest.agent.id);assert.ok(!visibility.views.pending.some(f=>f.error.status===502));assert.equal(visibility.views.ignored.filter(f=>f.error.status===502).length,1);assert.equal(visibility.groups.reduce((n,g)=>n+g.count,0),archiveCount);assert.deepEqual((await request()).value,configBeforeIgnore);
 events=await run(displayTest,['gateway-b','ok']);assert.equal(calls.get(displayTest.marker),2);events=await run(displayTest,['gateway-c','ok']);assert.equal(calls.get(displayTest.marker),2);
 visibility=await view(displayTest.agent.id);assert.ok(!visibility.views.pending.some(f=>f.error.status===502));assert.equal(visibility.views.ignored.find(f=>f.error.status===502).variants.length,3);assert.deepEqual((await request()).value,configBeforeIgnore);
 const staleDisplay=await request({op:'restore-error',revision:check.visibilityRevision,familyKey:pending502.familyKey,sessionId:displayTest.agent.id});assert.equal(staleDisplay.status,409);
 const restore=await request({op:'restore-error',revision:visibility.visibilityRevision,familyKey:pending502.familyKey,sessionId:displayTest.agent.id});assert.equal(restore.status,200);visibility=await view(displayTest.agent.id);assert.equal(visibility.views.pending.find(f=>f.error.status===502).variants.length,2);assert.ok(!visibility.views.ignored.some(f=>f.error.status===502));
 report('ignore and restore affect only display, survive new variants, preserve explicit rules and reject stale visibility writes');
 const latestPending=visibility.views.pending.find(f=>f.error.status===502).variants[0];assert.equal((await request({op:'ignore-error',revision:visibility.visibilityRevision,errorId:latestPending.id,sessionId:displayTest.agent.id})).status,200);
 await unmountRetry();
 const archived=JSON.parse(await readFile(inboxFile,'utf8'));archived.entries=[];await writeFile(inboxFile,JSON.stringify(archived));
 retryHandle=await mount(plugin,{stateFile});
 const summaryView=await view(displayTest.agent.id),summary=summaryView.views.ignored.find(f=>f.error.status===502);assert.ok(summary.summaryOnly);assert.equal(summary.count,0);assert.equal(summary.variants[0].occurrences.length,0);
 await setRule(summary.variants[0],'model','keep',displayTest.agent.id);assert.equal((await view(displayTest.agent.id)).views.ignored.find(f=>f.error.status===502).variants[0].current.action,'keep');assert.ok((await view(displayTest.agent.id)).views.configured.some(f=>f.variants.some(g=>g.id===summary.variants[0].id)));
 const finalRestore=await request({op:'restore-error',revision:(await view()).visibilityRevision,familyKey:summary.familyKey});assert.equal(finalRestore.status,200);assert.equal((await view()).views.ignored.length,0);assert.equal(calls.get(displayTest.marker),2);
 report('ignored summaries remain findable and configurable after record expiry and plugin restart, without rerunning a turn');

 const invalid=await agent(['invalid-tool','ok']);const effectsBefore=sideEffects.size;
 events=await run(invalid,['invalid-tool','ok']);
 const failure=events.map(attemptFailure).find(error=>error?.code==='INVALID_TOOL_ARGUMENTS');
 assert.ok(failure,'the official adapter must report invalid tool arguments');
 assert.ok(failure.message.includes(invalidArgument),'the original failure must contain the echoed fixture');
 assert.equal(kind(events),'completed');assert.equal(calls.get(invalid.marker),2);assert.equal(retries(events).length,1);
 assert.equal(sideEffects.size,effectsBefore);
 const invalidView=await view(invalid.agent.id);
 const invalidGroup=invalidView.groups.find(group=>group.error.code==='INVALID_TOOL_ARGUMENTS');
 assert.ok(invalidGroup);assert.ok(!JSON.stringify(invalidView).includes(invalidArgument));
 assert.ok(!(await readFile(inboxFile,'utf8')).includes(invalidArgument));
 await setRule(invalidGroup,'model','deny',invalid.agent.id);
 assert.ok(!(await readFile(stateFile,'utf8')).includes(invalidArgument));
 events=await run(invalid,['invalid-tool','ok']);
 assert.equal(kind(events),'error');assert.equal(calls.get(invalid.marker),1);assert.equal(sideEffects.size,effectsBefore);
 report('invalid tool arguments stay out of the inbox and saved rules without changing provider recovery');

 const billing=await agent(['payment','ok']);
 events=await run(billing,['payment','ok']);
 assert.equal(kind(events),'error');
 assert.equal(calls.get(billing.marker),1);
 assert.equal(retries(events).length,0);
 const deniedPayment=await view(billing.agent.id);
 const payment=deniedPayment.groups.find(g=>g.error.status===402);
 assert.ok(payment,'the adapter must retain the explicit payment status');
 assert.equal(payment.requiresConfirmation,true);
 assert.equal(payment.current.baseRetryable,false);
 const charge={op:'error-rule',revision:deniedPayment.revision,errorId:payment.id,scope:'session',sessionId:billing.agent.id,action:'allow'};
 assert.equal((await request(charge)).status,400);
 assert.equal((await request({...charge,confirmRisk:true})).status,200);
 events=await run(billing,['payment','ok']);
 assert.equal(kind(events),'completed');
 assert.equal(calls.get(billing.marker),2);
 assert.equal(retries(events).length,1);
 report('HTTP 402 payment responses cannot inherit rate-limit recovery; a confirmed exception is exact and finite');

 // Normal tool errors can continue too. With an empty queue the Host emits
 // no claim and a failing pre-step has no header to replace the old one.
 const continuations=[];
 for(const failed of [false,true]){
  const task=await agent(['tool','ok']);
  if(failed)toolFailures.add(task.marker);
  const entered=[];
  const change=ctx.on('agent/pre-step',async({agent,step,modelSelection,messages},next)=>{
   if(agent===task.agent){
    entered.push([step,modelSelection.model,messages.length]);
    if(step===1)agent.model.select({provider:task.provider,model:'m2'});
    else throw new llm.LlmError('continuation setup failed','INVALID_CONFIG');
   }
   return next();
  });
  try { events=await run(task,['tool','ok']); }
  finally { change();toolFailures.delete(task.marker); }
  assert.equal(kind(events),'error');
  assert.deepEqual(entered,[[1,'m',1],[2,'m2',0]]);
  assert.equal(events.filter(e=>e.type==='step/start').length,1);
  assert.equal(!!events.find(e=>e.type==='tool/result').data.message.isError,failed);
  assert.equal(task.agent.session.requestHeader().config.model,'m');
  assert.equal(calls.get(task.marker),1);
  assert.equal(sideEffects.get(task.marker),1);
  const live=await view(task.agent.id);
  const setup=live.groups.find(g=>g.error.code==='INVALID_CONFIG');
  assert.deepEqual([setup.provider,setup.model,setup.canAllow,setup.latest.step],[task.provider,'m2',false,1]);
  await syncWithoutWrites(task,await inboxSnapshot());
  continuations.push(task);
 }
 await unmountRetry();
 retryHandle=await mount(plugin,{stateFile});
 const cold=await inboxSnapshot();
 for (const task of continuations) {
  await syncWithoutWrites(task,cold);
  assert.equal(sideEffects.get(task.marker),1);
 }
 report('replay after plugin restart keeps the actual continuation model after successful and failed tools');

 // A corrupt history must not disable recovery or be silently replaced on startup.
 const knownGood=await readFile(inboxFile,'utf8');
 const savedSettings=(await request()).value;
 await unmountRetry();
 await writeFile(inboxFile,'{broken');
 retryHandle=await mount(plugin,{stateFile});
 assert.deepEqual((await request()).value,savedSettings);
 const badHistory=await request(undefined,'?errors=1&compact=1');
 assert.equal(badHistory.status,500);
 assert.match(badHistory.value.error,/错误收件箱.*读取失败/);
 const stillRetries=await agent(['transport','ok']);
 const before=emitted.length;
 stillRetries.agent.followup(llm.createUserMessage({content:[{type:'text',text:stillRetries.marker}],source:{kind:'user'}}));
 await stillRetries.agent.whenIdle();
 const log=emitted.slice(before).filter(e=>e.sessionId===stillRetries.agent.id).map(e=>e.event);
 assert.equal(kind(log),'completed');
 assert.equal(retries(log).length,1);
 assert.equal(calls.get(stillRetries.marker),2);
 assert.equal((await request(undefined,'?errors=1')).status,500);
 assert.equal(await readFile(inboxFile,'utf8'),'{broken');
 await writeFile(inboxFile,knownGood);
 const recovered=await request(undefined,'?errors=1');
 assert.equal(recovered.status,200);
 assert.equal(recovered.value.inboxRevision,JSON.parse(knownGood).revision);
 assert.match(recovered.value.collectionError,/写入失败/);
 await unmountRetry();
 retryHandle=await mount(plugin,{stateFile});
 assert.equal((await view()).inboxRevision,recovered.value.inboxRevision);
 report('corrupt history at startup cannot block the executor, zero out the inbox or hide a lost write after repair');
 assert.equal(process.exitCode,undefined);console.log('ALL REAL ERROR RULE CHECKS PASSED '+passes.length);
}catch(error){console.error(error);process.exitCode=1;}finally{for(const h of handles)await h.dispose();for(const f of fibers.reverse())await f.dispose();for(const socket of sockets)socket.destroy();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});process.argv[1]=previousArg;if(oldKey===undefined)delete process.env.DSH_ERROR_RULE_FIXTURE_KEY;else process.env.DSH_ERROR_RULE_FIXTURE_KEY=oldKey;}
