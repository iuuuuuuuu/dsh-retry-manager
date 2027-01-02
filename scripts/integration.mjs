import assert from 'node:assert/strict';
import { createTestHost, llm, load } from './test-host.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createStore } from '../src/state.js';
import { modelKey } from '../src/policy.js';
import { installExecutor } from '../src/retry.js';

const official = await load('dsh-llm-retry');
const dir = await mkdtemp(join(process.env.DSH_TEST_ROOT || tmpdir(), 'retry-integration-'));
const { ctx, fibers, mount, start } = createTestHost();
const counts = new Map(); const errors = [];
try {
  await start();
  const state = await createStore(join(dir, 'state.json'));
  const observer = await mount({name:'retry-integration', inject:['llm','agents','tools','sessionProjections'], async apply(child) {
    await installExecutor(child, state, official.apply);
    class FailureAdapter extends llm.LlmAdapter {
      providerInfo(provider) { return {id: provider, name: provider}; }
      providerRetryPolicy() { return {mode:'normal',maxRetries:5,retryableCodes:['SERVER','TIMEOUT','TRANSPORT','EMPTY_RESPONSE','AUTH'],initialDelayMs:5,maxDelayMs:10,jitterRatio:0}; }
      async listModels(provider) { return [{id:'model-a',name:'model-a',provider}]; }
      async *stream(request) {
        const key=request.sessionId; const n=(counts.get(key)||0)+1; counts.set(key,n);
        const model=request.model;
        if (model==='tool-once' && n===1) {
          const block={type:'tool-call',id:'test-call',name:'count_side_effect',arguments:'{}'};
          yield {type:'block-start',index:0,blockType:'tool-call'};
          yield {type:'tool-call-delta',index:0,id:block.id,name:block.name,argumentsDelta:'{}'};
          yield {type:'block-end',index:0,block};
          yield {type:'finish',reason:{kind:'tool-calls'}}; return;
        }
        if (model==='auth' || model==='always-fail' || model==='cancel' || model==='freeze' || (model!=='success' && n < (model==='tool-once'?4:3))) {
          yield {type:'block-start',index:0,blockType:'text'};
          yield {type:'text-delta',index:0,text:'FAILED PARTIAL'};
          yield {type:'finish',reason:{kind:'error',failure:{code:model==='auth'?'AUTH':'SERVER',message:'Injected failure'}}}; return;
        }
        const block={type:'text',text:'OK'};
        yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text:'OK'};yield {type:'block-end',index:0,block};yield {type:'finish',reason:{kind:'stop'}};
      }
    }
    child.llm.registerAdapter(['integration'],new FailureAdapter());
    child.tools.register({name:'count_side_effect',description:'Count a real tool side effect',parameters:{type:'object',properties:{},additionalProperties:false},output:{schema:{type:'string'},render:(_args,value)=>[{type:'text',text:value}]},execute:async()=>{ counts.set('side-effects',(counts.get('side-effects')||0)+1); return 'done'; }});
    child.on('agent/error', e => errors.push(e));
  }});
  async function configure(change) { await state.update(state.snapshot().revision, change); }
  const created=[];
  async function agent(model='model-a') {
    const handle = await ctx.get('agents').create({sessionId:'retry-test-'+randomUUID(),agentOptions:{provider:'integration',model},meta:{cwd:dir}}); created.push(handle); return handle.agent;
  }
  async function run(agent) {
    const events=[]; const off=ctx.on('session/event',(session,event)=>{if(session.id===agent.id)events.push(event)});
    try { agent.followup(llm.createUserMessage({content:[{type:'text',text:'integration test'}],source:{kind:'user'}})); await agent.whenIdle(); return events; }
    finally { off(); }
  }
  const success = await agent('success');
  const firstTurn = await run(success);
  assert.equal(counts.get(success.id), 1);
  assert.equal(firstTurn.filter(event => event.type === 'llm/retry').length, 0);
  assert.equal(firstTurn.at(-1).type, 'turn/end');
  assert.equal(firstTurn.at(-1).data.reason.kind, 'completed');
  console.log('PASS successful initial request is sent once without a retry event');
  let a=await agent(); await configure(s=>s.models[modelKey('integration','model-a')]=2);
  let events=await run(a); assert.equal(counts.get(a.id),3);assert.equal(events.filter(e=>e.type==='llm/retry').length,2);assert.equal(events.at(-1).type,'turn/end');assert.equal(events.at(-1).data.reason.kind,'completed');
  assert.equal(events.filter(e=>e.type==='user/message'&&e.data.content?.some?.(x=>x.text==='integration test')).length,1);
  assert.equal(events.filter(e=>e.type==='assistant/message').some(e=>JSON.stringify(e.data).includes('FAILED PARTIAL')),false);
  console.log('PASS model budget: 2 retries, 3 provider calls, no failed partial in history');
  a=await agent(); await configure(s=>s.sessions[a.id]=0); events=await run(a);assert.equal(counts.get(a.id),1);assert.equal(events.filter(e=>e.type==='llm/retry').length,0); console.log('PASS session zero overrides model rule');
  a=await agent('always-fail'); await configure(s=>s.defaultMaxRetries=3); events=await run(a);assert.equal(counts.get(a.id),4);assert.equal(events.filter(e=>e.type==='llm/retry').length,3);console.log('PASS exhausted budget: exactly initial + 3, no stacked official retries');
  const previousCount=counts.get(a.id);events=await run(a);assert.equal(counts.get(a.id),previousCount+4);assert.equal(events.filter(e=>e.type==='llm/retry').length,3);console.log('PASS a later turn receives a fresh finite retry budget');

  // No plugin view or manual refresh between a second writer and these turns.
  const other = await createStore(join(dir,'state.json'));
  await other.update(other.revision(), s => { s.sessions[a.id]=0; });
  const priorCalls=counts.get(a.id);
  events=await run(a);
  assert.equal(counts.get(a.id),priorCalls+1);
  assert.equal(events.filter(e=>e.type==='llm/retry').length,0);
  await other.update(other.revision(), s => { s.sessions[a.id]=1; });
  events=await run(a);
  assert.equal(counts.get(a.id),priorCalls+3);
  assert.deepEqual(events.filter(e=>e.type==='llm/retry').map(e=>e.data.retry),[1]);
  console.log('PASS the next step picks up a second writer disabling and restoring retries without a settings read');

  a=await agent('auth'); events=await run(a);assert.equal(counts.get(a.id),1);console.log('PASS permanent authentication failure is not retried');
  a=await agent('cancel'); let off=ctx.on('session/event',(session,event)=>{if(session.id===a.id&&event.type==='llm/retry')a.cancel({kind:'user'},{keepInbox:true})});events=await run(a);off();assert.equal(counts.get(a.id),1);assert.equal(events.filter(e=>e.type==='llm/retry-started').length,0);assert.equal(events.at(-1).data.reason.kind,'aborted');console.log('PASS cancel during backoff stops before another call');
  const one=await agent('always-fail'), two=await agent('always-fail');await configure(s=>{s.sessions[one.id]=1;s.sessions[two.id]=3;});await Promise.all([run(one),run(two)]);assert.equal(counts.get(one.id),2);assert.equal(counts.get(two.id),4);console.log('PASS parallel sessions keep independent budgets');
  a=await agent('freeze');await configure(s=>s.sessions[a.id]=2);let changed;
  off=ctx.on('session/event',(session,event)=>{if(session.id===a.id&&event.type==='llm/retry'&&!changed)changed=configure(s=>s.sessions[a.id]=8)});events=await run(a);off();await changed;assert.equal(counts.get(a.id),3);assert.equal(events.filter(e=>e.type==='llm/retry').length,2);console.log('PASS edits during backoff cannot reset an active budget');
  a=await agent('tool-once');events=await run(a);assert.equal(counts.get('side-effects'),1);assert.equal(counts.get(a.id),4);assert.equal(events.at(-1).data.reason.kind,'completed');console.log('PASS executed tool is not replayed after subsequent model failures');
  const before=counts.get(a.id);events=await run(a);assert.equal(counts.get(a.id),before+1);console.log('PASS next request starts independently after prior step');
  await configure(s=>{s.defaultMaxRetries=100;s.retryIntervalMs=null;});
  for(const source of ['global','model','session']){
    a=await agent('always-fail');await configure(s=>{delete s.models[modelKey('integration','always-fail')];if(source==='model')s.models[modelKey('integration','always-fail')]=100;if(source==='session')s.sessions[a.id]=100;});
    events=await run(a);assert.equal(counts.get(a.id),101);assert.equal(events.filter(e=>e.type==='llm/retry').length,100);
    console.log('PASS '+source+' maximum: 100 retries execute exactly 101 calls');
  }
  await configure(s=>{delete s.models[modelKey('integration','always-fail')];s.defaultMaxRetries=2;s.retryIntervalMs=100;});
  a=await agent('always-fail');events=await run(a);
  let scheduled=events.filter(e=>e.type==='llm/retry'),started=events.filter(e=>e.type==='llm/retry-started');
  assert.deepEqual(scheduled.map(e=>e.data.delayMs),[100,100]);
  for(let i=0;i<2;i++)assert.ok(started[i].time-scheduled[i].time>=85,'official timer must actually wait');
  console.log('PASS fixed interval reaches actual official timers without exponential growth or jitter');
  let intervalChange;off=ctx.on('session/event',(session,event)=>{if(session.id===a.id&&event.type==='llm/retry'&&!intervalChange)intervalChange=configure(s=>s.retryIntervalMs=200);});
  events=await run(a);off();await intervalChange;assert.deepEqual(events.filter(e=>e.type==='llm/retry').map(e=>e.data.delayMs),[100,100]);
  events=await run(a);assert.deepEqual(events.filter(e=>e.type==='llm/retry').map(e=>e.data.delayMs),[200,200]);
  console.log('PASS interval edits are frozen during current recovery and live on the next step');
  await configure(s=>s.retryIntervalMs=null);events=await run(a);assert.deepEqual(events.filter(e=>e.type==='llm/retry').map(e=>e.data.delayMs),[5,10]);
  console.log('PASS restoring inherited interval restores provider exponential backoff');
  await configure(s=>s.retryIntervalMs=1000);a=await agent('cancel');off=ctx.on('session/event',(session,event)=>{if(session.id===a.id&&event.type==='llm/retry')a.cancel({kind:'user'},{keepInbox:true});});events=await run(a);off();assert.equal(counts.get(a.id),1);assert.equal(events.filter(e=>e.type==='llm/retry-started').length,0);console.log('PASS custom interval wait remains immediately cancellable');
  await Promise.all(created.map(h=>h.dispose()));
  console.log('ALL real DSH agent integration assertions passed.');
} finally {
  for(const fiber of fibers.reverse()) await fiber.dispose();
  await rm(dir,{recursive:true,force:true});
}
