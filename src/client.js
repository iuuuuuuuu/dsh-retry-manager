const React = require('react');
const h = React.createElement;
const { useState, useLayoutEffect, useEffect, useCallback, useRef, useId, useMemo } = React;
const API = new URL('api/dsh-retry-manager', document.baseURI).pathname;
const SOURCE = {session:'currentSession', model:'modelDefault', default:'globalDefault', provider:'providerDefault'};
const CSS = `
.drm-panel{font-family:inherit;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-primary);box-sizing:border-box}
.drm-panel *,.drm-select-menu *{box-sizing:border-box}.drm-panel h2{font-size:18px;line-height:1.4;margin:0 0 6px;font-weight:650}.drm-panel h3{font-size:14px;margin:0 0 4px;font-weight:600}.drm-panel p{margin:6px 0 12px}
.drm-heading,.drm-row,.drm-rule{display:flex;align-items:center;justify-content:space-between;gap:16px}.drm-heading{align-items:flex-start;margin-bottom:20px}.drm-muted,.drm-foot,.drm-model small{color:var(--dsw-alias-label-secondary)}.drm-foot{font-size:12px;margin-top:20px!important}.drm-tag{font-size:11px;border:1px solid var(--dsw-alias-border-l2);padding:3px 8px;border-radius:20px;white-space:nowrap}
.drm-note{padding:12px 14px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;margin:14px 0 18px}.drm-card{border:1px solid var(--dsw-alias-border-l2);padding:18px;border-radius:12px;margin:16px 0}
.drm-panel button,.drm-panel input{font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;min-height:36px;padding:6px 10px;max-width:100%}.drm-panel button{cursor:pointer;white-space:nowrap}.drm-panel button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}.drm-panel button:disabled,.drm-panel input:disabled{opacity:.5;cursor:not-allowed}.drm-panel input:focus-visible,.drm-panel button:focus-visible,.drm-select-search input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.drm-primary{background:var(--dsw-alias-label-primary)!important;color:var(--dsw-alias-bg-base)!important;border-color:transparent!important}
.drm-add{display:grid;grid-template-columns:minmax(130px,1fr) minmax(140px,1.3fr) 100px auto;align-items:end;gap:10px;border-top:1px solid var(--dsw-alias-border-l2);padding-top:16px;margin-top:16px}.drm-add label,.drm-add>.drm-field{display:flex;flex-direction:column;gap:6px;font-size:12px;min-width:0}.drm-add input{width:100%}.drm-rule{padding:10px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.drm-rule:last-child{border-bottom:0}.drm-model{min-width:0;overflow-wrap:anywhere}.drm-model strong,.drm-model small{display:block}.drm-model small{font-size:12px}.drm-empty{padding:12px 0;color:var(--dsw-alias-label-secondary)}.drm-error{color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);padding:10px;border-radius:8px}
.drm-select{display:inline-flex;min-width:0;max-width:100%}.drm-select-count{flex:none;min-width:150px}.drm-add .drm-select{display:flex;width:100%}.drm-panel .drm-select-trigger{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-width:0;text-align:left;transition:background 120ms,border-color 120ms}.drm-select-trigger[aria-expanded=true]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}.drm-select-label{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.drm-select-placeholder{color:var(--dsw-alias-label-secondary)}.drm-select-chevron{flex:none;color:var(--dsw-alias-label-secondary);transition:transform 120ms}.drm-select-trigger[aria-expanded=true] .drm-select-chevron{transform:rotate(180deg)}
.drm-select-menu{font-family:inherit;color:var(--dsw-alias-label-primary);min-width:min(240px,calc(100vw - 24px));max-width:min(420px,calc(100vw - 24px));max-height:min(380px,calc(100dvh - 32px))}.drm-select-menu>.drm-select-content{min-height:0}.drm-select-content{display:flex;flex-direction:column;min-height:0}.drm-select-search{display:flex;align-items:center;gap:8px;padding:8px 8px 10px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}.drm-select-search input{font:inherit;font-size:13px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:0;border-radius:8px;padding:7px 9px;width:100%;min-width:0;line-height:20px}.drm-select-search input::placeholder{color:var(--dsw-alias-label-secondary)}.drm-select-options{overflow-y:auto;min-height:0;max-height:min(260px,calc(100dvh - 180px));padding:4px 0;overscroll-behavior:contain}.drm-select-item{display:flex;flex-direction:column;gap:1px;min-width:0}.drm-select-item>span,.drm-select-item>small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.drm-select-item>small{font-size:11px;color:var(--dsw-alias-label-secondary)}.drm-select-summary{flex:none;padding:6px 8px 4px;border-top:1px solid var(--dsw-alias-border-l2);font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary)}.drm-select-empty{margin:0;padding:18px 10px;font-size:13px;color:var(--dsw-alias-label-secondary)}
.drm-trigger{-webkit-app-region:no-drag;font-family:inherit;font-size:12px;line-height:1.4;background:transparent;color:inherit;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:4px 8px;cursor:pointer;white-space:nowrap}.drm-trigger:hover{background:var(--dsw-alias-bg-layer-2)}.drm-session-modal{width:490px;max-width:calc(100vw - 32px)}.drm-session-body{min-width:0}
.drm-dialog,.drm-select-menu{box-sizing:border-box;white-space:normal;text-align:left;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);box-shadow:0 8px 28px color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent);-webkit-app-region:no-drag}
.drm-dialog{margin:auto;inset:0;padding:0;max-height:calc(100dvh - 48px);border-radius:14px;overflow:hidden}.drm-dialog[open]{display:flex;flex-direction:column}.drm-dialog::backdrop{background:color-mix(in srgb,var(--dsw-alias-label-primary) 24%,transparent)}
.drm-dialog-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px 8px;flex:none;font-size:16px}.drm-dialog-content{padding:8px 20px 20px;min-height:0;overflow:auto;overscroll-behavior:contain}.drm-dialog-header .drm-close{cursor:pointer;background:transparent;border:none;border-radius:8px;font-size:20px;line-height:1;color:var(--dsw-alias-label-secondary);padding:0;width:30px;min-height:30px}.drm-dialog-header .drm-close:hover{background:var(--dsw-alias-bg-layer-2)}
.drm-select-menu{position:fixed;inset:auto;margin:0;padding:6px;border-radius:12px;font-size:13px;line-height:1.5;overflow:hidden}.drm-select-menu:popover-open{display:flex;flex-direction:column}.drm-select-menu .drm-select-item{width:100%;padding:7px 10px;border-radius:6px;cursor:pointer;color:var(--dsw-alias-label-primary)}.drm-select-item[aria-selected=true]{font-weight:600;color:var(--dsw-alias-brand-primary)}.drm-select-item:hover,.drm-select-item[data-active=true]{background:var(--dsw-alias-bg-layer-2)}
@media(max-width:800px){.drm-add{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.drm-row{flex-wrap:wrap}.drm-card{padding:14px}}@media(max-width:420px){.drm-add{grid-template-columns:minmax(0,1fr)}.drm-rule{flex-wrap:wrap}.drm-rule .drm-select{width:100%}.drm-session-body>.drm-row{align-items:stretch;flex-direction:column}.drm-session-body .drm-select{width:100%}}

.drm-errors{margin-top:20px}.drm-error-toolbar{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin:12px 0}.drm-error-toolbar input{min-width:180px;flex:1}.drm-error-card{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:14px;margin:12px 0;min-width:0}.drm-error-card h4{font-size:13px;margin:0;overflow-wrap:anywhere}.drm-error-message{font:12px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--dsw-alias-bg-layer-1);padding:10px;border-radius:8px;margin:10px 0;max-height:150px;overflow:auto}.drm-error-meta{display:flex;gap:6px 12px;flex-wrap:wrap;color:var(--dsw-alias-label-secondary);font-size:12px;margin:7px 0}.drm-error-actions{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:8px;align-items:end}.drm-error-actions>.drm-field{display:flex;flex-direction:column;gap:5px;min-width:0;font-size:12px}.drm-error-actions .drm-select{width:100%}.drm-error-history{margin-top:10px;font-size:12px}.drm-error-history summary{cursor:pointer;color:var(--dsw-alias-label-secondary)}.drm-error-history ol{padding-left:20px}.drm-error-history li{margin:8px 0;overflow-wrap:anywhere}.drm-warning{padding:10px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;color:var(--dsw-alias-state-warn-primary)}.drm-confirm{width:520px;max-width:calc(100vw - 24px)}.drm-confirm-body{min-width:0}.drm-confirm-body button{margin:10px 8px 0 0}.drm-inbox-modal{width:780px;max-width:calc(100vw - 24px)}.drm-error-tabs{display:flex;flex-wrap:wrap;gap:8px;margin:4px 0 16px}.drm-error-tabs button[aria-pressed=true]{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-brand-primary)}
@media(max-width:640px){.drm-error-actions{grid-template-columns:minmax(0,1fr)}.drm-error-actions>button{width:100%}}
.drm-inbox-modal{max-height:calc(100dvh - max(24px,var(--dsh-frame-overlay-top,24px)) - 24px);max-height:min(900px,calc(100dvh - max(24px,var(--dsh-frame-overlay-top,24px)) - 24px))}.drm-inbox-content{min-height:0;flex:1 1 auto;overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable}.drm-inbox-list{max-height:min(600px,56dvh);overflow-y:auto;overscroll-behavior:contain;scrollbar-gutter:stable;padding:0 4px}.drm-inbox-list>:first-child{margin-top:0}.drm-inbox-content .drm-inbox-list{max-height:none;overflow:visible;padding:0}.drm-inbox-pages{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:12px 0;font-size:12px;color:var(--dsw-alias-label-secondary)}.drm-inbox-pages>div{display:flex;gap:8px}.drm-error-variant{display:flex;flex-direction:column;gap:6px;margin:10px 0;font-size:12px;min-width:0}.drm-error-variant>.drm-select{width:100%}.drm-inbox-content .drm-errors{margin-top:0}
.drm-settings{max-width:840px;margin:0 auto;container-type:inline-size;padding:4px 0 20px;min-width:0}
.drm-panel .drm-nav{display:flex;gap:16px;border-bottom:1px solid var(--dsw-alias-border-l2);margin:18px 0;overflow-x:auto}
.drm-panel .drm-nav button{border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;padding:6px 2px 10px;color:var(--dsw-alias-label-secondary)}
.drm-panel .drm-nav button[aria-pressed=true]{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-brand-primary);font-weight:600}
.drm-panel .drm-nav button:focus-visible{outline-offset:-2px}
.drm-defaults{margin:0;display:grid;gap:24px}.drm-setting-block{display:grid;gap:8px}.drm-setting-block label{display:inline-flex;gap:10px;align-items:center;min-width:0}
.drm-options,.drm-actionbar,.drm-setting-line,.drm-session-caption{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.drm-setting-line,.drm-session-caption,.drm-actionbar{justify-content:space-between}.drm-session-caption{margin-bottom:16px}.drm-session-caption .drm-model{flex:1 1 150px}
.drm-panel .drm-options button{border-radius:7px;min-height:32px;padding:4px 12px;font-variant-numeric:tabular-nums}
.drm-panel .drm-options [aria-pressed=true]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,transparent);font-weight:600}
.drm-setting-block .drm-number{width:92px;padding:4px 8px;min-height:32px;font-variant-numeric:tabular-nums}
.drm-panel .drm-help{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.65}.drm-panel .drm-feedback{font-size:12px;margin:4px 0;color:var(--dsw-alias-state-success-primary)}
.drm-actionbar{border-top:1px solid var(--dsw-alias-border-l2);padding-top:14px}.drm-actionbar>div{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.drm-panel .drm-model-filter{width:100%;margin:10px 0}.drm-model-count,.drm-current{font-size:12px;border-radius:6px;padding:3px 8px;background:var(--dsw-alias-bg-layer-2);font-variant-numeric:tabular-nums}
.drm-current{color:var(--dsw-alias-brand-primary);font-weight:600}.drm-current[data-off=true]{color:var(--dsw-alias-label-secondary)}
.drm-panel .drm-running{padding:12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);margin-bottom:14px}.drm-running progress{display:block;width:100%;height:6px;accent-color:var(--dsw-alias-brand-primary);margin:8px 0}
.drm-trigger[data-running=true]{color:var(--dsw-alias-brand-primary);border-color:currentColor}.drm-trigger:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}.drm-panel .drm-danger{color:var(--dsw-alias-state-error-primary)}
.drm-session-body .drm-options{margin:8px 0 12px}.drm-session-body .drm-actionbar{margin-top:16px}.drm-panel .drm-field .drm-select{width:100%}.drm-add .drm-select-trigger{min-width:0}
.drm-panel .drm-nav-count{margin-inline-start:5px;font-variant-numeric:tabular-nums}.drm-panel .drm-add{margin-bottom:12px}.drm-panel .drm-caption{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.drm-panel .drm-settings-heading{margin:0}.drm-panel .drm-model-list{max-height:320px;overflow:auto;overscroll-behavior:contain}.drm-panel .drm-row>.drm-model{flex:1}.drm-panel [hidden]{display:none!important}
.drm-filters{display:grid;gap:8px;margin:12px 0}.drm-filter-line{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
.drm-filter-line>.drm-options{flex:1 1 320px;gap:6px}.drm-panel .drm-filters button{font-size:12px;min-height:32px;padding:4px 10px}
.drm-filters .drm-setting-line{font-variant-numeric:tabular-nums}.drm-filters .drm-setting-line button{background:transparent}
@container(max-width:590px){.drm-add{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.drm-error-actions{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}.drm-rule{flex-wrap:wrap}}
@container(max-width:390px){.drm-add,.drm-error-actions{grid-template-columns:minmax(0,1fr)}.drm-panel .drm-nav{gap:10px}.drm-panel .drm-options button{padding-inline:9px}.drm-rule .drm-select{width:100%}}
.drm-panel .drm-edit-saved{display:grid;gap:10px;margin:12px 0}.drm-edit-saved .drm-field{display:grid;gap:5px;min-width:0}
.drm-panel .drm-keep-source{display:flex;align-items:center;gap:8px}.drm-panel .drm-keep-source input{margin:0;min-height:0;width:16px;height:16px;accent-color:var(--dsw-alias-brand-primary)}
.drm-saved-rule .drm-error-history li,.drm-error-card>.drm-muted,.drm-confirm-body p{overflow-wrap:anywhere}.drm-panel .drm-saved-rule>.drm-help{margin-top:8px}
.drm-panel .drm-error-actions>button{align-self:end}.drm-panel .drm-error-actions .drm-field{min-width:0}
@container(max-width:590px){.drm-panel .drm-error-actions>button{grid-column:1/-1;width:100%}}
@media(prefers-reduced-motion:reduce){.drm-select-chevron,.drm-select-trigger{transition:none}}
`;

