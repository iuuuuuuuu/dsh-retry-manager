import {readFile,mkdir,stat,lstat} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {isDeepStrictEqual} from 'node:util';
import lockfile from 'proper-lockfile';
import writeFileAtomic from 'write-file-atomic';

// Launcher-owned profileContext is authoritative. The CLI does not promise
// DSH_PROFILE or DSH_PROFILE_DIR, and process.cwd() is a workspace, not storage.
export function storageLocation(config={},profile,env=process.env,userHome=homedir()) {
  const explicit=config.stateFile!==undefined&&config.stateFile!==null;
  const home=env.DSH_HOME||join(userHome,'.dsh');
  const legacyDir=env.DSH_PROFILE_DIR||join(home,'profiles',env.DSH_PROFILE||'default');
  const legacyFile=resolve(join(legacyDir,'retry-manager','state.json'));
  const stateFile=resolve(config.stateFile??join(profile?.dir||legacyDir,'retry-manager','state.json'));
  return {stateFile,legacyStateFile:explicit||stateFile===legacyFile?undefined:legacyFile,
    profile:profile?.name||env.DSH_PROFILE||'default',scope:explicit?'custom':profile?.dir?'profile':'environment'};
}
export async function withStorageLock(file,operation) {
  await mkdir(dirname(file),{recursive:true});
  const release=await lockfile.lock(file,{realpath:false,stale:5000,update:1000,
    retries:{retries:65,minTimeout:30,maxTimeout:100,factor:1.2,randomize:false}});
  try {return await operation();} finally {await release();}
}
export async function readStoreFile(file,schema,label,empty,allowMissing) {
  try {return {state:schema.parse(JSON.parse(await readFile(file,'utf8'))),persisted:true};}
  catch(error) {
    if(error.code==='ENOENT'&&allowMissing)return {state:empty(),persisted:false};
    throw new Error(label+'读取失败，请检查配置文件和存储权限；已有设置未被重置',{cause:error});
  }
}
// Reuse only validated snapshots. Capture the identity before reading: an atomic
// replacement during the read must force another read on the next refresh.
export function createFileReader(file, schema, label, empty) {
  let cached;
  return async (allowMissing, force = false) => {
    if (force) {
      cached = undefined;
      return readStoreFile(file, schema, label, empty, allowMissing);
    }
    let info;
    try { info = await stat(file, {bigint:true}); }
    catch (error) {
      cached = undefined;
      if (error.code === 'ENOENT' && allowMissing) return {state:empty(), persisted:false};
      throw new Error(label+'读取失败，请检查配置文件和存储权限；已有设置未被重置', {cause:error});
    }
    const key = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
    if (cached?.key === key) return cached.value;
    const value = await readStoreFile(file, schema, label, empty, allowMissing);
    cached = value.persisted ? {key, value} : undefined;
    return value;
  };
}
export async function initializeStore(file,legacyFile,schema,label,empty,requireLegacy=false) {
  // An inaccessible migration receipt gives us no authorized legacy path.
  // Validate only a pre-existing target, without creating even its directory.
  if (requireLegacy && !legacyFile) return readStoreFile(file,schema,label,empty,false);
  return withStorageLock(file,async()=>{
    const current=await readStoreFile(file,schema,label,empty,true);
    if(current.persisted||!legacyFile||resolve(file)===resolve(legacyFile))return current;
    let raw;
    try {
      if (requireLegacy && !(await lstat(legacyFile)).isFile()) throw new Error('旧文件类型已改变');
      raw=await readFile(legacyFile,'utf8');
    } catch(error) {
      if(error.code==='ENOENT' && !requireLegacy)return current;
      throw new Error(label+'迁移读取失败；请恢复原文件后重试',{cause:error});
    }
    let original, parsed;
    try {
      original = JSON.parse(raw);
      parsed = schema.parse(original);
    } catch (error) {
      throw new Error(label+'读取失败；旧文件无效，未覆盖目标配置', {cause:error});
    }
    // Missing top-level defaults should not change the original formatting.
    // If validation redacted an existing value, never copy its raw bytes.
    const changed = Object.keys(original).some(key => !isDeepStrictEqual(original[key], parsed[key]));
    const contents = changed ? JSON.stringify(parsed, null, 2)+'\n' : raw;
    await writeFileAtomic(file, contents, {mode:0o600});
    return {state:parsed,persisted:true};
  });
}
