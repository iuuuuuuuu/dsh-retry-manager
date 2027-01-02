import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInbox, errorSignature, groupId} from '../src/errors.js';
import {createCollector} from '../src/observations.js';
import {ruleTarget} from '../src/rules.js';
import {createStore} from '../src/state.js';

const now = Date.now();
const a = {provider:'one', model:'a'}, b = {provider:'one', model:'b'}, c = {provider:'two', model:'b'};
const failure = {code:'SERVER', status:502, message:'502 route failure'};
const other = {code:'UNKNOWN', message:'preparation failed'};
const select = route => ['model/selection', route];
const header = (config, reason='initial') => ['request/header', {header:{config}, reason}];
const turn = turn => ['turn/start', {turn}];
const step = (turn, step=1) => ['step/start', {turn, step}];
const close = (turn, step=1) => ['step/end', {turn, step}];
const end = (turn, error=failure) => ['turn/end', {turn, reason:{kind:'error', error}}];
const attempt = (turn, step=1) => ['assistant/attempt', {turn, step, stream:[
  {type:'chunk', time:now, chunk:{type:'finish', reason:{kind:'error', failure}}}
]}];
const retry = {turn:1, step:1, retryId:'retry-1', retry:1};
const followUps = [
  ['llm/retry', {...retry, provider:a.provider, mode:'normal', policyKey:'test', maxRetries:1, delayMs:100, failure}],
  ['llm/retry-started', retry]
];

function log(frames, first) {
  const events = frames.map(([type,data],seq) => ({type,data,seq,time:now+seq}));
  // Put the requested frame exactly at the inclusive 2,000-event cut.
  if (first !== undefined) {
    for (let seq=events.length; seq<first+2000; seq++) {
      events.push({type:'agent/inbox/spliced', data:{target:'next-turn', start:0, inserted:[]}, seq, time:now+seq});
    }
    assert.equal(events.length-2000, first);
  }
  return events;
}