async function api(query = '', body, signal) {
  const res = await fetch(API + query, {method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
    headers: body ? {'content-type': 'application/json'} : undefined, body: body ? JSON.stringify(body) : undefined, signal});
  if (res.status === 204) return null;
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || '请求失败（' + res.status + '）'), {status:res.status});
  return data;
}

// Share saved changes with other mounted views, without sending configuration through events.
const changed = new EventTarget();
function useRetryView(query, interval, scope, mode) {
  const [data, setData] = useState(null);
  const [readError, setReadError] = useState('');
  const [busy, setBusy] = useState(false);
  const watcher = useRef(null);
  const writing = useRef(false);
  const cursor = useRef(null);
  const accept = useCallback(next => {
    setReadError('');
    if (!next) return;
    cursor.current = next.cursor;
    setData(prev => mode === 'session' && sync.sameSession(prev, next) ? prev : next);
  }, [mode]);
  const refresh = useCallback(() => watcher.current?.refresh(), []);
  useEffect(() => {
    const watch = sync.watch({page:document, interval, suspended:writing.current,
      read:signal => api(query + (cursor.current ? '&cursor='+encodeURIComponent(cursor.current) : ''), undefined, signal),
      accept, reject:err => setReadError(err.message)});
    watcher.current = watch;
    // The revision is shared across all sessions, models and rules.
    const update = event => { if (event.detail !== watcher) refresh(); };
    changed.addEventListener('saved', update);
    return () => {
      changed.removeEventListener('saved', update);
      watch.close(); watcher.current = null;
    };
  }, [query, interval, scope, mode, accept, refresh]);
  const submit = async body => {
    if (writing.current) throw new Error('正在保存，请稍后再试');
    writing.current = true; setBusy(true);
    watcher.current?.suspend();
    try {
      const next = await api(query, body);
      accept(next);
      if (!['sync-errors','cancel','ignore-error','restore-error'].includes(body.op)) {
        changed.dispatchEvent(new CustomEvent('saved', {detail:watcher}));
      }
    } catch (err) {
      if (err.status === 409) refresh();
      throw err;
    } finally {
      writing.current = false; setBusy(false); watcher.current?.resume();
    }
  };
  return {data, readError, busy, submit, refresh};
}
function useData(sessionId, running, scope) {
  const query = sessionId ? '?compact=1&session=' + encodeURIComponent(sessionId) : '';
  const {data, readError, busy, submit, refresh} = useRetryView(query, sync.sessionInterval(running), scope, sessionId ? 'session' : 'settings');
  const [feedback, setFeedback] = useState({});
  const active = data?.session?.active;
  useLayoutEffect(() => {
    if (feedback.saved?.cancel) setFeedback(previous => sync.retryFeedback(previous, active));
  }, [active, feedback.saved?.cancel]);
  const save = async body => {
    setFeedback({});
    try {
      await submit(body.op === 'cancel' ? body : {...body, revision:data.revision});
      const notices = {cancel:true, session:true, default:'全局默认已保存',
        model:body.maxRetries === null ? '已移除模型规则' : '模型规则已保存'};
      setFeedback({saved:{[body.op]:notices[body.op]}});
      return true;
    } catch (err) { setFeedback({error:err.message}); return false; }
  };
  function reload(manual) {
    setFeedback(previous => sync.refreshFeedback(previous, manual));
    refresh();
  }
  return {data, busy, save, saved:feedback.saved ?? {}, error:feedback.error || readError,
    refresh:() => reload(true), reopen:() => reload(false)};
}
function ErrorText({text}) { return text ? h('p', {className: 'drm-error', role: 'alert'}, text) : null; }
// Keep dialogs inside the owning slot; the browser manages focus and the top layer.
function Modal({open, onClose, title, closeLabel, className, contentClassName = '', children}) {
  const ref = useRef(null);
  const titleId = useId();
  useLayoutEffect(() => {
    if (!open) return;
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, [open]);
  return h('dialog', {ref, className:'drm-dialog '+className, 'aria-labelledby':titleId,
    onCancel:event => { event.stopPropagation(); event.preventDefault(); onClose(); },
    onKeyDown:event => event.stopPropagation(),
    onClick:event => { if (event.target === event.currentTarget) onClose(); }},
    h('div', {className:'drm-dialog-header'}, h('strong', {id:titleId}, title),
      h('button', {type:'button', className:'drm-close', 'aria-label':closeLabel, onClick:onClose}, '×')),
    h('div', {className:'drm-dialog-content '+contentClassName}, open ? children : null));
}

function SearchableSelect({value, revision, options, onChange, disabled, label, placeholder, allowCustom = false, count = false, t}) {
  const [open, setOpen] = useState(false);
  const [intent, setIntent] = useState(null);
  const searchRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const listRef = useRef(null);
  const restoreAfterSelection = useRef(false);
  const id = useId();
  const current = options.find(option => option.value === value);
  const triggerLabel = t && current ? label+' · '+(current.shortLabel ?? current.label) : label;
  const initial = value === '' || value == null ? options[0]?.value : value;
  const query = intent?.query ?? '';
  function matching(text) {
    const words = text.toLocaleLowerCase().split(/\s+/);
    return option => {
      const name = (option.label + ' ' + option.value).toLocaleLowerCase();
      return words.every(word => name.includes(word));
    };
  }
  const trimmed = query.trim();
  const matches = trimmed ? options.filter(matching(trimmed)) : options;
  const custom = allowCustom && trimmed && !options.some(option => option.value === trimmed);
  if (custom) matches.push({value:trimmed, label:'使用自定义 ID'});
  const {index, stale, move} = sync.menuSelection(matches, intent, value, revision);
  const position = useCallback(() => {
    const rect = triggerRef.current.getBoundingClientRect();
    const menu = menuRef.current;
    const win = menu.ownerDocument.defaultView;
    const above = win.innerHeight - rect.bottom < 400 && rect.top > win.innerHeight - rect.bottom;
    const room = above ? rect.top : win.innerHeight - rect.bottom;
    const width = Math.min(420, win.innerWidth - 24, Math.max(280, rect.width));
    menu.style.width = width+'px';
    menu.style.maxHeight = Math.max(0, Math.min(380, room - 16))+'px';
    menu.style.left = Math.max(12, Math.min(rect.left, win.innerWidth - width - 12))+'px';
    menu.style.top = above ? 'auto' : (rect.bottom + 4)+'px';
    menu.style.bottom = above ? (win.innerHeight - rect.top + 4)+'px' : 'auto';
  }, []);
  useLayoutEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    if (disabled || stale) { menu.hidePopover(); return; }
    const win = menu.ownerDocument.defaultView;
    position();
    searchRef.current.focus({preventScroll:true});
    const moved = event => { if (event.target.contains?.(triggerRef.current)) position(); };
    menu.ownerDocument.addEventListener('scroll', moved, true);
    win.addEventListener('resize', position);
    return () => { menu.ownerDocument.removeEventListener('scroll', moved, true); win.removeEventListener('resize', position); };
  }, [open, disabled, stale, position]);
  useLayoutEffect(() => {
    if (open && index >= 0) listRef.current.children[index]?.scrollIntoView({block:'nearest'});
  }, [open, index, query]);
  useEffect(() => {
    if (!open && !disabled && restoreAfterSelection.current) {
      restoreAfterSelection.current = false;
      triggerRef.current?.focus({preventScroll:true});
    }
  }, [open, disabled]);
  const choose = selected => {
    if (!open || disabled || stale) return;
    restoreAfterSelection.current = true;
    menuRef.current.hidePopover();
    triggerRef.current?.focus({preventScroll:true});
    if (selected !== value) onChange(selected);
  };
  const keyDown = event => {
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Tab') { menuRef.current.hidePopover(); return; }
    if (!['ArrowDown','ArrowUp','Enter'].includes(event.key)) return;
    event.preventDefault();
    if (disabled || stale || !matches.length) return;
    if (event.key === 'Enter') {
      if (index >= 0) choose(matches[index].value);
    } else setIntent({...intent, active:move(event.key === 'ArrowDown' ? 1 : -1)});
  };
  return h('div', {className:'drm-select' + (count ? ' drm-select-count' : '')},
    h('button', {ref:triggerRef, type:'button', className:'drm-select-trigger', disabled, 'aria-label':triggerLabel, 'aria-haspopup':'listbox', 'aria-expanded':open,
      title:current?.label || value || placeholder, popoverTarget:id+'-menu'},
      h('span', {className:'drm-select-label' + (!current && !value ? ' drm-select-placeholder' : '')}, current?.label || value || placeholder),
      h('span', {className:'drm-select-chevron', 'aria-hidden':true}, '▾')),
    h('div', {ref:menuRef, id:id+'-menu', popover:'auto', className:'drm-select-menu',
      onBeforeToggle:event => { if (event.nativeEvent.newState === 'open') {
        setIntent({value, revision, query:'', active:initial}); position();
      } },
      onToggle:event => {
        const shown = event.nativeEvent.newState === 'open';
        setOpen(shown);
        if (!shown) setIntent(null);
      }},
    h('div', {className:'drm-select-content'},
      h('div', {className:'drm-select-search'},
        h('input', {ref:searchRef, role:'combobox', 'aria-label':t?t('filterField',{field:label}):label+'筛选', 'aria-controls':id, autoComplete:'off',
          'aria-expanded':open, 'aria-autocomplete':'list', 'aria-activedescendant':index<0 ? undefined : id+'-'+index,
          placeholder:t ? t('filterHint') : allowCustom ? '筛选名称 / ID，或输入自定义 ID' : '输入关键词筛选', value:query, maxLength:allowCustom ? 240 : 80,
          onChange:event => {
            const query = event.target.value, text = query.trim();
            const active = text ? options.find(matching(text))?.value ?? (allowCustom ? text : undefined) : initial;
            setIntent({...intent, query, active});
          }, onKeyDown:keyDown})),
      h('div', {id, ref:listRef, role:'listbox', className:'drm-select-options', 'aria-label':t?t('fieldChoices',{field:label}):label+'候选项'},
        open && matches.map((option,i) => h('div', {key:option.value, role:'option', id:id+'-'+i, 'aria-selected':option.value===value,
          'data-active':index===i, className:'drm-select-item', title:option.shortLabel ?? option.label+' · '+option.value,
          onMouseDown:event => event.preventDefault(), onClick:() => choose(option.value)},
          h('span', null, option.label), option.label!==option.value && allowCustom ? h('small', null, option.value) : null)),
        !matches.length ? h('p', {className:'drm-select-empty', role:'status'}, t ? t('none') : options.length ? '没有匹配项，换个关键词试试' : '目录暂无候选项，可输入自定义 ID') : null),
      h('div', {className:'drm-select-summary', role:'status', 'aria-live':'polite'}, t ? t('matchesHint',{count:matches.length}) :
        '匹配 '+(matches.length - (custom ? 1 : 0))+' 项'+(allowCustom ? ' · 支持手动填写 ID' : ' · ↑↓ 选择，Enter 确认')))));
}
const COUNT_CHOICES = [[null,'继承'],[0,'关闭'],[1,'1 次'],[3,'3 次'],[5,'5 次'],[10,'10 次']];
const RETRY_OPTIONS = Array.from({length:101}, (_,n)=>({value:String(n),label:n===0?'关闭重试（0 次）':n+' 次重试'}));
function Choices({choices, label, value, disabled, onChange}) {
  return h('div',{className:'drm-options', role:'group','aria-label':label},
    ...choices.map(([n,text]) => h('button',{type:'button', key:String(n), disabled, 'aria-pressed':n===value,
      onClick:()=>{ if(n!==value) onChange(n); }},text)));
}
function RetrySelect({value, revision, onChange, disabled, label, inherit = '继承上级设置', t}) {
  const options = useMemo(()=>[{value:'inherit', label:inherit}, ...(!t ? RETRY_OPTIONS : RETRY_OPTIONS.map(({value})=>
    ({value,label:value==='0'?t('zeroOption'):t('retryCount',{count:value})})))], [inherit,t]);
  return h(SearchableSelect, {t,value:value===null ? 'inherit' : String(value), revision, options, disabled, label, count:true,
    onChange:selected => onChange(selected==='inherit' ? null : Number(selected))});
}

