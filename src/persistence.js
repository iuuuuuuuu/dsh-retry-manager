import {lstat, readFile, readdir} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';
import writeFileAtomic from 'write-file-atomic';
import {createStore} from './state.js';
import {createInbox} from './errors.js';
import {storageLocation, withStorageLock} from './storage.js';

async function info(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

const markerName = '.migration.json';

// Older launchers could put both files in a fallback that has no owner ID.
// Never infer ownership from an environment variable or one missing file.
async function claimFallback(storage, profile) {
  if (!profile?.home || !profile.name || storage.scope !== 'profile' || profile.name.toLowerCase() === 'default') return;
  const tree = resolve(profile.home, 'profiles');
  const fallback = join(tree, 'default');
  const source = join(fallback, 'retry-manager');
  const legacy = join(source, 'state.json');
  if (resolve(profile.dir) !== join(tree, profile.name)) return;
  const marker = join(source, markerName);
  const inbox = join(source, 'errors.json');
  const unresolved = {existingOnly:true};
  async function candidate() {
    if (!(await info(tree))?.isDirectory() || !(await info(fallback))?.isDirectory()) return;
    if (!(await info(source))?.isDirectory()) return;
    const receipt = await info(marker);
    if (receipt) {
      if (!receipt.isFile()) return unresolved;
      let record;
      try { record = JSON.parse(await readFile(marker,'utf8')); }
      catch (error) {
        // A malformed receipt is never evidence of an unclaimed backup.
        if (error instanceof SyntaxError) return;
        if (error.code === 'ENOENT') return unresolved;
        throw error;
      }
      if (record?.pending === profile.name && typeof record.state === 'boolean' && typeof record.inbox === 'boolean') return record;
      return;
    }
    // Environment paths can only disqualify a first claim. A pending
    // migration belongs to the same canonical profile across launchers.
    if (storage.legacyStateFile !== legacy || await info(dirname(storage.stateFile))) return;
    // 'default' is also a legal, independent profile, not just a fallback.
    const root = await readdir(fallback, {withFileTypes:true});
    if (root.length !== 1 || root[0].name !== 'retry-manager' || !root[0].isDirectory()) return;
    const state = await info(legacy), history = await info(inbox);
    if ((!state && !history) || (state && !state.isFile()) || (history && !history.isFile())) return;
    return {pending:profile.name, state:!!state, inbox:!!history};
  }
  let initial;
  try { initial = await candidate(); }
  catch (error) {
    if (!['EACCES','EPERM'].includes(error.code)) throw error;
    initial = unresolved;
  }
  // Only existing stores are safe while ownership cannot be checked. In
  // particular, a valid state file does not mean history was also copied.
  if (!initial || initial === unresolved) return initial;
  return withStorageLock(marker, async () => {
    const claim = await candidate();
    if (!claim || claim === unresolved) return claim;
    // Remember exactly which files were present before creating the target.
    // A crash or a temporary absence must not turn a partial copy into success.
    const mark = data => writeFileAtomic(marker, JSON.stringify(data)+'\n',{mode:0o600});
    await mark(claim);
    return {state:claim.state ? legacy : undefined, inbox:claim.inbox ? inbox : undefined,
      finish:() => mark({completed:true})};
  });
}

export async function openProfileStores(config, profile, env) {
  const storage = storageLocation(config, profile, env);
  // A new profile named 'default' may be created around the claimed backup.
  // Put its live stores beside it, never over the preserved original bytes.
  if (storage.scope === 'profile' && storage.profile.toLowerCase() === 'default') {
    const dir = dirname(storage.stateFile), own = join(dir,'current');
    if (await info(join(dir,markerName)) || await info(own)) {
      storage.stateFile = join(own, 'state.json');
      storage.legacyStateFile = undefined;
    }
  }
  const source = await claimFallback(storage, profile);
  const {stateFile} = storage;
  const migration = key => ({legacyFile:source?.[key], requireLegacy:!!(source?.[key] || source?.existingOnly)});
  const store = await createStore(stateFile, migration('state'));
  const inboxFile = basename(stateFile).toLowerCase() === 'errors.json'
    ? stateFile + '.inbox.json' : join(dirname(stateFile), 'errors.json');
  let inboxUnavailable = false;
  const inbox = await createInbox(inboxFile, {...migration('inbox'),
    onUnavailable() { inboxUnavailable = true; }});
  if (source?.finish && !inboxUnavailable) await source.finish();
  return {storage, store, inbox, inboxUnavailable};
}