async function fixture(t, oldRule, initial) {
  const dir = await mkdtemp(join(process.env.DSH_TEST_ROOT || tmpdir(), 'retry-route-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const file = join(dir,'errors.json'), inbox = await createInbox(file);
  const store = await createStore(join(dir,'state.json'));
  if (oldRule) await store.update(0, state => state.errorRules.push({
    id:randomUUID(), scope:'model', target:ruleTarget('model','s',oldRule.provider,oldRule.model),
    action:'keep', error:errorSignature(failure), confirmedRisk:false, createdAt:now, updatedAt:now
  })); // A saved rule predating requestBoundary.
  let observation, currentHeader;
  const session = {id:'s', requestHeader:() => currentHeader};
  const agent = {session, model:{current:() => initial}};
  const collector = createCollector({agents:{get:id => id===session.id ? agent : undefined}, get:name => name==='sessionQuery' && {
    observeSession(id, options) {
      assert.equal(id,'s');
      assert.deepEqual(options,{projectionMode:'none'});
      return observation;
    }
  }}, inbox, store);
  async function run(mode, events, inheritedEventCount=0) {
    if (mode==='live') {
      for (const event of events) {
        if (event.type==='request/header') currentHeader = event.data.header;
        collector.observe(session,event);
      }
      await collector.drain();
    } else {
      let releases = 0;
      observation = {source:mode==='sync' ? 'live' : 'prepared',events,inheritedEventCount,[Symbol.dispose]() { releases++; }};
      await collector.sync('s');
      assert.equal(releases,1);
    }
    assert.equal(collector.status(),null);
    const saved = inbox.snapshot();
    if (!saved.revision) return saved;
    const persisted = await readFile(file,'utf8');
    assert.equal(persisted, JSON.stringify(saved,null,2)+'\n');
    return JSON.parse(persisted);
  }
  const prepare = (turn,step,modelSelection) => collector.prepare({agent,turn,step,modelSelection});
  return {run,file,store,agent,prepare};
}

function rows({entries}) {
  return entries.map(({id,seq,turn,step,provider,model,boundary,outcome,groupId:group,error}) => {
    assert.equal(id, 's:'+seq);
    assert.equal(group, groupId(provider,model,error.fingerprint));
    return [seq,turn,step,provider,model,boundary,outcome];
  }).reverse();
}

for (const mode of ['live','history']) {
  test(mode+': a previous model rule cannot hide a selected route before a new header', async t => {
    const {run} = await fixture(t,a);
    const events = log([
      turn(1),step(1),header(a),attempt(1),close(1),end(1),
      select(b),turn(2),step(2),close(2),end(2),
      turn(3),end(3), // prompt assembly can fail before step/start
      turn(4),step(4),select(c),close(4),end(4),
      turn(5),step(5),close(5),end(5)
    ]);
    assert.deepEqual(rows(await run(mode,events)), [
      [10,2,1,'one','b',false,'terminal'], [12,3,0,'one','b',false,'terminal'],
      [17,4,1,'one','b',false,'terminal'], [21,5,1,'two','b',false,'terminal']
    ]);
  });

  test(mode+': attempts prefer the actual header, otherwise use the prepared step choice', async t => {
    const {run} = await fixture(t);
    const events = log([
      select(b),turn(1),step(1),select(c),attempt(1),close(1),end(1),
      turn(2),select(b),step(2),header(c),attempt(2),close(2),end(2),
      turn(3),step(3),close(3),end(3)
    ]);
    assert.deepEqual(rows(await run(mode,events)), [
      [4,1,1,'one','b',true,'terminal'], [11,2,1,'two','b',true,'terminal'],
      [17,3,1,'one','b',false,'terminal']
    ]);
  });

  test(mode+': a selection within a step applies to the next step in the same turn', async t => {
    const {run} = await fixture(t);
    const events = log([turn(1),step(1),header(a),select(b),close(1),step(1,2),close(1,2),end(1)]);
    assert.deepEqual(rows(await run(mode,events)), [[7,1,2,'one','b',false,'terminal']]);
  });

  test(mode+': an initial preparation failure uses only a choice known at the boundary', async t => {
    const {run} = await fixture(t);
    const events = log([turn(1),end(1),select(b),turn(2),select(c),end(2),turn(3),step(3),close(3),end(3)]);
    assert.deepEqual(rows(await run(mode,events)), [
      [1,1,0,'','',false,'terminal'], [5,2,0,'one','b',false,'terminal'], [9,3,1,'two','b',false,'terminal']
    ]);
  });
}

test('history seeds a frozen route and its later selection without importing the prefix', async t => {
  const {run} = await fixture(t,a);
  const frames = [header(a),select(b),turn(1),step(1),select(c),close(1),end(1),turn(2),end(2)];
  const expected = [[6,1,1,'one','b',false,'terminal'], [8,2,0,'two','b',false,'terminal']];
  assert.deepEqual(rows(await run('history',log(frames,5))), expected);
  assert.deepEqual(rows(await run('history',log(frames),5)), expected);
});

test('a step already preparing may write its old header after a new selection', async t => {
  const {run} = await fixture(t,a);
  const frames = [select(a),turn(1),select(b),step(1),header(a),attempt(1),close(1),end(1),turn(2),end(2)];
  assert.deepEqual(rows(await run('history',log(frames,6))), [[9,2,0,'one','b',false,'terminal']]);
});

test('history only imports an attempt whose own event falls inside the window', async t => {
  const frames = [turn(1),step(1),header(a),attempt(1),close(1),end(1)];
  for (const first of [2,3,4,5]) {
    const {run} = await fixture(t);
    const saved = await run('history',log(frames,first));
    assert.deepEqual(rows(saved),first<=3 ? [[3,1,1,'one','a',true,'terminal']] : [],'cut at '+first);
  }
});

test('out-of-window and inherited follow-ups cannot update an existing ID or write a replacement', async t => {
  const {run,file} = await fixture(t);
  const prefix = [turn(1),step(1),header(a),attempt(1)];
  const frames = [...prefix,...followUps,close(1),end(1)];
  const original = await run('live',log(prefix));
  assert.equal(original.entries[0].outcome,'observed');
  const before = await stat(file,{bigint:true});
  assert.deepEqual(await run('history',log(frames,4)), original);
  assert.deepEqual(await run('history',log(frames),4), original);
  const after = await stat(file,{bigint:true});
  assert.equal(after.ino,before.ino);
  assert.equal(after.mtimeNs,before.mtimeNs);
});

test('a cut marker does not swallow a distinct error, another step or a new in-window attempt', async t => {
  const {run} = await fixture(t);
  const events = log([
    turn(1),step(1),header(a),attempt(1),...followUps,select(b),close(1),end(1,other),
    turn(2),step(2),close(2),end(2),turn(3),step(3),header(b,'change'),attempt(3),close(3),end(3)
  ],4);
  const saved = await run('history',events);
  assert.deepEqual(rows(saved), [
    [8,1,1,'one','a',false,'terminal'], [12,2,1,'one','b',false,'terminal'],
    [16,3,1,'one','b',true,'terminal']
  ]);
  assert.deepEqual(saved.entries.at(-1).error,errorSignature(other));
  assert.deepEqual(await run('history',events),saved);
});

test('only the latest settled request can own a terminal error across the cut', async t => {
  const prefix = [turn(1),step(1),header(a),attempt(1),...followUps];
  const {run} = await fixture(t);
  const retryFailure = await run('history',log([...prefix,attempt(1),close(1),end(1)],4));
  assert.deepEqual(rows(retryFailure), [[6,1,1,'one','a',true,'terminal']]);
  const success = ['assistant/message',{turn:1,step:1,stream:[],message:{role:'assistant',source:a,content:[]}}];
  for (const first of [4,7]) {
    const distinct = await fixture(t);
    const terminal = await distinct.run('history',log([...prefix,success,close(1),end(1)],first));
    assert.deepEqual(rows(terminal), [[8,1,1,'one','a',false,'terminal']]);
    const fresh = await fixture(t,a);
    const events = log([...prefix,success,close(1),step(1,2),header(b,'change'),close(1,2),end(1)],first);
    assert.deepEqual(rows(await fresh.run('history',events)), [[11,1,2,'one','b',false,'terminal']]);
  }
});

const claim = target => ['agent/inbox/spliced',{target,start:0,removedCount:1,inserted:[]}];
const toolStep = [
  turn(1),step(1),header(a),select(b),
  ['assistant/message',{turn:1,step:1,stream:[],message:{id:'assistant',role:'assistant',source:a,content:[
    {type:'tool-call',id:'call',name:'example',arguments:'{}'}
  ]}}],
  ['tool/call',{turn:1,step:1,callId:'call',name:'example',arguments:'{}'}],
  ['tool/result',{turn:1,step:1,message:{id:'result',role:'tool',toolCallId:'call',source:{kind:'tool',callId:'call'},
    content:[{type:'text',text:'done'}],isError:false}}],close(1)
];

test('a switch while assembling a step does not replace the captured choice before its first header', async t => {
  const frames = [select(a),turn(1),claim('next-turn'),select(b),step(1),close(1),end(1),turn(2),end(2)];
  const expected = [[6,1,1,'one','a',false,'terminal']];
  for (const first of [undefined,3,4,5,6]) {
    const cold = await fixture(t,b);
    assert.deepEqual(rows(await cold.run('history',log(frames,first))),expected,'cut at '+first);
  }
  const {run,prepare} = await fixture(t,b);
  const events = log(frames);
  await run('live',events.slice(0,3));
  prepare(1,1,a);
  assert.deepEqual(rows(await run('live',events.slice(3))),expected);
  assert.deepEqual(rows(await run('sync',events)),expected);
});

test('only a real claim moves an unstarted continuation beyond the previous step', async t => {
  const frames = [...toolStep,claim('next-step'),end(1)];
  const expected = [[9,1,1,'one','b',false,'terminal']];
  const {run} = await fixture(t,a);
  assert.deepEqual(rows(await run('live',log(frames))),expected);
  for (const first of [undefined,3,7,8,9]) {
    const cold = await fixture(t,a);
    assert.deepEqual(rows(await cold.run('history',log(frames,first))),expected,'cut at '+first);
  }
  const canceled = claim('next-step');
  canceled[1].outcome = 'canceled';
  const noClaim = await fixture(t);
  assert.deepEqual(rows(await noClaim.run('history',log([...toolStep,canceled,end(1)]))),
    [[9,1,1,'one','a',false,'terminal']]);
});

test('the public pre-step choice pins a tool continuation even without a queue claim', async t => {
  const {run,prepare,agent} = await fixture(t);
  const events = log([...toolStep,select(c),end(1)]);
  await run('live',events.slice(0,-1));
  // The previous request used A, B was captured, and C is already pending.
  const selected = {...b};
  prepare(1,2,selected);
  selected.model = 'not-the-original';
  const saved = await run('live',events.slice(-1));
  assert.deepEqual(rows(saved),[[9,1,1,'one','b',false,'terminal']]);
  assert.deepEqual(await run('sync',events),saved);
  assert.deepEqual(await run('history',events),saved);
  agent.session = {...agent.session};
  assert.deepEqual(await run('sync',events),saved);
});

test('cold history does not guess between a finished tool step and a possible unlogged preparation', async t => {
  const frames = [...toolStep,end(1)];
  const events = log(frames);
  const {run,prepare} = await fixture(t,b);
  await run('live',events.slice(0,-1));
  prepare(1,2,b);
  assert.equal((await run('live',events.slice(-1))).revision,0);
  assert.equal((await run('sync',events)).revision,0);
  const unknown = [[8,1,1,'','',false,'terminal']];
  assert.deepEqual(rows(await run('history',events)),unknown);
  for (const first of [4,7,8]) {
    const cold = await fixture(t,a);
    assert.deepEqual(rows(await cold.run('history',log(frames,first))),unknown,'cut at '+first);
  }
});

function failedToolStep(error) {
  const frames = structuredClone(toolStep);
  const result = frames[6][1];
  result.message.isError = true;
  result.message.content = [{type:'text',text:'Error: unavailable'}];
  if (error) result.error = error;
  return frames;
}

test('a nonfatal tool failure cannot move the same preparation error from B back to A', async t => {
  const {run,prepare,agent,file} = await fixture(t);
  const frames = [...failedToolStep(),end(1)];
  const events = log(frames);
  await run('live',events.slice(0,-1));
  prepare(1,2,b);
  const saved = await run('live',events.slice(-1));
  assert.equal(saved.revision,1);
  assert.deepEqual(rows(saved),[[8,1,1,'one','b',false,'terminal']]);
  const before = await stat(file,{bigint:true});
  assert.deepEqual(await run('sync',events),saved);
  assert.deepEqual(await run('history',events),saved);
  agent.session = {...agent.session};
  assert.deepEqual(await run('sync',events),saved);
  for (const first of [4,6,7,8]) {
    assert.deepEqual(await run('history',log(frames,first)),saved,'cut at '+first);
  }
  const after = await stat(file,{bigint:true});
  assert.equal(after.ino,before.ino);
  assert.equal(after.mtimeNs,before.mtimeNs);
});

test('nonfatal tool results with or without an error identity do not prove either route on cold replay', async t => {
  for (const error of [undefined,{name:'ToolNotFoundError',code:'UNKNOWN_TOOL'}]) {
    const frames = [...failedToolStep(error),end(1)];
    const {run,prepare} = await fixture(t,b);
    const events = log(frames);
    await run('live',events.slice(0,-1));
    prepare(1,2,b);
    assert.equal((await run('live',events.slice(-1))).revision,0);
    assert.equal((await run('sync',events)).revision,0);
    const unknown = [[8,1,1,'','',false,'terminal']];
    assert.deepEqual(rows(await run('history',events)),unknown);
    for (const first of [4,6,7,8]) {
      const cold = await fixture(t,a);
      assert.deepEqual(rows(await cold.run('history',log(frames,first))),unknown,'cut at '+first);
    }
  }
});

test('only a paired tool response to the current assistant step can indicate a possible continuation', async t => {
  const missing = failedToolStep({name:'ToolNotStartedError',code:'TOOL_NOT_STARTED'});
  missing.splice(5,1); // A recovery result was synthesized without a tool/call.
  const different = structuredClone(toolStep);
  different[6][1].message.source.callId = different[6][1].message.toolCallId = 'other';
  const wrongRole = structuredClone(toolStep);
  wrongRole[6][1].message.role = 'user';
  const incomplete = structuredClone(toolStep);
  incomplete[4][1].message.content.push({type:'tool-call',id:'second',name:'example',arguments:'{}'});
  for (const frames of [missing,different,wrongRole,incomplete]) {
    const {run} = await fixture(t);
    assert.deepEqual(rows(await run('history',log([...frames,end(1)],frames.length))),
      [[frames.length,1,1,'one','a',false,'terminal']]);
  }
});

test('an interrupted tool or no tool result does not imply a possible continuation', async t => {
  const failed = structuredClone(toolStep);
  failed[6][1].message.isError = true;
  failed[6][1].error = {name:'ToolError',code:'TOOL_OUTCOME_UNKNOWN'};
  for (const frames of [failed,[...toolStep.slice(0,5),close(1)]]) {
    const {run} = await fixture(t);
    assert.deepEqual(rows(await run('history',log([...frames,end(1)]))),
      [[frames.length,1,1,'one','a',false,'terminal']]);
  }
});

test('pre-step failure before the first step keeps step zero and is not a request', async t => {
  const {run,prepare} = await fixture(t);
  const events = log([turn(1),claim('next-turn'),select(b),end(1)]);
  await run('live',events.slice(0,-1));
  prepare(1,1,a);
  const saved = await run('live',events.slice(-1));
  assert.deepEqual(rows(saved),[[3,1,0,'one','a',false,'terminal']]);
  assert.deepEqual(await run('sync',events),saved);
});

test('a skipped options-only failure rechecks its original route on live sync, not the later model', async t => {
  const {run,store,agent} = await fixture(t,a,a);
  const events = log([turn(1),claim('next-turn'),end(1),select(b)],2);
  assert.equal((await run('live',events)).revision,0);
  agent.model.current = () => assert.fail('sync must not read the current model');
  assert.equal((await run('sync',events)).revision,0);
  await store.update(store.revision(),draft => { draft.errorRules = []; });
  const saved = await run('sync',events);
  assert.deepEqual(rows(saved),[[2,1,0,'one','a',false,'terminal']]);
  assert.deepEqual(await run('sync',events),saved);
});

test('neither a cold observation nor a replacement session inherits a live hint', async t => {
  const events = log([turn(1),end(1)]);
  for (const mode of ['history','sync']) {
    const {run,agent} = await fixture(t,a,a);
    assert.equal((await run('live',events)).revision,0);
    if (mode === 'sync') agent.session = {...agent.session};
    assert.deepEqual(rows(await run(mode,events)),[[1,1,0,'','',false,'terminal']]);
  }
});
