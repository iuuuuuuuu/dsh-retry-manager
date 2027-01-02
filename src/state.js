import { isDeepStrictEqual } from 'node:util';
import writeFileAtomic from 'write-file-atomic';
import { z } from 'zod';
import {initializeStore,createFileReader,withStorageLock} from './storage.js';
import { errorRuleSchema, matchedRule } from './rules.js';
import { modelKey, MAX_RETRIES, MIN_RETRY_INTERVAL_MS, MAX_RETRY_INTERVAL_MS } from './policy.js';
const retries = z.number().int().min(0).max(MAX_RETRIES);
const schema = z.object({version: z.literal(1), revision: z.number().int().nonnegative(), defaultMaxRetries: retries.nullable(), retryIntervalMs: z.number().int().min(MIN_RETRY_INTERVAL_MS).max(MAX_RETRY_INTERVAL_MS).multipleOf(100).nullable().default(null), models: z.record(z.string(), retries), sessions: z.record(z.string(), retries), errorRules: z.array(errorRuleSchema).max(500).default([])}).strict();
const empty = () => ({version: 1, revision: 0, defaultMaxRetries: null, retryIntervalMs: null, models: {}, sessions: {}, errorRules: []});

function conflict() {
  throw Object.assign(new Error('配置已被其他窗口修改，请刷新后重试'), {status:409});
}

// A locked read bypasses the file cache, not a newer published read. Only an
// overlap needs a comparison: an external replacement may reuse the revision.
export function selectSettingsRead(current, incoming, locked) {
  if (incoming.order > current.order) return incoming;
  if (locked && (incoming.persisted !== current.persisted || !isDeepStrictEqual(incoming.state, current.state))) conflict();
  return current;
}

export async function createStore(file,{legacyFile,requireLegacy=false}={}) {
  let current={order:0,...await initializeStore(file,legacyFile,schema,'重试配置',empty,requireLegacy)};
  let queue=Promise.resolve();
  const read=createFileReader(file,schema,'重试配置',empty);
  let issued=0;
  async function reload(force=false, signal) {
    if (signal?.aborted) return;
    const order=++issued;
    const loaded=await read(!current.persisted,force);
    if (!signal?.aborted) current=selectSettingsRead(current,{order,...loaded},force);
  }
  function enqueue(operation) {
    const pending=queue.then(operation);queue=pending.catch(()=>{});return pending;
  }
  function settings(sessionId, models) {
    const {state}=current;
    const sessions = sessionId != null && Object.hasOwn(state.sessions, sessionId) ? {[sessionId]:state.sessions[sessionId]} : {};
    return {revision:state.revision, defaultMaxRetries:state.defaultMaxRetries, retryIntervalMs:state.retryIntervalMs, sessions, models};
  }
  function policySnapshot(sessionId, provider, model) {
    const key = modelKey(provider, model);
    const {models}=current.state;
    return settings(sessionId, Object.hasOwn(models, key) ? {[key]:models[key]} : {});
  }
  return {
    snapshot:()=>structuredClone(current.state),
    revision:()=>current.state.revision,
    hasErrorRule({error, sessionId, provider, model}) {
      return !!matchedRule(current.state.errorRules, error, sessionId, provider, model);
    },
    settingsSnapshot:sessionId=>({version:current.state.version, ...settings(sessionId, {...current.state.models})}),
    policySnapshot,
    retrySnapshot(sessionId, provider, model) {
      // Only drafts are edited. Freeze the validated set once per generation;
      // every failed step can then retain it without copying unrelated settings.
      const {errorRules} = current.state;
      if (!Object.isFrozen(errorRules)) {
        for (const rule of errorRules) { Object.freeze(rule.error); Object.freeze(rule); }
        Object.freeze(errorRules);
      }
      return {...policySnapshot(sessionId, provider, model), errorRules};
    },
    refresh:()=>enqueue(()=>reload()),
    refreshForStep:signal=>reload(false, signal),
    update(expectedRevision,change) {
      return enqueue(()=>withStorageLock(file,async()=>{
        await reload(true);
        const {state}=current;
        if (expectedRevision!==state.revision) conflict();
        const draft=structuredClone(state);change(draft);draft.revision+=1;
        const next=schema.parse(draft);
        await writeFileAtomic(file,JSON.stringify(next,null,2)+'\n',{mode:0o600});
        // Only a successful commit supersedes every in-flight step read.
        current={order:++issued,state:next,persisted:true};
        return structuredClone(next);
      }));
    },
    drain:()=>queue
  };
}
