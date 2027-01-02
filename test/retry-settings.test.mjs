import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import writeFileAtomic from 'write-file-atomic';
import {createStore, selectSettingsRead} from '../src/state.js';
import {withStorageLock} from '../src/storage.js';
import {errorSignature} from '../src/errors.js';
import {effectivePolicy, modelKey} from '../src/policy.js';
import {executionPolicy} from '../src/rules.js';
import {createStepRefresh} from '../src/retry.js';

async function fixture(t) {
  const root = await realpath(process.env.DSH_TEST_ROOT || tmpdir());
  const dir = await mkdtemp(join(root, 'retry-settings-'));
  t.after(async () => {
    assert.equal(await realpath(dir), dir);
    await rm(dir, {recursive:true});
  });
  return join(dir, 'state.json');
}
const model = modelKey('p','m'), other = modelKey('other','m');
const failure = {code:'PI_AI_ERROR', message:'synthetic request failure'};
const rule = () => ({id:randomUUID(), scope:'model', target:model, action:'allow', error:errorSignature(failure),
  requestBoundary:true, confirmedRisk:false, createdAt:1, updatedAt:1});
const budget = snapshot => executionPolicy(effectivePolicy(snapshot,'s','p','m').policy, snapshot.errorRules);
const enter = Object.freeze({kind:'enter', messages:[], startsRequestSeries:true});

test('settings copy all model values but only the selected session; compact snapshots stay narrow', async t => {
  const store = await createStore(await fixture(t));
  const saved = await store.update(0, draft => {
    draft.defaultMaxRetries = 0; draft.retryIntervalMs = 400;
    draft.models = {[model]:0, [other]:5}; draft.sessions = {s:0, hidden:3, undefined:2};
    draft.errorRules.push(rule());
  });
  const settings = store.settingsSnapshot('s');
  assert.equal(settings.version, saved.version);
  assert.equal(settings.revision, saved.revision);
  assert.equal(settings.defaultMaxRetries, 0); assert.equal(settings.retryIntervalMs, 400);
  assert.deepEqual(settings.models, saved.models); assert.deepEqual(settings.sessions, {s:0});
  assert(!('errorRules' in settings));
  assert.deepEqual(store.settingsSnapshot().sessions, {});
  settings.sessions.s = 7; settings.models[other] = 8;
  assert.deepEqual(store.snapshot(), saved);
  assert.deepEqual(store.policySnapshot('s','p','m'), {revision:1,defaultMaxRetries:0,retryIntervalMs:400,
    models:{[model]:0},sessions:{s:0}});
});

test('only retry snapshots share deeply frozen rules; replacement at the same revision cannot alter an old budget', async t => {
  const file = await fixture(t), store = await createStore(file);
  const {signal} = new AbortController();
  const empty = store.retrySnapshot('s','p','m');
  await store.refreshForStep(signal);
  assert.deepEqual(store.retrySnapshot('s','p','m'), empty);
  const saved = await store.update(0, draft => { draft.defaultMaxRetries = 2; draft.errorRules.push(rule()); });
  const first = store.retrySnapshot('s','p','m');
  assert.equal(store.retrySnapshot('another','other','m').errorRules, first.errorRules);
  await store.refreshForStep(signal);
  const cached = store.retrySnapshot('s','p','m');
  assert.deepEqual(cached, first);
  await store.refreshForStep(signal);
  assert.equal(store.retrySnapshot('s','p','m').errorRules, cached.errorRules);
  for (const value of [first.errorRules, first.errorRules[0], first.errorRules[0].error]) assert(Object.isFrozen(value));
  assert.throws(() => { first.errorRules[0].error.message = 'changed'; }, TypeError);
  const copy = store.snapshot();
  copy.errorRules[0].error.message = 'edited'; copy.errorRules.length = 0;
  assert.deepEqual(store.snapshot(), saved);
  const replacement = {...saved, defaultMaxRetries:0, errorRules:[{...saved.errorRules[0], action:'deny'}]};
  await writeFileAtomic(file, JSON.stringify(replacement));
  await store.refreshForStep(signal);
  const current = store.retrySnapshot('s','p','m');
  assert.equal(first.revision, current.revision); assert.notEqual(first.errorRules, current.errorRules);
  assert.notEqual(cached.errorRules, current.errorRules); assert.deepEqual(cached, first);
  assert.equal(budget(first).maxRetries, 2); assert(budget(first).retryableCodes.includes(failure.code));
  assert.equal(budget(current).maxRetries, 0); assert(!budget(current).retryableCodes.includes(failure.code));
  await store.update(current.revision, draft => { draft.errorRules[0].action = 'keep'; });
  assert.equal(current.errorRules[0].action, 'deny'); assert.equal(store.snapshot().errorRules[0].action, 'keep');
});

test('step admission reads after next, sees external zero and removal and preserves rejection or cancellation', async t => {
  const file = await fixture(t), store = await createStore(file), other = await createStore(file);
  const lifetime = new AbortController(), {signal} = new AbortController();
  const refresh = createStepRefresh(store, lifetime.signal, assert.fail);
  const reject = {kind:'reject'}, cause = new Error('downstream');
  await other.update(0, draft => { draft.defaultMaxRetries = 3; });
  assert.equal(await refresh({signal}, async () => reject), reject);
  await assert.rejects(refresh({signal}, async () => { throw cause; }), error => error === cause);
  const aborted = new AbortController();
  await refresh({signal:aborted.signal}, async () => { aborted.abort(); return enter; });
  assert.equal(store.revision(), 0);
  assert.equal(await refresh({signal}, async () => {
    await other.update(1, draft => { draft.sessions.s = 0; draft.errorRules.push(rule()); });
    return enter;
  }), enter);
  assert.equal(budget(store.retrySnapshot('s','p','m')).maxRetries, 0);
  const observed = {error:errorSignature(failure), sessionId:'s', provider:'p', model:'m'};
  assert(store.hasErrorRule(observed));
  await other.update(2, draft => { delete draft.sessions.s; draft.errorRules = []; });
  const interrupted = new AbortController();
  const read = store.refreshForStep(interrupted.signal); interrupted.abort(); await read;
  assert.equal(store.revision(), 2);
  await refresh({signal}, async () => enter);
  assert.equal(budget(store.retrySnapshot('s','p','m')).maxRetries, 3); assert(!store.hasErrorRule(observed));
  await other.update(3, draft => { draft.defaultMaxRetries = 9; });
  lifetime.abort(); await refresh({signal}, async () => enter); assert.equal(store.revision(), 3);
});