function GlobalRetryInput({value, intervalValue, disabled, onSave, saved}) {
  const [edit, setEdit] = useState(null);
  const base = {value, intervalValue,
    draft:value === null ? null : String(value), seconds:intervalValue === null ? null : String(intervalValue/1000)};
  const {draft, seconds} = edit ?? base;
  const maxRetries = draft === null ? null : draft === '' ? NaN : Number(draft);
  const interval = seconds === null ? null : seconds === '' ? NaN : Math.round(Number(seconds)*1000);
  const changed = maxRetries !== value || interval !== intervalValue;
  const conflict = changed && edit && (edit.value !== value || edit.intervalValue !== intervalValue);
  function change(patch) {
    const next = {...(edit ?? base), ...patch};
    setEdit(next.draft === base.draft && next.seconds === base.seconds ? null : next);
  }
  return h('form',{className:'drm-defaults',onSubmit:async event=>{
    event.preventDefault();
    if (!changed || disabled || conflict || !event.currentTarget.reportValidity()) return;
    if (await onSave(maxRetries, interval)) setEdit(null);
  }},
    h('div',{className:'drm-setting-block'},
      h('div',{className:'drm-setting-line'}, h('h3',null,'默认重试次数'),
        h('span',{className:'drm-caption'},'0–100 次')),
      h(Choices,{label:'常用重试次数', choices:COUNT_CHOICES, value:maxRetries, disabled, onChange:n=>change({draft:n===null?null:String(n)})}),
      h('label',null,'自定义次数',h('input',{className:'drm-number',type:'number', min:0,max:100,step:1,required:draft!==null,disabled,
        'aria-label':'全局重试次数',placeholder:'继承',value:draft??'',onChange:e=>change({draft:e.target.value})})),
      h('p',{className:'drm-help'},'继承使用提供商设置。选择 3 次，表示首次失败后最多再请求 3 次。')),
    h('div',{className:'drm-setting-block'},
      h('div',{className:'drm-setting-line'},h('h3',null,'重试间隔'),h('span',{className:'drm-caption'},'适用于所有模型和对话')),
      h(Choices,{label:'常用重试间隔',choices:[[null,'继承'],[1000,'1 秒'],[3000,'3 秒'],[5000,'5 秒'],[10000,'10 秒']],value:interval,disabled,
        onChange:n=>change({seconds:n===null?null:String(n/1000)})}),
      h('label',null,'固定间隔（秒）', h('input',{className:'drm-number', type:'number',min:0.1,max:3600,step:0.1,required:seconds!==null,disabled,
        'aria-label':'全局重试间隔（秒）',placeholder:'继承',value:seconds??'',onChange:e=>change({seconds:e.target.value})})),
      h('p',{className:'drm-help'},'可填 0.1–3600 秒。若服务端要求等待更久，将停止本次重试。')),
    conflict && h('div',{className:'drm-error',role:'alert'},
      h('p',null,'全局默认已在别处更新为 '+(value===null?'继承次数':value+' 次')+'、'+(intervalValue===null?'继承间隔':intervalValue/1000+' 秒')+'。你的修改尚未保存。'),
      h('button',{type:'button',disabled,onClick:()=>setEdit(null)},'使用最新设置'),
      h('button',{type:'button',disabled,onClick:()=>setEdit({...base,draft,seconds})},'保留我的输入')),
    h('div',{className:'drm-actionbar'},
      h('span',{role:'status',className:changed?'drm-caption':'drm-feedback'},disabled?'正在保存…':changed?'有未保存的修改':saved||'当前设置已生效'),
      h('div',null, changed && !conflict && h('button',{type:'button',disabled,onClick:()=>setEdit(null)},'撤销修改'),
        h('button',{type:'submit',className:'drm-primary',disabled:disabled||!changed||!!conflict},'保存全局默认'))));
}

