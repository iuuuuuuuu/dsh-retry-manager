import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, chmod, writeFile, readFile, rename, symlink, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openProfileStores} from '../src/persistence.js';
import {createStore} from '../src/state.js';
import {createInbox, errorSignature, errorFamilyKey, groupId} from '../src/errors.js';

const error = errorSignature({code:'SERVER', message:'legacy failure'});
const entry = {id:'s:7', sessionId:'s', provider:'p', model:'m', turn:1, step:1, seq:7,
  time:Date.now(), boundary:true, outcome:'terminal', error, groupId:groupId('p','m',error.fingerprint)};
async function fixture(t) {
  const home = await mkdtemp(join(process.env.DSH_TEST_ROOT || tmpdir(), 'retry-profile-'));
  t.after(() => rm(home,{recursive:true,force:true}));
  const profile = name => ({name, home, dir:join(home,'profiles',name)});
  const path = name => join(profile(name).dir,'retry-manager');
  const open = (name, env={}, config={}) => openProfileStores(config,profile(name),{DSH_HOME:home,...env});
  const seed = async (name='default') => {
    const settings = await createStore(join(path(name),'state.json'));
    await settings.update(0, draft => { draft.defaultMaxRetries = 7; draft.sessions.s = 0; });
    const inbox = await createInbox(join(path(name),'errors.json'));
    await inbox.record(entry);
    await inbox.setIgnored(0,errorFamilyKey('p','m',error),entry);
  };
  return {home,profile,open,seed,path};
}
function totals({store,inbox}) {
  const {entries,ignored} = inbox.snapshot();
  return [store.snapshot().defaultMaxRetries,entries.length,ignored.length];
}

test('a previously used profile cannot import one missing half, even when the folder is empty', async t => {
  const {open,seed} = await fixture(t);
  const a=await open('settings'), b=await open('history');
  await open('empty');
  await a.store.update(0,draft => { draft.defaultMaxRetries=0; });
  await b.inbox.record(entry);
  await seed();
  assert.deepEqual(totals(await open('settings')), [0,0,0]);
  assert.deepEqual(totals(await open('history')), [null,1,0]);
  assert.deepEqual(totals(await open('empty')), [null,0,0]);
  assert.deepEqual(totals(await open('eligible')), [7,1,1]);
});

test('a real default profile, a misleading environment and an explicit path are not migration sources', async t => {
  const {profile,path,open,seed} = await fixture(t);
  await seed('sibling');
  const misleading = {DSH_PROFILE:'sibling', DSH_PROFILE_DIR:profile('sibling').dir};
  assert.deepEqual(totals(await open('new',misleading)), [null,0,0]);
  await seed();
  assert.deepEqual(totals(await open('custom',{}, {stateFile:join(path('custom'),'pinned.json')})), [null,0,0]);
  await writeFile(join(profile('default').dir,'package.json'),'{}');
  assert.deepEqual(totals(await open('other')), [null,0,0]);
  assert.deepEqual(totals(await open('default')), [7,1,1]);
});

test('a symlinked fallback directory cannot be mistaken for the old unowned folder', async t => {
  const {profile,path,open,seed} = await fixture(t);
  await seed('other');
  await mkdir(profile('default').dir);
  await symlink(path('other'),path('default'),'junction');
  assert.deepEqual(totals(await open('new')), [null,0,0]);
});

test('two new owners racing for a fallback cannot split the stores or duplicate them', async t => {
  const {open,seed} = await fixture(t);
  await seed();
  const both = await Promise.all([open('first'),open('second')]);
  const results = both.map(totals).sort((a,b)=>a[1]-b[1]);
  assert.deepEqual(results,[[null,0,0],[7,1,1]]);
  assert.deepEqual(totals(await open('later')), [null,0,0]);
});

test('only the original owner resumes a partial migration, preserving any later edits', async t => {
  const {open,seed,path} = await fixture(t);
  await seed();
  const old=join(path('default'),'errors.json'), raw=await readFile(old,'utf8');
  await writeFile(old,'{');
  const partial = await open('first');
  assert.equal(partial.inboxUnavailable,true);
  assert.equal(partial.store.snapshot().defaultMaxRetries,7);
  await partial.store.update(1,draft => { draft.defaultMaxRetries=0; });
  await assert.rejects(partial.inbox.record(entry),/读取失败/);
  await assert.rejects(readFile(join(path('first'),'errors.json')),{code:'ENOENT'});
  await writeFile(old,raw);
  assert.deepEqual(totals(await open('second')), [null,0,0]);
  assert.deepEqual(totals(await open('first')), [0,1,1]);
  assert.deepEqual(totals(await open('third')), [null,0,0]);
});

