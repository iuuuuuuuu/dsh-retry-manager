import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {createInbox, errorFamilyKey, errorSignature, groupId, groupErrors, groupErrorFamilies,
  groupFamiliesFromGroups, MAX_ERROR_EVENTS, ERROR_RETENTION_MS} from '../src/errors.js';
import {createCollector} from '../src/observations.js';
import {decideFailure, ruleTarget} from '../src/rules.js';
import {createStore} from '../src/state.js';
import {withStorageLock} from '../src/storage.js';

async function fixture(t) {
  const dir = await mkdtemp(join(process.env.DSH_TEST_ROOT || tmpdir(), 'retry-batch-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  return join(dir, 'errors.json');
}
const now = Date.now();
const interruption = {code:'SERVER', status:502, message:'502 interruption'};
const error = errorSignature(interruption);
const key = errorFamilyKey('p', 'm', error);
const decision = {ruleId:null, action:'keep', source:'original', baseRetryable:true, retryable:true, canOverride:true, maxRetries:3};
function attempt(seq) {
  return {id:'s:'+seq, groupId:groupId('p','m',error.fingerprint), sessionId:'s', provider:'p', model:'m',
    turn:1, step:1, seq, time:now+seq, error, boundary:true, outcome:'observed'};
}

test('batch commits once, preserves outcomes and ignored samples, and is idempotent on replay', async t => {
  const file = await fixture(t);
  const separate = await createInbox(await fixture(t));
  const batch = await createInbox(file);
  for (const inbox of [separate,batch]) {
    await inbox.record(attempt(0));
    await inbox.setIgnored(0, key, attempt(0));
  }
  const entries = Array.from({length:20}, (_,i) => attempt(i+1)).flatMap(entry => [
    entry, {...entry, outcome:'scheduled', decision}, {...entry, outcome:'retrying'},
    {...entry, outcome:'terminal'}, {...entry, boundary:false}
  ]);
  const before = batch.revision();
  for (const entry of entries) await separate.record(entry);
  await batch.recordMany(entries);
  assert.equal(separate.revision()-before, 80);
  assert.equal(batch.revision()-before, 1);
  t.diagnostic('100 history observations, 20 attempts: '+(separate.revision()-before)+' individual disk commits vs '+(batch.revision()-before)+' batch commit');
  const expected = separate.snapshot();
  const saved = batch.snapshot();
  assert.deepEqual(saved.entries, expected.entries);
  assert.deepEqual(saved.ignored[0].sample, expected.ignored[0].sample);
  assert.equal(saved.ignored[0].sample.seq, 20);
  assert.equal(saved.ignored[0].sample.outcome, 'terminal');
  assert.deepEqual(saved.ignored[0].sample.decision, decision);
  assert.equal(saved.visibilityRevision, 1);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')), saved);
  const first = batch.snapshot();
  first.entries[0].error.message = 'changed';
  first.ignored[0].sample.error.message = 'changed';
  assert.deepEqual(batch.snapshot(), saved);
  await batch.recordMany(entries);
  assert.equal(batch.revision(), saved.revision);
  assert.deepEqual(groupFamiliesFromGroups(groupErrors(saved.entries)), groupErrorFamilies(saved.entries));
});

test('replaying an evicted ignored sample preserves its decision without reviving old history', async t => {
  const inbox = await createInbox(await fixture(t));
  const sample = {...attempt(0), outcome:'retrying', decision};
  await inbox.record(sample);
  await inbox.setIgnored(0, key, sample);
  const group = groupId('p','other',error.fingerprint);
  await inbox.recordMany(Array.from({length:MAX_ERROR_EVENTS}, (_,i) => ({...attempt(i+1),model:'other',groupId:group})));
  const before = inbox.revision();
  await inbox.recordMany([attempt(0), {...attempt(0), outcome:'scheduled'}]);
  assert.equal(inbox.revision(), before);
  assert.deepEqual(inbox.snapshot().ignored[0].sample, sample);
  await inbox.recordMany([{...attempt(0), outcome:'terminal'}]);
  const saved = inbox.snapshot();
  assert.deepEqual(saved.ignored[0].sample, {...sample, outcome:'terminal'});
  assert.equal(saved.revision, before + 1);
  assert.ok(!saved.entries.some(entry => entry.id === sample.id));
});

test('passive import limits source history to 2000 frames, preserves earlier route and keeps only the newest 1000', async t => {
  const file = await fixture(t);
  const inbox = await createInbox(file);
  const failure = {code:'SERVER',message:'502 interrupted token=fixture-redaction-marker'};
  const events = [{seq:0, type:'request/header', data:{header:{config:{provider:'p',model:'m'}}}}];
  for (let seq=1; seq<=2001; seq++) events.push({seq, type:'assistant/attempt', time:now+seq,
    data:{turn:1, step:1, stream:[{type:'chunk',chunk:{type:'finish',reason:{kind:'error',failure}}}]}});
  // An old event outside the last 2000 has a newer timestamp so the cap alone cannot hide a replay bug.
  events[1].time = now+5000;
  let inheritedEventCount = 0;
  const collector = createCollector({get:()=>({observeSession:async()=>({events, inheritedEventCount, [Symbol.dispose]() {}})})}, inbox);
  await collector.sync('s');
  assert.equal(inbox.revision(),1);
  const {entries} = inbox.snapshot();
  assert.equal(entries.length,MAX_ERROR_EVENTS);
  assert.equal(entries[0].seq,2001);
  assert.equal(entries.at(-1).seq,1002);
  assert.ok(entries.every(entry => entry.provider==='p' && entry.model==='m'));
  assert.ok(!(await readFile(file,'utf8')).includes('fixture-redaction-marker'));
  await collector.sync('s');
  assert.equal(inbox.revision(),1);
  inheritedEventCount = 2000;
  await collector.sync('child');
  assert.deepEqual(inbox.snapshot().entries.filter(entry=>entry.sessionId==='child').map(entry=>entry.seq),[2001,2000]);
  await writeFile(file,'broken');
  await assert.rejects(collector.sync('child'), /历史错误写入失败/);
  assert.equal(await readFile(file,'utf8'), 'broken');
});

function frame(seq, type, failure = interruption) {
  const data = {turn:1, step:1};
  if (type === 'assistant/attempt') data.stream = [{type:'chunk',chunk:{type:'finish',reason:{kind:'error',failure}}}];
  if (type === 'turn/end') data.reason = {kind:'error',error:failure};
  return {seq, time:now+seq, type, data};
}
async function captureFixture(t, events = []) {
  const file = await fixture(t), inbox = await createInbox(file);
  const store = await createStore(join(dirname(file), 'state.json'));
  const query = {observeSession:async()=>({events, inheritedEventCount:0, [Symbol.dispose]() {}})};
  const collector = createCollector({get:()=>query}, inbox, store);
  const session = {id:'s', requestHeader:()=>({config:{provider:'p',model:'m'}})};
  const configure = (scope, action) => store.update(store.revision(), draft => {
    draft.errorRules = scope ? [{id:randomUUID(), scope, action, target:ruleTarget(scope,'s','p','m'),
      error, confirmedRisk:false, createdAt:now, updatedAt:now}] : [];
  });
  function recover(active = session) {
    const result = decideFailure(store.snapshot().errorRules, error, active.id,'p','m', interruption,
      {retryableCodes:['SERVER'], maxRetries:3});
    collector.recover({agent:{session:active}, turn:1, step:1, reason:{kind:'error', failure:interruption}}, result);
  }
  return {file, inbox, collector, session, configure, recover};
}

test('live collector coalesces interleaved stages at capacity and replay leaves the ignored summary intact', async t => {
  const {file, inbox, collector, session, recover} = await captureFixture(t);
  await inbox.recordMany(Array.from({length:MAX_ERROR_EVENTS}, (_,i) => attempt(i)));
  await inbox.setIgnored(0, key, attempt(0));
  const before = inbox.revision();
  const sessions = Array.from({length:8}, (_,i) => ({...session, id:'live-'+i}));
  function burst() {
    sessions.forEach((s,i) => collector.observe(s, frame(MAX_ERROR_EVENTS+i, 'assistant/attempt')));
    for (const s of sessions) recover(s);
    sessions.forEach((s,i) => collector.observe(s, frame(MAX_ERROR_EVENTS+i+1, 'llm/retry')));
    sessions.forEach((s,i) => collector.observe(s, frame(MAX_ERROR_EVENTS+i+2, 'llm/retry-started')));
  }
  burst();
  await collector.drain();
  const saved = JSON.parse(await readFile(file,'utf8'));
  const expected = sessions.map(({id},i) => {
    const seq = MAX_ERROR_EVENTS+i;
    return {...attempt(seq), id:id+':'+seq, sessionId:id, outcome:'retrying', decision};
  }).reverse();
  assert.equal(saved.entries.length, MAX_ERROR_EVENTS);
  assert.deepEqual(saved.entries.slice(0,sessions.length), expected);
  assert.equal(saved.entries.at(-1).seq, sessions.length);
  assert.equal(saved.visibilityRevision, 1);
  assert.deepEqual(saved.ignored[0].sample, expected[0]);
  burst();
  await collector.drain();
  assert.equal(collector.status(), null);
  assert.deepEqual(inbox.snapshot(), saved);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')), saved);
  t.diagnostic('32 live observations, 8 attempts at capacity: disk commits = '+(saved.revision-before));
  assert.equal(saved.revision-before, 1);
});

test('prune, refresh, history, visibility and drain each seal the preceding live writes', async t => {
  const file = await fixture(t), inbox = await createInbox(file);
  const seen = [];
  const checkpoint = task => task.then(() => {
    const {revision, entries, ignored} = inbox.snapshot();
    seen.push([revision, entries[0]?.seq, ignored[0]?.sample.seq]);
  });
  const results = await Promise.allSettled([
    inbox.record(attempt(1)), checkpoint(inbox.prune()),
    inbox.record(attempt(2)), checkpoint(inbox.refresh()),
    inbox.record(attempt(3)), checkpoint(inbox.recordMany([attempt(4)])),
    inbox.record(attempt(5)), checkpoint(inbox.setIgnored(0, key, attempt(0))),
    inbox.record(attempt(6)), checkpoint(inbox.recordMany([])),
    inbox.record(attempt(7)), checkpoint(inbox.drain()),
    inbox.record(attempt(8))
  ]);
  assert.deepEqual(results.filter(r => r.status === 'rejected'), []);
  assert.deepEqual(seen, [[1,1,undefined], [2,2,undefined], [4,4,undefined], [6,5,5], [7,6,6], [8,7,7]]);
  const saved = JSON.parse(await readFile(file,'utf8'));
  assert.deepEqual(saved.entries.map(e => e.seq), [8,7,6,5,4,3,2,1]);
  assert.deepEqual(saved.ignored[0].sample, attempt(8));
});

test('drain includes a later live batch while the first is being committed', async t => {
  const file = await fixture(t), inbox = await createInbox(file);
  const writes = Array.from({length:129}, (_,i) => inbox.record(attempt(i)));
  await Promise.resolve(); // Dispatch the first batch while the tail is still queued.
  const latest = {...attempt(129), outcome:'terminal', decision};
  writes.push(inbox.record(latest), inbox.record({...attempt(129), boundary:false}));
  await inbox.drain();
  const drained = inbox.snapshot();
  await Promise.all(writes);
  assert.deepEqual(drained.entries.map(e => e.seq), Array.from({length:130}, (_,i) => 129-i));
  assert.deepEqual(drained.entries[0], latest);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')), drained);
  t.diagnostic('130 live attempts spanning queued batches: disk commits = '+drained.revision);
  assert.ok(drained.revision <= 3, 'the tail should still accept adjacent observations');
});

test('a bad live observation rejects independently, reaches the collector and does not block later writes', async t => {
  const {file, inbox, collector, session} = await captureFixture(t);
  // The last input would hide a bad seq on the same ID if only the merged result were validated.
  const results = await Promise.allSettled([
    inbox.record(attempt(1)), inbox.record({...attempt(3), seq:-1}), inbox.record(attempt(3))
  ]);
  assert.deepEqual(results.map(r => r.status), ['fulfilled','rejected','fulfilled']);
  assert.equal(results[1].reason.name, 'ZodError');
  for (const seq of [4,-1,5]) collector.observe(session, frame(seq, 'assistant/attempt'));
  await collector.drain();
  assert.match(collector.status(), /错误收件箱写入失败/);
  collector.observe(session, frame(6, 'assistant/attempt'));
  await collector.drain();
  const saved = JSON.parse(await readFile(file,'utf8'));
  assert.deepEqual(saved.entries.map(e => e.seq), [6,5,4,3,1]);
});

test('a storage failure rejects every live caller without resetting the file or poisoning the queue', async t => {
  const file = await fixture(t), inbox = await createInbox(file);
  await inbox.record(attempt(1));
  const original = await readFile(file,'utf8');
  await writeFile(file,'broken');
  const results = await Promise.allSettled([inbox.record(attempt(2)), inbox.record(attempt(3))]);
  await inbox.drain();
  for (const result of results) {
    assert.equal(result.status, 'rejected');
    assert.match(result.reason.message, /读取失败/);
  }
  assert.equal(await readFile(file,'utf8'), 'broken');
  await writeFile(file, original);
  await inbox.record(attempt(4));
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')).entries.map(e => e.seq), [4,1]);
});

test('a skipped attempt owns its follow-ups even after revocation, without altering earlier samples', async t => {
  const {file, inbox, collector, session, configure, recover} = await captureFixture(t);
  await inbox.record(attempt(0));
  await inbox.setIgnored(0, key, attempt(0));
  await configure('session', 'keep');
  collector.observe(session, frame(1, 'assistant/attempt', {...interruption, message:'502 other failure'}));
  await collector.drain();
  const before = inbox.snapshot();
  assert.deepEqual(before.entries.map(e=>e.seq), [1,0]);
  collector.observe(session, frame(2, 'assistant/attempt'));
  await configure();
  recover();
  collector.observe(session, frame(3, 'llm/retry'));
  collector.observe(session, frame(4, 'llm/retry-started'));
  collector.observe(session, frame(5, 'turn/end'));
  await collector.drain();
  assert.equal(collector.status(), null);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')), before);
  collector.observe(session, frame(6, 'step/start'));
  collector.observe(session, frame(7, 'assistant/attempt'));
  recover();
  await collector.drain();
  const latest = inbox.snapshot().entries[0];
  assert.equal(latest.seq, 7);
  assert.equal(latest.decision.source, 'original');
});

test('rules added during recovery stop updates but not distinct errors in the same step', async t => {
  const {inbox, collector, session, configure, recover} = await captureFixture(t);
  collector.observe(session, frame(1, 'assistant/attempt'));
  await collector.drain();
  const before = inbox.snapshot();
  await configure('model', 'allow');
  recover();
  await configure();
  collector.observe(session, frame(2, 'llm/retry'));
  collector.observe(session, frame(3, 'llm/retry-started'));
  await collector.drain();
  assert.deepEqual(inbox.snapshot(), before);
  await configure('global', 'deny');
  collector.observe(session, frame(4, 'assistant/attempt'));
  collector.observe(session, frame(5, 'assistant/attempt', {...interruption,message:'502 different failure'}));
  collector.observe(session, frame(6, 'llm/retry'));
  collector.observe(session, frame(7, 'assistant/attempt'));
  collector.observe(session, frame(8, 'turn/end', {...interruption,message:'502 middleware failed'}));
  await collector.drain();
  const {entries} = inbox.snapshot();
  assert.deepEqual(entries.map(e=>[e.seq,e.outcome,e.boundary]),
    [[8,'terminal',false],[5,'scheduled',true],[1,'observed',true]]);
  assert.equal(collector.status(), null);
});

test('history filters matching actions by session, provider and model without losing other attempts', async t => {
  const config = {provider:'p',model:'m'};
  const events = [{type:'request/header', data:{header:{config}}},
    frame(1, 'assistant/attempt', {...interruption,message:'502 different failure'}),
    frame(2, 'assistant/attempt'), frame(3, 'llm/retry'), frame(4, 'llm/retry-started'),
    frame(5, 'turn/end'), frame(6, 'step/start'), frame(7, 'turn/end')];
  const {inbox, collector, configure} = await captureFixture(t, events);
  const filtered = [[1,'observed']], unfiltered = [[7,'terminal'],[2,'terminal'],[1,'observed']];
  async function check(id, expected) {
    await collector.sync(id);
    const entries = inbox.snapshot().entries.filter(e=>e.sessionId===id);
    assert.deepEqual(entries.map(e=>[e.seq,e.outcome]), expected);
  }
  await configure('session', 'keep');
  await check('s', filtered);
  await check('other', unfiltered);
  await configure('model', 'allow');
  await check('model-hit', filtered);
  config.provider = 'another';
  await check('other-provider', unfiltered);
  config.provider = 'p'; config.model = 'another';
  await check('other-model', unfiltered);
  await configure('global', 'deny');
  await check('global-hit', filtered);
  const before = inbox.snapshot();
  await check('other-model', unfiltered); // Existing samples stay even when now configured.
  assert.deepEqual(inbox.snapshot(), before);
});

test('prune without expiry reads external writes without taking a lock and refuses broken or missing data', async t => {
  const file = await fixture(t);
  const a = await createInbox(file), b = await createInbox(file);
  await a.record(attempt(1));
  await b.prune();
  await a.recordMany([attempt(2),attempt(3)]);
  await withStorageLock(file,()=>b.prune());
  assert.deepEqual(b.snapshot(), a.snapshot());
  const disk = a.snapshot();
  disk.entries[0].time = now - ERROR_RETENTION_MS - 1;
  await writeFile(file,JSON.stringify(disk));
  await b.prune();
  assert.equal(b.revision(),disk.revision+1);
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')).entries.map(entry=>entry.seq),[2,1]);
  await writeFile(file,'broken');
  await assert.rejects(b.prune(), /读取失败/);
  await assert.rejects(b.recordMany([attempt(4)]), /读取失败/);
  assert.equal(await readFile(file,'utf8'),'broken');
  await rm(file);
  await assert.rejects(b.prune(), /读取失败/);
});