function useCatalog(query) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!query) return;
    const ctrl = new AbortController();
    api(query, undefined, ctrl.signal).then(value => {
      if (!ctrl.signal.aborted) setResult({query,value});
    }).catch(error => {
      if (!ctrl.signal.aborted) setResult({query,error:error.message});
    });
    return () => ctrl.abort();
  }, [query]);
  return query && result?.query === query ? result : null;
}

function ModelRules({models, revision, busy, save, visible}) {
  const [provider, setProvider] = useState('');
  const [model, setModel] = useState('');
  const [draft, setDraft] = useState(null);
  const [filter, setFilter] = useState('');
  const providers = useCatalog(visible ? '?catalog=providers' : null);
  const catalog = useCatalog(visible && provider ? '?catalog=1&provider=' + encodeURIComponent(provider) : null);
  const providerOptions = useMemo(() => (providers?.value?.providers ?? []).map(p=>({value:p.id,label:p.name || p.id})), [providers]);
  const modelOptions = useMemo(() => (catalog?.value?.catalog ?? []).map(m=>({value:m.model,label:m.name || m.model})), [catalog]);
  const words = filter.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? models.filter(rule => words.every(word => (rule.provider+' '+rule.model).toLocaleLowerCase().includes(word))) : models;
  const existing = models.find(rule => rule.provider === provider && rule.model === model);
  const current = existing?.maxRetries;
  const {amount, conflict, canSave} = sync.modelDraft(current, draft);
  function selectModel(id) { setModel(id); setDraft(null); }
  async function submit(event) {
    event.preventDefault();
    if (!provider || !model || !canSave || !event.currentTarget.reportValidity() || busy) return;
    if (await save({op:'model',provider,model,maxRetries:Number(amount)})) { selectModel(''); setFilter(''); }
  }
  return h('div',null,
    h('h3',null,'按模型设置'),
    h('p',{className:'drm-help'},'同名模型按提供商区分。目录中没有的 ID 可以直接输入。'),
    h('form',{className:'drm-add',onSubmit:submit},
      h('div',{className:'drm-field'},'提供商',h(SearchableSelect,{label:'提供商 ID',value:provider,options:providerOptions,allowCustom:true,
        placeholder:providers?'选择或输入提供商':'正在加载…',disabled:busy,onChange:id=>{setProvider(id); selectModel('');}})),
      h('div',{className:'drm-field'},'模型',h(SearchableSelect,{label:'模型 ID',value:model,options:modelOptions,allowCustom:true,
        placeholder:!provider?'先选择提供商':catalog?'选择或输入模型':'正在加载…',disabled:busy||!provider,onChange:selectModel})),
      h('label',null,'重试次数',h('input',{type:'number','aria-label':'新增模型重试次数',min:0,max:100,step:1,required:true,disabled:busy||!model,value:amount,
        onChange:e=>setDraft(e.target.value===String(current??3)?null:{base:draft ? draft.base : current,amount:e.target.value})})),
      h('button',{className:'drm-primary',type:'submit',disabled:busy||!provider||!model||!canSave},existing?'更新规则':'添加规则')),
    conflict && h('div',{className:'drm-error',role:'alert'},
      h('p',null,'该模型的规则已'+(existing?'更新为 '+current+' 次':'被移除')+'，你的修改尚未保存。'),
      h('button',{type:'button',disabled:busy,onClick:()=>setDraft(null)},'使用最新设置'),
      h('button',{type:'button',disabled:busy,onClick:()=>setDraft({base:current,amount})},'保留我的输入')),
    (providers?.error || catalog?.error) && h('p',{role:'status',className:'drm-help'},'目录加载失败，仍可手动输入 ID。'),
    h('div',{className:'drm-setting-line'},h('h3',null,'已配置模型'),h('span',{className:'drm-model-count'},shown.length+' / '+models.length)),
    (models.length>4 || filter) && h('input',{type:'search',className:'drm-model-filter','aria-label':'筛选已配置模型',
      value:filter,placeholder:'搜索模型或提供商 ID',onChange:e=>setFilter(e.target.value)}),
    !shown.length ? h('p',{className:'drm-empty'},filter?'没有匹配的模型规则。':'暂无规则，模型使用全局默认。') :
    h('div',{className:'drm-model-list'},shown.map(rule=>h('div',{className:'drm-rule',key:JSON.stringify([rule.provider,rule.model])},
      h('div',{className:'drm-model'},h('strong',null,rule.model),h('small',null,rule.provider)),
      h(RetrySelect,{label:rule.provider+'/'+rule.model+' 重试次数',value:rule.maxRetries,revision,disabled:busy,inherit:'移除规则，继承上级',
        onChange:maxRetries=>save({op:'model',provider:rule.provider,model:rule.model,maxRetries})})))));
}

function SettingsCard({t}) {
  const [tab, setTab] = useState('defaults');
  const {data, error, busy, save, saved, refresh} = useData();
  const [modelsSeen,setModelsSeen] = useState(false);
  const tabs = [['defaults',t('globalDefault')], ['models',t('modelRules')], ['errors',t('inbox')]];
  return h('section', {className:'drm-panel drm-settings', 'data-testid':'retry-settings'},
    h('style', null, CSS),
    h('div',{className:'drm-setting-line'},h('h2',{className:'drm-settings-heading'},t('requestHeading')),
      h('button',{type:'button',disabled:busy,onClick:refresh},'刷新配置')),
    h('p',{className:'drm-help'},'优先使用当前对话的设置，其次是模型规则、全局默认和提供商设置。'),
    h('nav',{className:'drm-nav','aria-label':t('retrySettings')},tabs.map(([key,label])=>
      h('button',{key,type:'button','aria-pressed':tab===key,onClick:()=>{setTab(key);if(key==='models')setModelsSeen(true);}},
        label,key==='models' && data && h('span',{className:'drm-nav-count'},data.models.length)))),
    h(ErrorText,{text:error}),
    !data && !error && h('p',{role:'status'},'正在读取配置…'),
    data && h('div',{hidden:tab!=='defaults'},h(GlobalRetryInput,{
      value:data.defaultMaxRetries, intervalValue:data.retryIntervalMs, disabled:busy, saved:saved.default,
      onSave:(maxRetries,retryIntervalMs)=>save({op:'default',maxRetries,retryIntervalMs})})),
    data && modelsSeen && h('div',{hidden:tab!=='models'},
      h('div',{className:'drm-feedback',role:'status'},busy?'正在保存…':saved.model),
      h(ModelRules,{models:data.models,revision:data.revision,busy,save,visible:tab==='models'})),
    tab==='errors' && h(ErrorInbox,{t}),
    h('p',{className:'drm-foot'},'仅重试失败的模型步骤，不重复执行工具。每次请求可能产生费用，已开始的重试沿用原设置。'));
}
const ERROR_OUTCOME = {observed:'已观察', scheduled:'已安排重试', retrying:'已发起下一次请求', terminal:'本轮终止'};
function ruleWarnings(t,group,scope,session) {
  const notes = sync.ruleWarnings(group,scope,session);
  return notes.length ? h('p',{className:'drm-muted'},notes.map(args=>t(...args)).join(' ')) : null;
}
function ErrorRuleEditor({group, editor, draft, setDraft, sessionId, busy, onSave, onConfirm, t}) {
  const {session:targetSession, saved} = editor;
  const scope = draft?.scope ?? editor.scope;
  const action = draft?.action ?? saved[scope] ?? '';
  const selectScope = next => setDraft(next, saved[next] || '');
  const setAction = next => setDraft(scope, next);
  const scopeLabels = {session:sessionId?'currentSession':'recordSession',model:'modelScope',global:'global'};
  const scopes = editor.scopes.map(value=>({value,label:t(scopeLabels[value])}));
  const actions = ['keep','allow','deny'].map(value=>({value,label:t(value)}));
  const ref = sync.errorLabels(group.error).short;
  const usesTemplate = editor.usesTemplate(scope);
  const locked = !editor.canAllowFor(scope);
  const blocked = busy || !draft || !editor.canSave(scope,action) || (action === 'allow' && locked);
  return h(React.Fragment,null,scope==='session'&&!sessionId?h('p',{className:'drm-muted'},t('sessionTarget',{id:targetSession})):null,
    !editor.scopes.includes('model') && h('p',{className:'drm-help'},t('missingRoute')),
    locked ? h('p',{className:'drm-muted'},t(group.protected?'protectedError':'notRequest')) : ruleWarnings(t,group,scope,targetSession),
    (usesTemplate || !locked && group.requiresConfirmation) && h('p',{className:'drm-warning'},t(usesTemplate?'quotaHint':'risk')),
    sessionId && scope!=='session' && h('p',{className:'drm-help'},t('sharedScope')),
    action==='keep' && h('p',{className:'drm-help'},t('keepHelp')),
    h('form',{className:'drm-error-actions',onSubmit:event=>{
    event.preventDefault();
    if (blocked) return;
    const input={op:'error-rule',errorId:group.id,scope,action,sessionId:targetSession,revision:draft.revision};
    if(action==='allow' && (group.requiresConfirmation || scope==='global'))onConfirm({input,group,usesTemplate,previousAction:saved[scope]});else onSave(input);
  }},
    h('div',{className:'drm-field'},t('scope'),h(SearchableSelect,{t,label:t('scope')+' · '+ref,value:scope,options:scopes,onChange:selectScope,disabled:busy})),
    h('div',{className:'drm-field'},t('action'),h(SearchableSelect,{t,label:t('action')+' · '+ref,value:action,placeholder:t('chooseAction'),
      options:actions.filter(x=>x.value===saved[scope] || (group.protected ? x.value==='keep' : !locked || x.value!=='allow')),onChange:setAction,disabled:busy})),
    h('button',{type:'submit',className:'drm-primary',disabled:blocked,'aria-label':t('saveRule')+' · '+ref},t('saveRule'))),
    !action && h('p',{className:'drm-help'},t('selectAction')));
}
const INBOX_PAGE_SIZE = 5;
function InboxPages({page, total, onChange, busy}) {
  const pages = Math.max(1, Math.ceil(total / INBOX_PAGE_SIZE));
  return h('nav',{className:'drm-inbox-pages','aria-label':'收件箱分页'},
    h('span',{role:'status','data-testid':'retry-inbox-page'},'共 '+total+' 项 · 第 '+(page+1)+' / '+pages+' 页 · 每页 '+INBOX_PAGE_SIZE+' 项'),
    h('div',null,h('button',{type:'button',disabled:busy||page===0,onClick:()=>onChange(page-1)},'上一页'),
      h('button',{type:'button',disabled:busy||page>=pages-1,onClick:()=>onChange(page+1)},'下一页')));
}
function ErrorFamilyCard({family,sessionId,busy,onSave,onConfirm,view,rules,ruleInfo,revision,drafts,changeDraft,t}) {
  const key = view + family.familyKey, selected = drafts.get(key);
  // A text filter may hide the selected variant. Only edit a visible one.
  const group = family.variants.find(item=>item.id===selected?.id) || family.variants[0];
  const {title} = sync.errorLabels(group.error);
  const editor = sync.ruleEditor(group,rules,sessionId,view,ruleInfo);
  const draft = drafts.get(view + group.id);
  const setSelected = id => {
    const item = family.variants.find(item=>item.id===id);
    if (item) changeDraft(key,{id,session:sessionId || item.latest.sessionId});
  };
  const setDraft = (scope, action) => {
    if (selected?.id !== group.id) setSelected(group.id);
    changeDraft(view + group.id,{key:editor.key,scope,action});
  };
  return h('article',{className:'drm-error-card','data-error-code':group.error.code,'data-error-status':group.error.status,'data-testid':'retry-error-group'},
    h('h4',null,title),
    h('div',{className:'drm-error-meta'},h('span',null,family.provider+' / '+family.model),
      h('span',null,family.summaryOnly?'已保留摘要':'出现 '+family.count+' 次'),h('span',null,family.variants.length+' 种具体错误'),h('span',null,new Date(family.lastSeen).toLocaleString())),
    view==='pending'?h('div',{className:'drm-row'},h('small',{className:'drm-muted'},t('ignoreHelp')),
      h('button',{type:'button',disabled:busy,'aria-label':t('ignoreFamily')+' · '+title,
        onClick:()=>onSave({op:'ignore-error',errorId:group.id,sessionId:sessionId||group.latest.sessionId})},t('ignoreFamily'))):null,
    view==='ignored'?h('div',{className:'drm-row'},h('small',{className:'drm-muted'},t('restoreHelp'),family.summaryOnly?' '+t('summaryHelp'):''),
      h('button',{type:'button',disabled:busy,'aria-label':t('stopIgnoring')+' · '+title,
        onClick:()=>onSave({op:'restore-error',familyKey:family.familyKey,sessionId})},t('stopIgnoring'))):null,
    family.variants.length>1?h('div',{className:'drm-error-variant'},t('variantHelp'),
      h(SearchableSelect,{t,label:t('chooseError'),value:group.id,revision,disabled:busy,onChange:setSelected,
        options:family.variants.map(item=>({value:item.id,shortLabel:sync.errorLabels(item.error).short,label:item.error.message+' · '+t('times',{count:item.count})}))})):null,
    h('pre',{className:'drm-error-message'},group.error.message),
    h('p',{className:'drm-muted'},t('recordPolicy')+' · '+
      (group.current.source==='original'?t('keep'):t(group.current.action)+' · '+t(group.current.source)) +
      (group.providerAvailable===false ? '' : ' · '+t(...sync.retryDecisionLabel(group.current)))),
    editor.unconfirmed && h('p',{className:'drm-warning'},t('unconfirmed')),
    h(ErrorRuleEditor,{key:editor.key+revision,editor,group,sessionId,busy,onSave,onConfirm,t,setDraft,
      draft:draft?.key===editor.key && draft.revision===revision ? draft : null}),
    h('details',{className:'drm-error-history',key:'history:'+group.id},h('summary',null,'选中特征 '+group.count+' 次 · 最近 '+group.occurrences.length+' 次请求记录'),
      h('ol',null,...group.occurrences.map(entry=>h('li',{key:entry.id},new Date(entry.time).toLocaleString()+' · '+entry.sessionId+' · 第 '+entry.turn+' 轮 / 第 '+entry.step+' 步 · 事件 #'+entry.seq+' · '+ERROR_OUTCOME[entry.outcome],
        entry.decision?h('div',{className:'drm-muted'},t('ruleAtFailure',{action:t(entry.decision.action)})+' · '+t(...sync.retryDecisionLabel(entry.decision))):null)))));
}

