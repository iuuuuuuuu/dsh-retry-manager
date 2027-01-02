import { createHash } from 'node:crypto';
import writeFileAtomic from 'write-file-atomic';
import redact from 'fast-redact';
import { z } from 'zod';
import { errorSignatureSchema, matchedRule, redactToolArguments } from './rules.js';
import {initializeStore,createFileReader,withStorageLock} from './storage.js';

export const MAX_ERROR_EVENTS = 1000;
const MAX_LIVE_BATCH = 64;
export const ERROR_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const secretField = /(?:authorization|cookie|api[-_]?key|token|password|secret|credential|signature|client[-_]?key)|^(?:headers|prompt|messages|input|output|body|request|response)$/i;
const censor = redact({paths: ['secret'], serialize: false, censor: '[已脱敏]'});
function scrubObject(value, depth = 0) {
  if (depth > 12) return '[层级已截断]';
  if (Array.isArray(value)) return value.slice(0, 100).map(item => scrubObject(item, depth + 1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 100).map(([key, item]) =>
    [key, /^(?:request[-_]?id|trace[-_]?id)$/i.test(key) ? '[请求标识]' : secretField.test(key) ? censor({secret: item}).secret : scrubObject(item, depth + 1)]));
  return typeof value === 'string' ? scrubText(value) : value;
}
export function scrubText(value) {
  return String(value).replace(/\b(?:Bearer|Basic)\s+[^\s"'<>]+/gi, '[认证已脱敏]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\b/g, '[密钥已脱敏]')
    .replace(/((?:["']?(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|authorization|password|secret|cookie|token|prompt|messages|headers|body|request|response|密钥)["']?)\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)/gi, '$1[已脱敏]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, match => {
      try { const url = new URL(match); return url.origin + (url.pathname === '/' ? '/' : '/[路径已省略]') + (url.search ? '?[参数已脱敏]' : ''); }
      catch { return '[地址已脱敏]'; }
    });
}
export function errorSignature(failure) {
  let raw = String(failure.message ?? '未提供错误信息').slice(0, 65536);
  // Providers often prefix JSON with an HTTP status. Parse and redact structured fields before displaying text.
  const start = raw.indexOf('{');
  if (start >= 0) {
    try { raw = scrubText(raw.slice(0, start)) + JSON.stringify(scrubObject(JSON.parse(raw.slice(start)))); }
    catch { raw = scrubText(raw); }
  } else raw = scrubText(raw);
  const normalized = raw.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[请求标识]')
    .replace(/\b(?:request[_ -]?id|trace[_ -]?id)\s*[:=]\s*[A-Za-z0-9_-]+/gi, 'request-id=[标识]')
    .replace(/\s+/g, ' ').trim() || '未提供错误信息';
  const code = scrubText(failure.code ?? 'UNKNOWN').slice(0, 160) || 'UNKNOWN';
  const statusMatch = /^\s*([45]\d\d)\b/.exec(normalized) ?? /^[^\n]{0,180}\bAPI error \(([45]\d\d)\):/.exec(normalized);
  const reported = Number.isInteger(failure.status) && failure.status >= 100 && failure.status <= 599 ? failure.status : undefined;
  // Keep existing exact rules working, but never present status-like text in tool arguments as an HTTP failure.
  const identityStatus = reported ?? (Number(statusMatch?.[1]) || undefined);
  const fingerprint = createHash('sha256').update(JSON.stringify([code, identityStatus ?? null, normalized])).digest('hex');
  const status = code === 'INVALID_TOOL_ARGUMENTS' ? reported : identityStatus;
  return redactToolArguments({fingerprint, code, ...status === undefined ? {} : {status}, message: normalized.slice(0, 4096)});
}
export const groupId = (provider, model, fingerprint) => createHash('sha256').update(JSON.stringify([provider, model, fingerprint])).digest('hex');
const decisionSchema = z.object({ruleId: z.string().nullable(), action: z.enum(['keep', 'allow', 'deny']), source: z.enum(['original', 'session', 'model', 'global']),
  baseRetryable: z.boolean(), retryable: z.boolean(), canOverride: z.boolean(), maxRetries: z.number().int().min(0).max(100)}).strict();
const outcomeRank = {observed:0, scheduled:1, retrying:2, terminal:3};
const entrySchema = z.object({
  id: z.string().min(1).max(400), groupId: z.string().regex(/^[a-f0-9]{64}$/), sessionId: z.string().min(1).max(240),
  provider: z.string().max(240), model: z.string().max(240), turn: z.number().int().nonnegative(), step: z.number().int().nonnegative(),
  seq: z.number().int().nonnegative(), time: z.number().int().nonnegative(), error: errorSignatureSchema,
  boundary: z.boolean(), outcome: z.enum(['observed', 'scheduled', 'retrying', 'terminal']), decision: decisionSchema.optional()
}).strict();
export const MAX_IGNORED_FAMILIES = 500;
const ignoredSchema = z.object({key:z.string().min(1).max(1200), ignoredAt:z.number().int().nonnegative(), sample:entrySchema}).strict();
const schema = z.object({version:z.literal(1), revision:z.number().int().nonnegative(),
  visibilityRevision:z.number().int().nonnegative().default(0),
  entries:z.array(entrySchema).max(MAX_ERROR_EVENTS), ignored:z.array(ignoredSchema).max(MAX_IGNORED_FAMILIES).default([])}).strict();
const emptyInbox=()=>({version:1,revision:0,visibilityRevision:0,entries:[],ignored:[]});

// Live collection and replay can report several outcomes for the same attempt. Fold
// them in order before doing one retention pass and one atomic file write.
function mergeRecords(next, inputs) {
  const cutoff = Date.now() - ERROR_RETENTION_MS;
  const records = new Map(next.entries.map(entry => [entry.id, entry]));
  const ignored = new Map(next.ignored.map(item => [item.key, item]));
  let changed = false, summaryChanged = false;
  for (let input of inputs) {
    if (input.time < cutoff) continue;
    // A passive replay cannot recover a model supplied solely through agent
    // options. It must not erase the route known at the live boundary.
    if (!input.provider && !input.model) {
      const known = records.get(input.id) ?? next.ignored.find(i => i.sample.id === input.id)?.sample;
      if (known?.provider && known.model && known.error.fingerprint === input.error.fingerprint) {
        input = {...input,provider:known.provider,model:known.model,groupId:known.groupId};
      }
    }
    const item = ignored.size ? ignored.get(errorFamilyKey(input.provider, input.model, input.error)) : undefined;
    // An ignored sample can outlive its original entry after the history cap.
    const previous = records.get(input.id) ?? (item?.sample.id === input.id ? item.sample : undefined);
    const entry = previous ? {
      ...previous, ...input, boundary:previous.boundary || input.boundary,
      outcome:outcomeRank[input.outcome] < outcomeRank[previous.outcome] ? previous.outcome : input.outcome,
      decision:input.decision ?? previous.decision
    } : input;
    if (previous && JSON.stringify(previous) === JSON.stringify(entry)) continue;
    records.set(entry.id, entry);
    changed = true;
    if (item && (entry.time > item.sample.time ||
        (entry.time === item.sample.time && (entry.seq > item.sample.seq || item.sample.id === entry.id)))) {
      item.sample = entry;
      summaryChanged = true;
    }
  }
  if (!changed) return false;
  const entries = [...records.values()].filter(entry => entry.time >= cutoff)
    .sort((a,b) => b.time - a.time || b.seq - a.seq).slice(0, MAX_ERROR_EVENTS);
  // Replaying older events outside the cap must not invalidate every open view.
  if (!summaryChanged && entries.length === next.entries.length && entries.every((entry,i) => entry === next.entries[i])) return false;
  next.entries = entries;
  return true;
}

export async function createInbox(file,{legacyFile,requireLegacy=false,onUnavailable}={}) {
  const read=createFileReader(file,schema,'错误收件箱',emptyInbox);
  // Unreadable is not empty. Until a valid file is opened, even live writes
  // must refuse to initialize a replacement if the broken file disappears.
  let state, persisted=true, queue=Promise.resolve();
  let liveBatch;
  async function reload(force=false) {
    const loaded=await read(!persisted,force);
    state=loaded.state;persisted=loaded.persisted;
  }
  function drain() {
    // A drain or any subsequent command seals the current tail immediately.
    liveBatch = undefined;
    return queue;
  }
  function enqueue(operation) {
    const pending = drain().then(operation);
    queue = pending.catch(() => undefined); // Only the caller receives the failure.
    return pending;
  }
  function commit(change) {
    return withStorageLock(file,async()=>{
      await reload(true);
      const next=structuredClone(state);
      if(change(next)===false)return;
      next.revision+=1;const parsed=schema.parse(next);
      await writeFileAtomic(file,JSON.stringify(parsed,null,2)+'\n',{mode:0o600});
      state=parsed;persisted=true;
    });
  }
  const transact=change=>enqueue(()=>commit(change));
  function pruneExpired() {
    const cutoff=Date.now()-ERROR_RETENTION_MS;
    if(!state.entries.some(entry=>entry.time<cutoff))return;
    // A concurrent writer may have pruned or appended while we waited.
    return commit(next=>{
      const entries=next.entries.filter(entry=>entry.time>=cutoff);
      if(entries.length===next.entries.length)return false;
      next.entries=entries;
    });
  }
  try {
    const loaded=await initializeStore(file,legacyFile,schema,'错误收件箱',emptyInbox,requireLegacy);
    state=loaded.state;persisted=loaded.persisted;
    await pruneExpired();
  } catch (error) {
    if (!onUnavailable) throw error;
    onUnavailable(error);
  }
  function recordMany(inputs) {
    if (!inputs.length) return drain();
    return enqueue(() => {
      // Stop accepting observations before I/O, without closing a later batch.
      if (liveBatch?.inputs === inputs) liveBatch = undefined;
      return commit(next => mergeRecords(next, inputs));
    });
  }
  function record(input) {
    // Validate each observation before sharing a commit; report failures in order.
    let entry;
    try { entry = entrySchema.parse(input); }
    catch (error) { return enqueue(() => { throw error; }); }
    if (liveBatch && liveBatch.inputs.length < MAX_LIVE_BATCH) {
      liveBatch.inputs.push(entry);
      return liveBatch.pending;
    }
    const inputs = [entry];
    const pending = recordMany(inputs);
    liveBatch = {inputs, pending};
    return pending;
  }
  return {
    prune:()=>enqueue(async()=>{await reload();await pruneExpired();}),
    revision:()=>state.revision,
    refresh:()=>enqueue(()=>reload()),
    setIgnored(expectedRevision,key,sample) {
      return transact(next=>{
        if(expectedRevision!==next.visibilityRevision){const e=new Error('收件箱显示设置已被其他窗口修改，请刷新后重试');e.status=409;throw e;}
        const previous=next.ignored.find(item=>item.key===key);
        if(!sample&&!previous){const e=new Error('该类错误已恢复显示，请刷新');e.status=409;throw e;}
        next.ignored=next.ignored.filter(item=>item.key!==key);
        if(sample){
          if(errorFamilyKey(sample.provider,sample.model,sample.error)!==key)throw new Error('忽略特征不匹配');
          if(next.ignored.length>=MAX_IGNORED_FAMILIES){const e=new Error('最多忽略 500 类错误，请先恢复部分忽略项');e.status=400;throw e;}
          const latest=next.entries.filter(entry=>errorFamilyKey(entry.provider,entry.model,entry.error)===key).sort((a,b)=>b.time-a.time||b.seq-a.seq)[0];
          next.ignored.push({key,ignoredAt:previous?.ignoredAt??Date.now(),sample:latest&&latest.time>=sample.time?latest:sample});
        }
        next.visibilityRevision+=1;
      });
    },
    snapshot() {
      const cutoff = Date.now() - ERROR_RETENTION_MS;
      return structuredClone({...state,entries:state.entries.filter(entry=>entry.time>=cutoff)});
    },
    record,
    recordMany,
    drain
  };
}

export function errorFamilyKey(provider, model, error) {
  const {code,status,fingerprint}=error;
  return JSON.stringify([provider,model,code,
    status!==undefined||['SERVER','AUTH','TRANSPORT','TIMEOUT','RATE_LIMIT'].includes(code)?status??null:fingerprint]);
}
export function partitionErrorEntries(entries, rules, ignored) {
  const result={pending:[],configured:[],ignored:[]},keys=new Set(ignored.map(item=>item.key));
  for (const entry of entries) {
    const configured=matchedRule(rules,entry.error,entry.sessionId,entry.provider,entry.model);
    const hidden=keys.has(errorFamilyKey(entry.provider,entry.model,entry.error));
    if (configured) result.configured.push(entry);
    else if (!hidden) result.pending.push(entry);
    // Keep ignored families discoverable even after configuring their individual variants.
    if (hidden) result.ignored.push(entry);
  }
  return result;
}
// Display-only families never replace the exact fingerprints used by saved rules.
export function groupErrorFamilies(entries, sessionId) {
  return groupFamiliesFromGroups(groupErrors(entries, sessionId));
}

export function groupFamiliesFromGroups(groups) {
  const families = new Map();
  for (const group of groups) {
    const familyKey = errorFamilyKey(group.provider,group.model,group.error);
    let family = families.get(familyKey);
    if (!family) {
      family = {familyKey, provider:group.provider, model:group.model, error:group.error,
        variants:[], count:0, firstSeen:group.firstSeen, lastSeen:group.lastSeen};
      families.set(familyKey, family);
    }
    family.variants.push(group);
    family.count += group.count;
    family.firstSeen = Math.min(family.firstSeen, group.firstSeen);
    family.lastSeen = Math.max(family.lastSeen, group.lastSeen);
  }
  return [...families.values()].map(family => ({...family, id:family.variants[0].id,
    latest:family.variants[0].latest, variantCount:family.variants.length}));
}

export function groupErrors(entries, sessionId) {
  const groups = new Map(), seen = new Set();
  const sorted = [...entries].sort((a,b) => b.time-a.time || b.seq-a.seq);
  for (const entry of sorted) {
    if ((sessionId && entry.sessionId !== sessionId) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    let group = groups.get(entry.groupId);
    if (!group) {
      group = {id:entry.groupId, provider:entry.provider, model:entry.model, error:entry.error,
        count:0, firstSeen:entry.time, lastSeen:entry.time, latest:entry, occurrences:[]};
      groups.set(entry.groupId, group);
    }
    group.count += 1;
    group.firstSeen = Math.min(group.firstSeen, entry.time);
    if (group.occurrences.length < 10) group.occurrences.push(entry);
  }
  return [...groups.values()];
}