test('invalid old settings stay closed but can be repaired after the first claim', async t => {
  const {open,seed,path} = await fixture(t);
  await seed();
  const old=join(path('default'),'state.json'), raw=await readFile(old,'utf8');
  await writeFile(old,'{');
  await assert.rejects(open('one'),/旧文件无效/);
  await writeFile(old,raw);
  assert.deepEqual(totals(await open('two')), [null,0,0]);
  assert.deepEqual(totals(await open('one')), [7,1,1]);
});

test('custom errors.json is a settings file, not the inbox, including after a restart', async t => {
  const {home,open} = await fixture(t);
  const config = {stateFile:join(home,'errors.json')};
  const first = await open('custom',{},config);
  await first.store.update(0, draft => { draft.defaultMaxRetries=4; });
  await first.inbox.record(entry);
  assert.deepEqual(totals(await open('custom',{},config)), [4,1,0]);
});

test('damaged inbox cannot be replaced with empty data when absent; repaired data is readable', async t => {
  const {open,seed,path} = await fixture(t);
  await seed('used');
  const file=join(path('used'),'errors.json'), raw=await readFile(file,'utf8');
  await writeFile(file,'not json');
  await assert.rejects(createInbox(file),/读取失败/);
  const active=await open('used');
  assert.equal(active.inboxUnavailable,true);
  assert.equal(active.store.snapshot().defaultMaxRetries,7);
  await assert.rejects(active.inbox.prune(),/读取失败/);
  await assert.rejects(active.inbox.record(entry),/读取失败/);
  assert.equal(await readFile(file,'utf8'),'not json');
  await rename(file,file+'.damaged');
  await assert.rejects(active.inbox.record(entry),/读取失败/);
  await assert.rejects(readFile(file),{code:'ENOENT'});
  await writeFile(file,raw);
  await active.inbox.prune();
  assert.deepEqual(totals(active),[7,1,1]);
  await writeFile(join(path('used'),'state.json'),'{');
  await assert.rejects(open('used'),/重试配置读取失败/);
});

test('creating a formal default after migration cannot re-enable the claimed backup', async t => {
  const {profile,seed,open,path} = await fixture(t);
  await seed();
  const owner=await open('owner');
  await owner.store.update(1,draft=>{draft.defaultMaxRetries=0;});
  await writeFile(join(profile('default').dir,'package.json'),'{}');
  const blank=await open('default');
  assert.deepEqual(totals(blank),[null,0,0]);
  await blank.store.update(0,draft=>{draft.defaultMaxRetries=3;});
  assert.deepEqual(totals(await open('default')),[3,0,0]);
  assert.deepEqual(totals(await open('owner')),[0,1,1]);
  assert.equal(JSON.parse(await readFile(join(path('default'),'state.json'),'utf8')).defaultMaxRetries,7);
});

test('an interrupted claim requires its original files, never new files in their place', async t => {
  const {seed,open,path} = await fixture(t);
  await seed();
  const file=join(path('default'),'state.json'), raw=await readFile(file,'utf8');
  await writeFile(file,'{');
  await assert.rejects(open('owner'),/旧文件无效/);
  await rename(file,file+'.damaged');
  await assert.rejects(open('owner'),/迁移/);
  await writeFile(file,raw);
  assert.deepEqual(totals(await open('owner')),[7,1,1]);
});

test('suspending a history copy cannot seal the claim while its source is missing', async t => {
  const {seed,open,path} = await fixture(t);
  await seed();
  const file=join(path('default'),'errors.json'), raw=await readFile(file,'utf8');
  await writeFile(file,'{');
  assert.equal((await open('owner')).inboxUnavailable,true);
  await rename(file,file+'.damaged');
  const pending = await open('owner');
  assert.equal(pending.inboxUnavailable,true);
  await assert.rejects(pending.inbox.record(entry),/读取失败/);
  await writeFile(file,raw);
  assert.deepEqual(totals(await open('owner')),[7,1,1]);
});

test('an unreadable receipt cannot contaminate or block an unrelated existing profile', async t => {
  const {seed,open,path} = await fixture(t);
  await seed('used');
  await seed();
  const marker=join(path('default'),'.migration.json');
  await writeFile(marker,'{');
  assert.deepEqual(totals(await open('used')),[7,1,1]);
  assert.deepEqual(totals(await open('fresh')),[null,0,0]);
  assert.equal(await readFile(marker,'utf8'),'{');
});