function SavedRuleCard({rule, info, rules, revision, draft, setDraft, busy, onSave, onConfirm, t}) {
  const close=()=>setDraft(null);
  const edit=sync.savedEditor(rule,info,rules,draft,revision);
  const stale=edit.conflict || edit.missingTarget;
  const disabled=busy || !edit.canSave;
  const error=sync.errorLabels(rule.error);
  const optionId=(scope,target)=>JSON.stringify([scope,target]);
  const submit=async event=>{
    event.preventDefault();
    if (disabled) return;
    const input={...edit.input,revision:draft.revision};
    if (edit.confirm) {
      onConfirm({input,group:rule,usesTemplate:edit.usesTemplate,onDone:close});
    } else if (await onSave(input)) close();
  };
  return h('article',{className:'drm-error-card drm-saved-rule','data-testid':'retry-saved-rule'},
    h('div',{className:'drm-setting-line'},
      h('h4',null,t(rule.action)+' · '+t(rule.scope)),
      h('span',{className:'drm-caption'},t('detailUpdate',{time:new Date(rule.updatedAt).toLocaleString()}))),
    h('div',{className:'drm-model'},t(...sync.ruleTargetLabel(rule))),
    h('pre',{className:'drm-error-message'},error.detail),
    edit.unconfirmed && h('p',{className:'drm-warning'},t('unconfirmed')),
    edit.usesTemplate && h('p',{className:'drm-help'},t('quotaHint')),
    !draft ? h('div',{className:'drm-setting-line'},
      h('button',{type:'button',disabled:busy,'aria-label':t('edit')+' · '+error.short,
        onClick:()=>setDraft({revision,scope:rule.scope,target:rule.target,action:rule.action,copy:false})},t('edit')),
      h('button',{type:'button',disabled:busy,'aria-label':t('removeRule',{scope:t(rule.scope)})+' · '+error.short,
        onClick:()=>onConfirm({group:rule,hasHistory:info.count>0,usesTemplate:edit.usesTemplate,input:{op:'remove-error-rule',ruleId:rule.id,revision}})},
        t('removeRule',{scope:t(rule.scope)}))) :
    h('form',{onSubmit:submit,className:'drm-edit-saved'},
      h('div',{className:'drm-field'},t('appliesTo'),h(SearchableSelect,{t,label:t('appliesTo')+' · '+error.short,disabled:busy||edit.conflict,revision,
        value:edit.missingTarget ? '' : optionId(edit.scope,edit.target),placeholder:t('targetGone'),
        options:info.targets.map(item=>({value:optionId(item.scope,item.target),label:t(...sync.ruleTargetLabel(item))})),
        onChange:id=>{const [scope,target]=JSON.parse(id);setDraft({...draft,scope,target,copy:false});}})),
      h(Choices,{label:t('action')+' · '+error.short,disabled:busy||edit.conflict,value:edit.action,
        choices:['deny','allow','keep'].filter(edit.allowed).map(value=>[value,t(value)]),onChange:action=>setDraft({...draft,action})}),
      !edit.missingTarget && !edit.allowed('allow') && h('p',{className:'drm-help'},t(info.protected?'protectedError':'notRequest')),
      edit.moving && !stale && !edit.collision && h('label',{className:'drm-keep-source'},
        h('input',{type:'checkbox',checked:draft.copy,disabled:busy,onChange:e=>setDraft({...draft,copy:e.target.checked})}),t('keepSource')),
      edit.moving && !stale && !edit.collision && h('p',{className:'drm-help'},t(draft.copy?'copyRule':'moveRule')),
      (stale || edit.collision) && h(ErrorText,{text:t(edit.missingTarget?'targetGone':stale?'stale':'collision')}),
      h('div',{className:'drm-setting-line'},h('button',{type:'button',disabled:busy,onClick:close},t('cancelEdit')),
        h('button',{type:'submit',className:'drm-primary',disabled},t(edit.unconfirmed && !edit.moving && edit.confirm ? 'reconfirm' : edit.input.copy?'addRule':'saveEdit')))),
    info.count ? h('details',{className:'drm-error-history'},
      h('summary',null,t('ruleHistory',{count:info.count})),
      info.count>info.history.length && h('p',{className:'drm-help'},t('showing')),
      h('ol',null,info.history.map(entry=>h('li',{key:entry.id},[new Date(entry.time).toLocaleString(),
        entry.provider+' / '+entry.model,entry.sessionId,'#'+entry.seq,ERROR_OUTCOME[entry.outcome]].join(' · '))))) :
      h('p',{className:'drm-help'},t('noHistory')));
}