test('a corrupt settings file does not reject a step, leak details or repeat a warning until recovery', async t => {
  const file = await fixture(t), store = await createStore(file);
  const saved = await store.update(0, draft => { draft.defaultMaxRetries = 7; });
  const {signal} = new AbortController(), warnings = [];
  const refresh = createStepRefresh(store, new AbortController().signal, message => warnings.push(message));
  const step = () => refresh({signal}, async () => enter);
  await writeFile(file, '{invalid-sample');
  assert.equal(await step(), enter); assert.equal(await step(), enter);
  assert.deepEqual(store.snapshot(), saved); assert.equal(warnings.length, 1);
  assert.match(warnings[0], /重试配置.*读取失败/);
  assert(!warnings[0].includes(file) && !warnings[0].includes('invalid-sample'));
  await assert.rejects(store.refresh(), /读取失败/);
  await writeFileAtomic(file, JSON.stringify({...saved, defaultMaxRetries:0, revision:2}));
  await step(); assert.equal(store.snapshot().defaultMaxRetries, 0);
  await writeFile(file, '{invalid-sample'); await step(); assert.equal(warnings.length, 2);
});

test('an older successful step cannot clear a warning about a newer broken file', async t => {
  const file = await fixture(t), store = await createStore(file);
  const saved = await store.update(0, draft => { draft.defaultMaxRetries = 7; });
  const ready = Promise.withResolvers(), release = Promise.withResolvers(), warnings = [];
  let first = true;
  const refresh = createStepRefresh({
    async refreshForStep(signal) {
      await store.refreshForStep(signal);
      if (!first) return;
      first = false;
      // Hold only delivery of the successful read, not the disk operation.
      ready.resolve(); await release.promise;
    }
  }, new AbortController().signal, message => warnings.push(message));
  const step = () => refresh({signal:new AbortController().signal}, async () => enter);
  const earlier = step();
  await ready.promise;
  try {
    await writeFileAtomic(file, '{invalid-sample');
    assert.equal(await step(), enter); assert.equal(warnings.length, 1);
  } finally { release.resolve(); }
  assert.equal(await earlier, enter);
  assert.equal(await step(), enter); assert.equal(warnings.length, 1);
  await writeFileAtomic(file, JSON.stringify(saved));
  await step();
  await writeFileAtomic(file, '{invalid-sample');
  assert.equal(await step(), enter); assert.equal(warnings.length, 2);
});

test('a cancelled newer read does not supersede an active step read', async t => {
  const file = await fixture(t), store = await createStore(file), other = await createStore(file);
  const saved = await other.update(0, draft => { draft.sessions.s = 0; });
  const controller = new AbortController();
  const active = store.refreshForStep(new AbortController().signal);
  const cancelled = store.refreshForStep(controller.signal);
  controller.abort();
  await Promise.all([active, cancelled]);
  assert.deepEqual(store.snapshot(), saved);
});

test('a superseded locked read must agree with the entire published generation before writing', () => {
  const older = {order:1, persisted:true, state:{revision:2, sessions:{s:0}, errorRules:[rule()]}};
  const newer = structuredClone(older);
  newer.order = 2; newer.state.errorRules[0].action = 'deny';
  assert.equal(selectSettingsRead(older, newer, false), newer);
  assert.equal(selectSettingsRead(newer, older, false), newer);
  assert.throws(() => selectSettingsRead(newer, older, true), {status:409});
  const same = {...structuredClone(newer), order:1};
  Object.freeze(newer.state.errorRules);
  assert.equal(selectSettingsRead(newer, same, true), newer);
  assert.throws(() => selectSettingsRead(newer, {...same, persisted:false}, true), {status:409});
  same.state.sessions.s = 5;
  assert.throws(() => selectSettingsRead(newer, same, true), {status:409});
});

test('step reads do not queue behind a blocked writer or roll back its eventual commit', async t => {
  const file = await fixture(t), store = await createStore(file), other = await createStore(file);
  const {signal} = new AbortController();
  await other.update(0, draft => { draft.defaultMaxRetries = 0; });
  let pending, overlapping;
  await withStorageLock(file, async () => {
    pending = store.update(1, draft => {
      draft.defaultMaxRetries = 8;
      overlapping = store.refreshForStep(signal);
    });
    await store.refreshForStep(signal);
    assert.equal(store.revision(), 1); assert.equal(store.snapshot().defaultMaxRetries, 0);
  });
  const committed = await pending; await overlapping;
  assert.equal(committed.revision, 2); assert.equal(committed.defaultMaxRetries, 8);
  assert.deepEqual(store.snapshot(), committed);
  await assert.rejects(other.update(1, draft => { draft.defaultMaxRetries = 8; }), {status:409});
  assert.deepEqual(other.snapshot(), committed);
  const repeat = await other.update(2, draft => { draft.defaultMaxRetries = 8; });
  assert.equal(repeat.revision, 3);
});