test('a pending settings migration follows the owner even with a different launch environment', async t => {
  const {path,profile,open} = await fixture(t);
  const file = join(path('default'),'state.json');
  const old = await createStore(file);
  await old.update(0,draft=>{draft.defaultMaxRetries=0;});
  const raw = await readFile(file,'utf8');
  await writeFile(file,'{');
  await assert.rejects(open('owner'),/旧文件无效/);
  await writeFile(file,raw);
  const resumed = await open('owner',{DSH_PROFILE_DIR:profile('owner').dir});
  assert.deepEqual(totals(resumed),[0,0,0]);
  await resumed.store.update(1,draft=>{draft.sessions.test=4;});
  assert.deepEqual(totals(await open('owner')),[0,0,0]);
  assert.equal(await readFile(file,'utf8'),raw);
});

test('a changed profile variable cannot strand a pending history or redirect its repair', async t => {
  const {path,seed,open} = await fixture(t);
  await seed();
  const file=join(path('default'),'errors.json'), raw=await readFile(file,'utf8');
  await writeFile(file,'{');
  const owner = await open('owner');
  assert.equal(owner.inboxUnavailable,true);
  await owner.store.update(1,draft=>{draft.defaultMaxRetries=0;});
  const env = {DSH_PROFILE:'owner'};
  assert.equal((await open('owner',env)).inboxUnavailable,true);
  await writeFile(file,raw);
  assert.deepEqual(totals(await open('owner',env)),[0,1,1]);
  assert.deepEqual(totals(await open('owner')),[0,1,1]);
});

test('an inaccessible legacy folder cannot prevent an independent profile from using its own settings', async t => {
  const {path,seed,open} = await fixture(t);
  await seed('used');
  await seed();
  const folder=path('default');
  try {
    await chmod(folder,0);
    const existing = await open('used');
    assert.deepEqual(totals(existing),[7,1,1]);
    await existing.store.update(1,draft=>{draft.defaultMaxRetries=0;});
  } finally { await chmod(folder,0o700); }
  assert.deepEqual(totals(await open('used')),[0,1,1]);
  assert.deepEqual(totals(await open('eligible')),[7,1,1]);
});

test('an inaccessible claim must not turn a pending zero limit into an empty configuration', async t => {
  const {path,open} = await fixture(t);
  const folder = path('default'), file = join(folder,'state.json'), marker = join(folder,'.migration.json');
  const store = await createStore(file);
  await store.update(0,draft=>{draft.defaultMaxRetries=0;});
  const raw = await readFile(file,'utf8');
  await writeFile(file,'{');
  await assert.rejects(open('owner'),/旧文件无效/);
  await writeFile(file,raw);
  await rename(marker,marker+'.saved');
  await mkdir(marker);
  await assert.rejects(open('owner'),/迁移|读取失败/);
  await assert.rejects(readFile(join(path('owner'),'state.json')),{code:'ENOENT'});
  await rm(marker,{recursive:true});
  await rename(marker+'.saved',marker);
  assert.deepEqual(totals(await open('owner')),[0,0,0]);
  assert.deepEqual(totals(await open('owner')),[0,0,0]);
});

test('missing claim access keeps migrated settings but never replaces a pending history', async t => {
  const {path,seed,open} = await fixture(t);
  await seed();
  const folder=path('default'), file=join(folder,'errors.json'), marker=join(folder,'.migration.json');
  const raw=await readFile(file,'utf8');
  await writeFile(file,'{');
  const started=await open('owner');
  assert.equal(started.inboxUnavailable,true);
  await started.store.update(1,draft=>{draft.defaultMaxRetries=0;});
  await writeFile(file,raw);
  await rename(marker,marker+'.saved');
  await mkdir(marker);
  const partial=await open('owner');
  assert.equal(partial.store.snapshot().defaultMaxRetries,0);
  assert.equal(partial.inboxUnavailable,true);
  await assert.rejects(partial.inbox.record(entry),/读取失败/);
  await assert.rejects(readFile(join(path('owner'),'errors.json')),{code:'ENOENT'});
  await rm(marker,{recursive:true});
  await rename(marker+'.saved',marker);
  assert.deepEqual(totals(await open('owner')),[0,1,1]);
  assert.deepEqual(totals(await open('owner')),[0,1,1]);
});