const FILTER_NS = 'retry-manager.filters';
const FILTER_TEXT = {
  zh: {
    requestRetries: "请求重试",
    requestHeading: "模型请求重试",
    globalDefault: "全局默认",
    modelRules: "模型规则",
    modelDefault: "模型默认",
    providerDefault: "提供商默认",
    currentSession: "当前会话",
    sessionSettings: "当前对话重试设置",
    closeSettings: "关闭重试设置",
    loadingSession: "正在读取本对话配置…",
    reload: "重新读取",
    noModel: "尚未选择模型",
    sessionLimit: "本对话新步骤的重试次数",
    sessionHelp: "选择后自动保存，仅影响本对话的新步骤。",
    sessionSaved: "已保存本对话的新步骤设置",
    processing: "正在处理…",
    inherit: "继承",
    inheritHigher: "继承上级设置",
    off: "关闭",
    zeroOption: "不重试（0 次）",
    times: "{count} 次",
    fullRange: "完整选项 · 0–100 次",
    presetPending: "新步骤：暂无可用策略",
    nextCount: "新步骤：最多重试 {count} 次",
    nextOff: "新步骤：不重试（0 次）",
    newSettings: "新步骤设置：{source} · {count} 次 · {interval}",
    providerInterval: "继承提供商间隔",
    interval: "间隔 {seconds} 秒",
    waiting: "等待重试",
    retrying: "正在重试",
    stepProgress: "本步重试 {retry}/{total}",
    waitingSeconds: "约 {seconds} 秒后重试",
    cancelRetry: "取消本轮重试",
    activeHelp: "本步沿用开始时的重试次数和间隔。要停止本步，请取消本轮重试；排队消息会保留。",
    inboxRules: "错误收件箱与规则",
    sessionInbox: "本会话错误收件箱",
    backToSettings: "返回重试设置",
    closeInbox: "关闭错误收件箱",
    filterField: "筛选{field}",
    fieldChoices: "{field}候选项",
    filterHint: "输入关键词筛选",
    matchesHint: "匹配 {count} 项 · ↑↓ 选择，Enter 确认",
    retrySettings: "重试设置",
    retryProgress: "重试 {retry}/{total}",
    cancelRequested: "已请求取消本轮重试",
    retryPreset: "重试预设",
    retryOff: "重试已关",
    retryCount: "重试 {count} 次",
    presetCount: "新步骤预设：{count} 次",
    presetHelp: "当前提供商暂无可用的重试策略。可先保存预设，策略可用后才会用于新步骤。",
    inbox: "错误收件箱",
    inboxHelp: "默认显示未配置的错误。忽略和取消忽略都针对所有对话中的整类错误，不改变重试策略。",
    pending: "待配置",
    ignored: "已忽略",
    noIgnored: "没有已忽略的错误。",
    noPending: "没有待配置的错误。",
    syncErrors: "读取本会话已有错误",
    syncedErrors: "已读取本会话最近的错误；未恢复运行。",
    refreshErrors: "刷新错误",
    loadingErrors: "正在读取错误…",
    ignoreFamily: "忽略此类",
    ignoreHelp: "将收起所有对话中该提供商和模型的整类错误，包括未显示和被筛选掉的同类错误。重试策略不变。",
    ignoredFamily: "所有对话中的此类错误及后续同类错误已隐藏，重试规则不变。",
    stopIgnoring: "取消忽略",
    restoreHelp: "对所有对话中的整类错误取消忽略，包括筛选外的同类错误。只有仍在保留期内且未配置的记录会回到“待配置”。",
    summaryHelp: "原记录已过期，目前仍可按摘要配置。",
    stoppedIgnoring: "已取消忽略。只有保留期内未配置的记录会回到“待配置”；已有规则不变。",
    variantHelp: "具体错误（规则仅作用于选中特征）",
    chooseError: "选择具体错误",
    recordPolicy: "此记录所在会话和模型的当前策略",
    ruleAtFailure: "发生时的规则：{action}",
    canRetry: "可重试 · 上限 {count} 次",
    cannotRetry: "不重试 · 上限 {count} 次",
    recordSession: "该错误的记录会话",
    modelScope: "该提供商／模型（所有对话）",
    keepHelp: "按原始策略判断，忽略更宽范围的自定义规则。要恢复继承，请在“已配置”中撤销。",
    chooseAction: "选择处理方式",
    saveRule: "保存错误规则",
    otherModelRequests: "同一提供商和模型的其他会话若有可用策略且重试次数大于 0，此模型规则仍可生效。",
    otherRequests: "其他请求若有可用策略且重试次数大于 0，此全局规则仍可生效。",
    action: "处理方式",
    scope: "作用范围",
    allActions: "全部方式",
    allScopes: "全部范围",
    deny: "拒绝重试",
    allow: "允许重试",
    keep: "采用原始策略",
    session: "会话",
    model: "模型",
    global: "全局",
    clear: "清空筛选",
    rulesCount: "匹配 {count} / {total} 条规则",
    none: "没有符合条件的记录，请调整或清空筛选。",
    ruleSearch: "搜索错误、状态码、规则目标或关联历史",
    errorSearch: "搜索错误、状态码、提供商或模型",
    configured: "已配置",
    ruleHelp: "每条规则只显示一次。后续命中时仍按规则处理，不再写入收件箱。",
    ruleSaved: "规则已保存。后续匹配的错误不再记录，不会重跑已结束的请求。",
    ruleChanged: "规则已更新，列表已按当前筛选条件刷新。",
    edit: "修改",
    saveEdit: "保存修改",
    cancelEdit: "取消修改",
    addRule: "另存为新规则",
    keepSource: "保留原规则，在新范围添加一条",
    moveRule: "移动规则：从原目标移除这条规则，只在新目标保存。",
    collision: "该范围已有此错误的规则，请直接修改对应条目。",
    stale: "规则已在别处更新，请取消修改后重新打开。",
    targetGone: "关联记录已失效，请重新选择范围。",
    reloadRules: "规则详情尚未加载，请刷新错误列表或重新打开设置。",
    missingRoute: "缺少提供商或模型，无法为此错误创建模型规则。",
    missingPolicy: "此记录对应的提供商和模型暂无可用的重试策略。可先保存规则，策略可用后才可能在此重试。",
    protectedError: "取消或专属恢复错误只能采用原始策略。",
    notRequest: "没有对应的模型请求记录，不能强制放行。",
    quotaHint: "匹配这类 403 预扣配额错误时忽略金额变化，不会放行其他认证错误。重试不能补充配额。",
    ruleHistory: "关联历史 · {count} 次",
    noHistory: "暂无可见的历史记录，仍可修改规则。",
    risk: "认证、配额、配置等永久性错误需要确认后才能允许重试。",
    unconfirmed: "未确认，暂不放行。要允许重试，请在“已配置”中修改这条规则并确认风险。",
    reconfirm: "确认风险并保存…",
    budgetZero: "此记录对应的会话 {session} 在该模型上的重试次数为 0。保存允许规则不会提高该上限。",
    selectAction: "先选择处理方式，再保存。",
    activeRules: "会话 ＞ 提供商／模型 ＞ 全局。更具体的规则优先。",
    appliesTo: "适用范围",
    detailUpdate: "更新于 {time}",
    showing: "历史记录最多展示最近 10 次。",
    noRules: "暂无已配置规则。",
    ruleScopeHint: "这里只显示本对话的会话规则，以及全部模型和全局规则。新增、修改或撤销模型、全局规则也会影响其他对话。",
    sharedScope: "此范围适用于其他对话。只想影响本次对话，请选“当前会话”。",
    sessionTarget: "会话 {id}",
    modelTarget: "提供商 {provider} · 模型 {model}（所有对话）",
    storedModelTarget: "模型 {target}（所有对话）",
    sourceRule: "原规则：{target} · {action}",
    applyingRule: "保存为：{target} · {action}",
    removingRule: "将撤销：{target} · {action}",
    copyRule: "另存为新规则：保留原目标的规则，在新目标新增一条。",
    allowTitle: "确认放行错误重试",
    allowHint: "仅允许下列错误重试。放行不会恢复密钥或配额，每次重试可能产生费用。",
    allowLimits: "仍遵守重试次数、间隔与取消设置；不会重跑已结束的轮次。",
    confirmAllow: "确认仅放行此错误",
    cancel: "取消",
    cancelAllow: "取消放行",
    confirmationStale: "配置、目标或关联的请求记录已变化，本次确认已失效。请取消后重新选择。",
    removeTitle: "确认撤销规则",
    removeHint: "撤销后按剩余规则或原始策略处理；若没有其他规则匹配，新错误会重新记入收件箱。",
    missingHistory: "这里没有关联历史。撤销后，若找不到原记录或摘要，需要等错误再次出现才能重新配置。",
    confirmRemove: "确认撤销",
    cancelRemove: "取消撤销",
    removeRule: "撤销{scope}规则",
    removed: "规则已撤销，当前结果已按剩余规则更新。",
    allTargets: "全局（所有会话和模型）",
  },
  en: {
    requestRetries: "Request retries",
    requestHeading: "Model request retries",
    globalDefault: "Global default",
    modelRules: "Model rules",
    modelDefault: "Model default",
    providerDefault: "Provider default",
    currentSession: "Current session",
    sessionSettings: "Retry settings for this conversation",
    closeSettings: "Close retry settings",
    loadingSession: "Loading settings for this conversation…",
    reload: "Reload",
    noModel: "No model selected",
    sessionLimit: "Retry limit for new steps in this conversation",
    sessionHelp: "Selections are saved automatically and apply only to new steps in this conversation.",
    sessionSaved: "Settings saved for new steps in this conversation.",
    processing: "Working…",
    inherit: "Inherit",
    inheritHigher: "Inherit settings",
    off: "Off",
    zeroOption: "No retries (0)",
    times: "{count}×",
    fullRange: "All options · 0–100 retries",
    presetPending: "New steps: no policy available",
    nextCount: "New steps: retry limit {count}",
    nextOff: "New steps: no retries (0)",
    newSettings: "New steps: {source} · retry limit {count} · {interval}",
    providerInterval: "Provider interval",
    interval: "Interval: {seconds} s",
    waiting: "Waiting to retry",
    retrying: "Retrying",
    stepProgress: "This step: retry {retry}/{total}",
    waitingSeconds: "Retrying in about {seconds} s",
    cancelRetry: "Cancel retries for this turn",
    activeHelp: "This step keeps its original retry limit and interval. To stop it, cancel retries for this turn. Queued messages are kept.",
    inboxRules: "Error inbox and rules",
    sessionInbox: "Error inbox for this conversation",
    backToSettings: "Back to retry settings",
    closeInbox: "Close error inbox",
    filterField: "Filter {field}",
    fieldChoices: "Options for {field}",
    filterHint: "Type to filter",
    matchesHint: "Matches: {count} · ↑↓ to select, Enter to confirm",
    retrySettings: "Retry settings",
    retryProgress: "Retry {retry}/{total}",
    cancelRequested: "Cancellation requested for this turn’s retries.",
    retryPreset: "Retry preset",
    retryOff: "Retries off",
    retryCount: "Retries: {count}",
    presetCount: "New steps: preset limit {count}",
    presetHelp: "No retry policy is available for this provider. You can save a preset now. It will apply to new steps once a policy is available.",
    inbox: "Error inbox",
    inboxHelp: "Unconfigured errors are shown by default. Ignoring or unignoring a family affects every conversation and does not change retry policy.",
    pending: "Pending",
    ignored: "Ignored",
    noIgnored: "No ignored errors.",
    noPending: "No pending errors.",
    syncErrors: "Load existing errors for this conversation",
    syncedErrors: "Recent errors loaded. The conversation was not restarted.",
    refreshErrors: "Refresh errors",
    loadingErrors: "Loading errors…",
    ignoreFamily: "Ignore family",
    ignoreHelp: "Hide this entire error family for this provider and model in every conversation, including errors outside the current filter. Retry policy is unchanged.",
    ignoredFamily: "This family is now hidden across conversations, including future occurrences. Retry rules are unchanged.",
    stopIgnoring: "Stop ignoring",
    restoreHelp: "Stop ignoring the whole family across conversations, including filtered-out errors. Only retained, unconfigured records return to Pending.",
    summaryHelp: "The original record has expired. You can still configure a rule from this summary.",
    stoppedIgnoring: "No longer ignored. Only retained, unconfigured records return to Pending. Existing rules are unchanged.",
    variantHelp: "Specific error (rules apply only to the selected signature)",
    chooseError: "Select a specific error",
    recordPolicy: "Current policy for this record’s session and model",
    ruleAtFailure: "Rule at the time: {action}",
    canRetry: "Retry eligible · limit {count}",
    cannotRetry: "No retry · limit {count}",
    recordSession: "Session where the error was recorded",
    modelScope: "This provider/model (all conversations)",
    keepHelp: "Use the original policy instead of broader custom rules. To restore inheritance, remove this rule under Configured.",
    chooseAction: "Choose an action",
    saveRule: "Save error rule",
    otherModelRequests: "This model rule can still apply to other conversations using this provider and model with a policy and a positive retry limit.",
    otherRequests: "This global rule can still apply to other requests with a policy and a positive retry limit.",
    action: "Action",
    scope: "Scope",
    allActions: "All actions",
    allScopes: "All scopes",
    deny: "Deny retry",
    allow: "Allow retry",
    keep: "Original policy",
    session: "Session",
    model: "Model",
    global: "Global",
    clear: "Clear filters",
    rulesCount: "{count} of {total} rules",
    none: "No matches. Change or clear the filters.",
    ruleSearch: "Search error, status, target or related history",
    errorSearch: "Search error, status, provider or model",
    configured: "Configured",
    ruleHelp: "Each rule appears once. New matching failures still follow the rule but are not recorded again.",
    ruleSaved: "Rule saved. New matches will not be logged or past requests restarted.",
    ruleChanged: "Rule updated. The current filters still apply.",
    edit: "Edit",
    saveEdit: "Save changes",
    cancelEdit: "Cancel",
    addRule: "Save as new rule",
    keepSource: "Keep the original and add a rule at the new scope",
    moveRule: "Move this rule: remove it from the original target and save it only at the new target.",
    collision: "A rule for this target already exists. Edit it directly.",
    stale: "Settings changed elsewhere. Cancel and reopen this editor.",
    targetGone: "Related record expired. Select another scope.",
    reloadRules: "Rule details are not loaded. Refresh the inbox or reopen settings.",
    missingRoute: "A provider or model is missing. You cannot create a model rule for this error.",
    missingPolicy: "No retry policy is available for the provider and model in this record. You can save a rule now, but retries here require a policy.",
    protectedError: "Cancellation and dedicated recovery must use the original policy.",
    notRequest: "No matching request was recorded. Retry cannot be forced.",
    quotaHint: "This specific HTTP 403 pre-charge error ignores changing amounts, not other authentication errors. Retries cannot restore quota.",
    ruleHistory: "Related records · {count}",
    noHistory: "No history available here. You can still edit this rule.",
    risk: "Retrying permanent errors, including authentication, quota and configuration errors, requires confirmation.",
    unconfirmed: "Not confirmed. Retries are blocked. Edit this rule in Configured and confirm the risk to allow retries.",
    reconfirm: "Confirm risk and save…",
    budgetZero: "Session {session} in this record has a retry limit of zero for this model. Saving an allow rule does not raise the limit.",
    selectAction: "Select an action before saving.",
    activeRules: "Session > provider/model > global. The most specific rule wins.",
    appliesTo: "Applies to",
    detailUpdate: "Updated {time}",
    showing: "Only the 10 newest records are shown.",
    noRules: "No configured rules.",
    ruleScopeHint: "Session rules are limited to this conversation. Creating, changing or removing a model or global rule also affects other conversations.",
    sharedScope: "This scope applies across conversations. Choose the current session to limit its effect.",
    sessionTarget: "Session {id}",
    modelTarget: "Provider {provider} · Model {model} (all conversations)",
    storedModelTarget: "Model {target} (all conversations)",
    sourceRule: "Original rule: {target} · {action}",
    applyingRule: "Save as: {target} · {action}",
    removingRule: "Remove: {target} · {action}",
    copyRule: "Save a copy: keep the original rule and add a rule at the new target.",
    allowTitle: "Allow retries for this error?",
    allowHint: "Allow retries only for the error below. Retrying cannot restore credentials or quota, and each attempt may incur charges.",
    allowLimits: "Retry limits, intervals and cancellation still apply. Completed turns will not restart.",
    confirmAllow: "Allow retries only for this error",
    cancel: "Cancel",
    cancelAllow: "Cancel retry approval",
    confirmationStale: "The settings, target or related request records changed. Cancel and make a new selection before confirming.",
    removeTitle: "Remove this rule?",
    removeHint: "The remaining rules or original policy will apply. New unmatched errors will be recorded again.",
    missingHistory: "No visible history. Without a record or summary, you need a new occurrence to recreate this rule.",
    confirmRemove: "Remove rule",
    cancelRemove: "Cancel removal",
    removeRule: "Remove {scope} rule",
    removed: "Rule removed. The remaining rules now determine what applies.",
    allTargets: "Global (all sessions and models)",
  },
};
const EMPTY_FILTER = {text:'',action:'',scope:''};
function RuleFilters({t, filter, update, count, total, filtered}) {
  const buttons = (key, choices) => h('div',{className:'drm-filter-line'},
    h('span',{className:'drm-caption'}, t(key)),
    h(Choices,{label:t(key),value:filter[key],onChange:value=>update({[key]:value}),
      choices:choices.map(value=>[value,t(value || (key==='action'?'allActions':'allScopes'))])}));
  return h('div',{className:'drm-filters','data-testid':'retry-rule-filters'},
    buttons('action',['','deny','allow','keep']),
    buttons('scope',['','session','model','global']),
    h('div',{className:'drm-setting-line'},
      h('span',{className:'drm-caption',role:'status'},t('rulesCount',{count,total})),
      h('button',{type:'button',disabled:!filtered,onClick:()=>update(EMPTY_FILTER)},t('clear'))));
}

function ErrorInbox({sessionId, t}) {
  const query = sync.inboxQuery(sessionId);
  const {data,readError,busy,submit,refresh} = useRetryView(query, 5000, sessionId, 'inbox');
  const [error,setError]=useState(''),[filters,setFilters]=useState({}),[tab,setTab]=useState('pending');
  const [confirmation,setConfirmation]=useState(null),[notice,setNotice]=useState(''),[page,setPage]=useState(0);
  const [confirmationError,setConfirmationError]=useState(null);
  const [drafts,setDrafts]=useState(()=>new Map());
  useLayoutEffect(()=>setDrafts(previous=>sync.inboxDrafts(previous,data)),[data]);
  function changeDraft(key, draft) {
    setDrafts(previous=>{
      const next = new Map(previous);
      if (draft) next.set(key,{sessionId:data.sessionId,revision:data.revision,...draft});
      else next.delete(key);
      return next;
    });
  }
  const details=confirmation && sync.confirmationView(confirmation,data?.revision,confirmationError?.status,data?.ruleInfo ?? {});
  const removing=details?.removing;
  const listRef=useRef(null);
  const save=async input=>{
    if (details?.stale) return false;
    setError('');setNotice('');setConfirmationError(null);
    try {
      const visibility=input.op==='ignore-error'||input.op==='restore-error';
      const revision = visibility ? data?.visibilityRevision : input.revision ?? data?.revision;
      await submit(input.op==='sync-errors' ? input : {...input,revision});
      setNotice(input.op==='ignore-error'?'ignoredFamily':input.op==='restore-error'?'stoppedIgnoring'
        :input.op==='sync-errors'?'syncedErrors':input.op==='remove-error-rule'?'removed':input.op==='edit-error-rule'?'ruleChanged':'ruleSaved');
      confirmation?.onDone?.();
      setConfirmation(null);return true;
    }
    catch(e){
      if (confirmation) setConfirmationError(e);
      else setError(e.message);
      return false;
    }
  };
  const confirm = choice => {
    setConfirmationError(null);
    setConfirmation({...choice,input:{...choice.input,revision:choice.input.revision ?? data.revision}});
  };
  const filter = filters[tab] ?? EMPTY_FILTER;
  const ruleTab = tab==='rules';
  const {items, total:available, filtered} = useMemo(()=>sync.filterInbox(data,tab,filter), [data,tab,filter]);
  const searchLabel = t(tab==='rules' ? 'ruleSearch' : 'errorSearch');
  function updateFilter(patch) {
    setFilters(prev=>({...prev,[tab]:{...EMPTY_FILTER,...prev[tab],...patch}}));
    changePage(0);
  }
  const total=items.length,lastPage=Math.max(0,Math.ceil(total/INBOX_PAGE_SIZE)-1),currentPage=Math.min(page,lastPage);
  const changePage=next=>{setPage(next);if(listRef.current)listRef.current.scrollTop=0;};
  useEffect(()=>{if(page!==currentPage)setPage(currentPage);},[page,currentPage]);
  return h('section',{className:'drm-errors','data-testid':'retry-error-inbox'},
    h('div',{className:'drm-heading'},h('div',null,h('h3',null,t('inbox')),h('p',{className:'drm-muted'},t('inboxHelp')))),
    h('div',{className:'drm-error-tabs'},...Object.entries({pending:t('pending'),rules:t('configured'),ignored:t('ignored')}).map(([key,label])=>
      h('button',{type:'button',key,'aria-label':label,'aria-pressed':tab===key,onClick:()=>{setTab(key);changePage(0);}},label+' · '+(key==='rules'?(data?.rules.length??0):(data?.views?.[key]?.length??0))))),
    h(ErrorText,{text:error||readError||data?.collectionError}),
    h('div',{className:'drm-error-toolbar'},h('input',{type:'search','aria-label':searchLabel,placeholder:searchLabel,
      value:filter.text,onChange:e=>updateFilter({text:e.target.value})}),
      sessionId?h('button',{type:'button',disabled:busy,onClick:()=>save({op:'sync-errors',sessionId})},t('syncErrors')):null,
      h('button',{type:'button',disabled:busy,onClick:()=>{setError('');refresh();}},t('refreshErrors'))),
    busy || notice ? h('p',{className:'drm-muted',role:'status'},t(busy?'processing':notice)):null,
    !data?(readError ? null : h('p',{role:'status'},t('loadingErrors'))):h(React.Fragment,null,
      ruleTab && h(React.Fragment,null,
        h(RuleFilters,{t,filter,update:updateFilter,count:total,total:available,filtered}),
        h('p',{className:'drm-help'},t('ruleHelp')+' '+t('activeRules')),
        sessionId && h('p',{className:'drm-help'},t('ruleScopeHint'))),
      total>INBOX_PAGE_SIZE && h(InboxPages,{page:currentPage,total,onChange:changePage,busy}),
      h('div',{ref:listRef,className:'drm-inbox-list','data-testid':tab==='rules'?'retry-error-rules':'retry-error-families'},
        !total && h('p',{className:'drm-empty'},t(filtered?'none':ruleTab?'noRules':tab==='ignored'?'noIgnored':'noPending')),
        ...items.slice(currentPage*INBOX_PAGE_SIZE,(currentPage+1)*INBOX_PAGE_SIZE).map(item=>ruleTab
          ? data.ruleInfo?.[item.id]
            ? h(SavedRuleCard,{key:item.id,rule:item,info:data.ruleInfo[item.id],rules:data.rules,revision:data.revision,busy,onSave:save,onConfirm:confirm,t,
              draft:drafts.get(item.id),setDraft:draft=>changeDraft(item.id,draft)})
            : h(ErrorText,{key:item.id,text:t('reloadRules')})
          :h(ErrorFamilyCard,{key:tab+item.familyKey,family:item,rules:data.rules,sessionId,busy,onSave:save,onConfirm:confirm,view:tab,t,
            ruleInfo:data.ruleInfo,revision:data.revision,drafts,changeDraft})))),
    h('p',{className:'drm-foot'},'规则只匹配选中的具体错误。记录最多保留 30 天、1000 次。忽略不会改变重试策略，每类仅保留最近一条脱敏摘要，最多 500 类。'),
    h(Modal,{open:!!confirmation,onClose:()=>{if(!busy)setConfirmation(null);},className:'drm-confirm',
      title:t(removing?'removeTitle':'allowTitle'),closeLabel:t(removing?'cancelRemove':'cancelAllow')},
      confirmation?h('div',{className:'drm-panel drm-confirm-body'},
        h('p',null,t(removing?'removeHint':'allowHint')),
        h('pre',{className:'drm-error-message'},details.error),
        details.source && h('p',{className:'drm-muted'},t('sourceRule',{target:t(...details.source.target),action:t(details.source.action)})),
        h('p',null,t(removing?'removingRule':'applyingRule',{target:t(...details.target),action:t(details.action)})),
        details.transfer && h('p',{className:'drm-warning'},t(details.transfer)),
        confirmation.usesTemplate && h('p',{className:'drm-warning'},t('quotaHint')),
        confirmation.input.op==='error-rule' && ruleWarnings(t,confirmation.group,confirmation.input.scope,confirmation.input.sessionId),
        removing ? !confirmation.hasHistory && h('p',{className:'drm-warning'},t('missingHistory')) : h('p',{className:'drm-muted'},t('allowLimits')),
        h(ErrorText,{text:confirmationError?.message}),
        details.stale && h(ErrorText,{text:t('confirmationStale')}),
        h('button',{type:'button',disabled:busy,onClick:()=>setConfirmation(null)},t('cancel')),
        h('button',{type:'button',className:removing?'drm-danger':'drm-primary',disabled:busy||details.stale,
          onClick:()=>save(removing?confirmation.input:{...confirmation.input,confirmRisk:true})},
          t(removing?'confirmRemove':'confirmAllow'))):null));
}

function RetryProgress({active,phase,busy,onCancel,t}) {
  const [now,setNow] = useState(Date.now);
  useEffect(()=>{
    if (active.phase !== 'waiting') return;
    setNow(Date.now());
    const timer = setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[active.until,active.phase]);
  const seconds = Math.max(0, Math.ceil((active.until - now)/1000));
  const progress = t('stepProgress',{retry:active.retry,total:active.maxRetries});
  return h('div',{className:'drm-running'},
    h('div',{className:'drm-setting-line'},h('strong',null,phase),h('span',null,progress)),
    h('progress',{max:active.maxRetries,value:active.retry,'aria-label':phase+' · '+progress}),
    h('div',{className:'drm-setting-line'},h('span',{className:'drm-caption'},active.code,
      active.phase==='waiting' && seconds>0 ? ' · '+t('waitingSeconds',{seconds}) : ''),
      h('button',{type:'button',className:'drm-danger',disabled:busy,onClick:onCancel},t('cancelRetry'))),
    h('p',{className:'drm-help'},t('activeHelp')));
}

function SessionControl({sessionId, useSession, useProjection, t}) {
  const running = useSession(state=>state.running);
  const opened = useSession(state=>state.openState === 'open');
  const route = useProjection('modelSelection', state=>JSON.stringify([opened, state?.next?.provider, state?.next?.model]));
  return h(SessionPanel,{key:sessionId,sessionId,running,route,t});
}
function SessionPanel({sessionId, running, route, t}) {
  const [panel, setPanel] = useState('');
  const {data,error,busy,save,saved,refresh,reopen} = useData(sessionId,running,route);
  const session = data?.session;
  const status = sync.sessionStatus(session);
  const {preset,count} = status;
  const label = t(...status.label);
  const next = session && t(...sync.nextStepLimit(status));
  const source = session && count!==null && t(SOURCE[session.source]);
  const phase = session?.active && t(session.active.phase==='waiting'?'waiting':'retrying');
  const title = [t('sessionSettings'),session && label,phase,session?.active ? next : source].filter(Boolean).join(' · ');
  const choose = maxRetries=>save({op:'session',sessionId,maxRetries});
  const close = ()=>setPanel('');
  const openSettings = ()=>{setPanel('settings');reopen();};
  return h(React.Fragment, null, h('style', null, CSS),
    h('button',{type:'button',className:'drm-trigger','aria-label':title,'aria-haspopup':'dialog','aria-expanded':!!panel,
      'data-running':!!session?.active,'data-testid':'retry-session-trigger',title,onClick:openSettings},label),
    panel==='settings' && h(Modal,{open:true,onClose:close,title:t('sessionSettings'),closeLabel:t('closeSettings'),className:'drm-session-modal'},
      h('div',{className:'drm-panel drm-session-body','data-testid':'retry-session-dialog'},
        h(ErrorText,{text:error}),
        !session && !error && h('p',{role:'status'},t('loadingSession')),
        error && h('button',{type:'button',disabled:busy,onClick:refresh},t('reload')),
        session && h(React.Fragment,null,
          h('div',{className:'drm-session-caption'},
            h('div',{className:'drm-model'},h('strong',null,session.model||t('noModel')),h('small',null,session.provider||'')),
            h('span',{className:'drm-current','data-off':preset||count===0},next)),
          session.active && h(RetryProgress,{t,phase,active:session.active,busy,onCancel:()=>save({op:'cancel',sessionId,retryId:session.active.retryId})}),
          h('h3',null,t('sessionLimit')),
          h(Choices,{choices:COUNT_CHOICES.map(([n])=>[n,n===null?t('inherit'):n===0?t('off'):t('times',{count:n})]),
            value:session.override,onChange:choose,disabled:busy,label:t('sessionLimit')}),
          h('div',{className:'drm-row'},h('span',{className:'drm-caption'},t('fullRange')),
            h(RetrySelect,{t,label:t('sessionLimit'),value:session.override,revision:data.revision,disabled:busy,onChange:choose,inherit:t('inheritHigher')})),
          h('p',{className:'drm-muted','data-testid':'retry-effective'},preset ? t('presetHelp') :
            t('newSettings',{source,count,interval:session.retryIntervalMs===null?t('providerInterval'):t('interval',{seconds:session.retryIntervalMs/1000})})),
          h('p',{className:'drm-help'},t('sessionHelp')),
          h('div',{className:'drm-actionbar'},
            h('span',{className:'drm-feedback',role:'status'},busy?t('processing'):saved.session?t('sessionSaved'):saved.cancel && t('cancelRequested')),
            h('button',{type:'button',onClick:()=>setPanel('errors')},t('inboxRules')))))),
    panel==='errors' && h(Modal,{open:true,onClose:close,title:t('sessionInbox'),closeLabel:t('closeInbox'),className:'drm-inbox-modal',contentClassName:'drm-inbox-content'},
      h('div',{className:'drm-panel'},h('button',{type:'button',onClick:openSettings},'← '+t('backToSettings')),h(ErrorInbox,{sessionId,t}))));
}

function RetryIcon({size}) {
  return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
    h('path',{d:'M20 9a8.5 8.5 0 1 0 .4 5M20 3v6h-6M12 7v5l3 2'}));
}
function apply(ctx) {
  ctx.effect(()=>ctx.locale.register(FILTER_NS, FILTER_TEXT), 'retry-manager: rule filters');
  const t = ctx.locale.bind(FILTER_NS);
  ctx.slots.inject('settings.section',()=>ctx.slots.register({name:'settings.section',id:'dsh-retry-manager',order:45,locale:FILTER_NS,label:()=>t('requestRetries')},SettingsCard));
  ctx.slots.inject('settings.section.icon',()=>ctx.slots.register({name:'settings.section.icon',id:'dsh-retry-manager'},RetryIcon));
  ctx.slots.inject('conversation.session.header.utilities',()=>ctx.slots.register({name:'conversation.session.header.utilities',id:'dsh-retry-manager',order:25,locale:FILTER_NS},SessionControl));
}
