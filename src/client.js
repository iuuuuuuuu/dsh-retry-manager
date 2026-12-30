const React = require('react');
const h = React.createElement;
const { useState, useLayoutEffect, useEffect, useCallback, useRef, useId, useMemo } = React;
const API = new URL('api/dsh-retry-manager', document.baseURI).pathname;
const SOURCE = {session: '本对话', model: '模型默认', default: '全局默认', provider: '提供商默认'};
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
.drm-saved-rule .drm-error-history li,.drm-confirm-body p{overflow-wrap:anywhere}.drm-panel .drm-saved-rule>.drm-help{margin-top:8px}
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
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState({});
  const save = async body => {
    setSaveError(''); setSaved({});
    try {
      await submit(body.op === 'cancel' ? body : {...body, revision:data.revision});
      const notices = {cancel:'本次重试已取消', session:'对话设置已保存', default:'全局默认已保存',
        model:body.maxRetries === null ? '已移除模型规则' : '模型规则已保存'};
      setSaved({[body.op]:notices[body.op]});
      return true;
    } catch (err) { setSaveError(err.message); return false; }
  };
  return {data, busy, save, saved, error:saveError || readError,
    refresh:() => { setSaveError(''); setSaved({}); refresh(); }};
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

function SearchableSelect({value, options, onChange, disabled, label, placeholder, allowCustom = false, count = false}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const listRef = useRef(null);
  const [active, setActive] = useState(0);
  const restoreAfterSelection = useRef(false);
  const id = useId();
  const selectedIndex = options.findIndex(option => option.value === value);
  const current = options[selectedIndex];
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = !open || !words.length ? options : options.filter(option => words.every(word => (option.label + ' ' + option.value).toLocaleLowerCase().includes(word)));
  const custom = open && allowCustom && query.trim() && !options.some(option => option.value === query.trim());
  if (custom && words.length) matches.push({value:query.trim(), label:'使用自定义 ID'});
  const index = Math.min(active, matches.length - 1);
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
    if (disabled) { menu.hidePopover(); return; }
    const win = menu.ownerDocument.defaultView;
    position();
    searchRef.current.focus({preventScroll:true});
    const moved = event => { if (event.target.contains?.(triggerRef.current)) position(); };
    menu.ownerDocument.addEventListener('scroll', moved, true);
    win.addEventListener('resize', position);
    return () => { menu.ownerDocument.removeEventListener('scroll', moved, true); win.removeEventListener('resize', position); };
  }, [open, disabled, position]);
  useLayoutEffect(() => {
    if (open) listRef.current.children[index]?.scrollIntoView({block:'nearest'});
  }, [open, index, query]);
  useEffect(() => {
    if (!open && !disabled && restoreAfterSelection.current) {
      restoreAfterSelection.current = false;
      triggerRef.current?.focus({preventScroll:true});
    }
  }, [open, disabled]);
  const choose = selected => {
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
    if (index < 0 || disabled) return;
    if (event.key === 'Enter') choose(matches[index].value);
    else setActive((index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length);
  };
  return h('div', {className:'drm-select' + (count ? ' drm-select-count' : '')},
    h('button', {ref:triggerRef, type:'button', className:'drm-select-trigger', disabled, 'aria-label':label, 'aria-haspopup':'listbox', 'aria-expanded':open,
      title:current?.label || value || placeholder, popoverTarget:id+'-menu'},
      h('span', {className:'drm-select-label' + (!current && !value ? ' drm-select-placeholder' : '')}, current?.label || value || placeholder),
      h('span', {className:'drm-select-chevron', 'aria-hidden':true}, '▾')),
    h('div', {ref:menuRef, id:id+'-menu', popover:'auto', className:'drm-select-menu',
      onBeforeToggle:event => { if (event.nativeEvent.newState === 'open') {
        setQuery(''); setActive(Math.max(0, selectedIndex)); position();
      } },
      onToggle:event => setOpen(event.nativeEvent.newState === 'open')},
    h('div', {className:'drm-select-content'},
      h('div', {className:'drm-select-search'},
        h('input', {ref:searchRef, role:'combobox', 'aria-label':label+'筛选', 'aria-controls':id, autoComplete:'off',
          'aria-expanded':open, 'aria-autocomplete':'list', 'aria-activedescendant':index<0 ? undefined : id+'-'+index,
          placeholder:allowCustom ? '筛选名称 / ID，或输入自定义 ID' : '输入关键词筛选', value:query, maxLength:allowCustom ? 240 : 80,
          onChange:event => {
            const text = event.target.value;
            setQuery(text); setActive(text.trim() ? 0 : Math.max(0, selectedIndex));
          }, onKeyDown:keyDown})),
      h('div', {id, ref:listRef, role:'listbox', className:'drm-select-options', 'aria-label':label+'候选项'},
        open && matches.map((option,i) => h('div', {key:option.value, role:'option', id:id+'-'+i, 'aria-selected':option.value===value,
          'data-active':index===i, className:'drm-select-item', title:option.label+' · '+option.value,
          onMouseDown:event => event.preventDefault(), onClick:() => { if (!disabled) choose(option.value); }},
          h('span', null, option.label), option.label!==option.value && allowCustom ? h('small', null, option.value) : null)),
        !matches.length ? h('p', {className:'drm-select-empty', role:'status'}, options.length ? '没有匹配项，换个关键词试试' : '目录暂无候选项，可输入自定义 ID') : null),
      h('div', {className:'drm-select-summary', role:'status', 'aria-live':'polite'}, '匹配 '+(matches.length - (custom ? 1 : 0))+' 项'+(allowCustom ? ' · 支持手动填写 ID' : ' · ↑↓ 选择，Enter 确认')))));
}
const COUNT_CHOICES = [[null,'继承'],[0,'关闭'],[1,'1 次'],[3,'3 次'],[5,'5 次'],[10,'10 次']];
const RETRY_OPTIONS = Array.from({length:101}, (_,n)=>({value:String(n),label:n===0?'关闭重试（0 次）':n+' 次重试'}));
function Choices({choices, label, value, disabled, onChange}) {
  return h('div',{className:'drm-options', role:'group','aria-label':label},
    ...choices.map(([n,text]) => h('button',{type:'button', key:String(n), disabled, 'aria-pressed':n===value,
      onClick:()=>{ if(n!==value) onChange(n); }},text)));
}
function RetrySelect({value, onChange, disabled, label, inherit = '继承上级设置'}) {
  const options = useMemo(()=>[{value:'inherit', label:inherit}, ...RETRY_OPTIONS], [inherit]);
  return h(SearchableSelect, {value:value===null ? 'inherit' : String(value), options, disabled, label, count:true,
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

function ModelRules({models, busy, save, visible}) {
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
      h(RetrySelect,{label:rule.provider+'/'+rule.model+' 重试次数',value:rule.maxRetries,disabled:busy,inherit:'移除规则，继承上级',
        onChange:maxRetries=>save({op:'model',provider:rule.provider,model:rule.model,maxRetries})})))));
}

function SettingsCard({t}) {
  const [tab, setTab] = useState('defaults');
  const {data, error, busy, save, saved, refresh} = useData();
  const [modelsSeen,setModelsSeen] = useState(false);
  const tabs = [['defaults','全局默认'], ['models','模型规则'], ['errors','错误收件箱']];
  return h('section', {className:'drm-panel drm-settings', 'data-testid':'retry-settings'},
    h('style', null, CSS),
    h('div',{className:'drm-setting-line'},h('h2',{className:'drm-settings-heading'},'模型请求重试'),
      h('button',{type:'button',disabled:busy,onClick:refresh},'刷新配置')),
    h('p',{className:'drm-help'},'优先使用当前对话的设置，其次是模型规则、全局默认和提供商设置。'),
    h('nav',{className:'drm-nav','aria-label':'请求重试设置'},tabs.map(([key,label])=>
      h('button',{key,type:'button','aria-pressed':tab===key,onClick:()=>{setTab(key);if(key==='models')setModelsSeen(true);}},
        label,key==='models' && data && h('span',{className:'drm-nav-count'},data.models.length)))),
    h(ErrorText,{text:error}),
    !data && !error && h('p',{role:'status'},'正在读取配置…'),
    data && h('div',{hidden:tab!=='defaults'},h(GlobalRetryInput,{
      value:data.defaultMaxRetries, intervalValue:data.retryIntervalMs, disabled:busy, saved:saved.default,
      onSave:(maxRetries,retryIntervalMs)=>save({op:'default',maxRetries,retryIntervalMs})})),
    data && modelsSeen && h('div',{hidden:tab!=='models'},
      h('div',{className:'drm-feedback',role:'status'},busy?'正在保存…':saved.model),
      h(ModelRules,{models:data.models,busy,save,visible:tab==='models'})),
    tab==='errors' && h(ErrorInbox,{t}),
    h('p',{className:'drm-foot'},'仅重试失败的模型步骤，不重复执行工具。每次请求可能产生费用，已开始的重试沿用原设置。'));
}
const ERROR_ACTION = {keep:'采用原始策略', allow:'允许重试', deny:'拒绝重试'};
const ERROR_SCOPE = {session:'当前会话', model:'该提供商／模型（所有对话）', global:'全局'};
const ERROR_OUTCOME = {observed:'已观察', scheduled:'已安排重试', retrying:'已发起下一次请求', terminal:'本轮终止'};
function ErrorRuleEditor({group, editor, sessionId, busy, onSave, onConfirm, t}) {
  const {session:targetSession, saved} = editor;
  const [scope, setScope] = useState(editor.scope);
  const [action, setAction] = useState(saved[scope] || '');
  const selectScope = next => { setScope(next); setAction(saved[next] || ''); };
  const scopes = [{value:'model',label:ERROR_SCOPE.model},{value:'session',label:sessionId?ERROR_SCOPE.session:'该错误的记录会话'},{value:'global',label:ERROR_SCOPE.global}];
  const actions = Object.entries(ERROR_ACTION).map(([value,label])=>({value,label}));
  const locked = !editor.canAllowFor(scope);
  const blocked = busy || !editor.canSave(scope,action) || (action === 'allow' && locked);
  return h(React.Fragment,null,scope==='session'&&!sessionId?h('p',{className:'drm-muted'},'规则目标会话：'+targetSession):null,
    locked ? h('p',{className:'drm-muted'},t(group.protected?'protectedError':'notRequest')) : h(React.Fragment,null,
      group.providerAvailable===false && h('p',{className:'drm-muted'},t('missingPolicy')),
      group.current.maxRetries===0 && h('p',{className:'drm-muted'},t('budgetZero')),
      group.requiresConfirmation && h('p',{className:'drm-warning'},t(group.ruleFingerprint?'quotaHint':'risk'))),
    sessionId && scope!=='session' && h('p',{className:'drm-help'},t('sharedScope')),
    action==='keep' && h('p',{className:'drm-help'},'按原始策略判断，忽略更宽范围的自定义规则。要恢复继承，请在“已配置”中撤销。'),
    h('form',{className:'drm-error-actions',onSubmit:event=>{
    event.preventDefault();
    if (blocked) return;
    const input={op:'error-rule',errorId:group.id,scope,action,sessionId:targetSession};
    if(action==='allow' && (group.requiresConfirmation || scope==='global'))onConfirm({input,group});else onSave(input);
  }},
    h('div',{className:'drm-field'},'作用范围',h(SearchableSelect,{label:'错误规则范围 '+group.id,value:scope,options:scopes,onChange:selectScope,disabled:busy})),
    h('div',{className:'drm-field'},'处理方式',h(SearchableSelect,{label:'错误规则处理 '+group.id,value:action,placeholder:'选择处理方式',options:actions.filter(x=>x.value===saved[scope] || (group.protected ? x.value==='keep' : !locked || x.value!=='allow')),onChange:setAction,disabled:busy})),
    h('button',{type:'submit',className:'drm-primary',disabled:blocked},'保存错误规则')),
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
function ErrorFamilyCard({family,sessionId,busy,onSave,onConfirm,view,rules,t}) {
  const [selected,setSelected] = useState(family.variants[0].id);
  const group = family.variants.find(item=>item.id===selected) || family.variants[0];
  const editor = sync.ruleEditor(group,rules,sessionId,view);
  return h('article',{className:'drm-error-card','data-error-code':group.error.code,'data-error-status':group.error.status,'data-testid':'retry-error-group'},
    h('h4',null,group.error.code+(group.error.status?' · HTTP '+group.error.status:'')),
    h('div',{className:'drm-error-meta'},h('span',null,family.provider+' / '+family.model),
      h('span',null,family.summaryOnly?'已保留摘要':'出现 '+family.count+' 次'),h('span',null,family.variants.length+' 种具体错误'),h('span',null,new Date(family.lastSeen).toLocaleString())),
    view==='pending'?h('div',{className:'drm-row'},h('small',{className:'drm-muted'},'忽略会在所有对话中收起该提供商和模型的同类错误，不改变重试策略。'),
      h('button',{type:'button',disabled:busy,onClick:()=>onSave({op:'ignore-error',errorId:group.id,sessionId:sessionId||group.latest.sessionId}),title:'忽略此提供商／模型的此类错误；可在已忽略中恢复或配置'},'忽略此类')):null,
    view==='ignored'?h('div',{className:'drm-row'},h('small',{className:'drm-muted'},'恢复显示对所有对话生效，不改变已有规则。'+(family.summaryOnly?'原记录已过期，仍可用摘要配置。':'')),
      h('button',{type:'button',disabled:busy,onClick:()=>onSave({op:'restore-error',familyKey:family.familyKey,sessionId})},family.summaryOnly?'取消后续忽略':'恢复到待配置')):null,
    family.variants.length>1?h('div',{className:'drm-error-variant'},'具体错误（规则仅作用于选中特征）',
      h(SearchableSelect,{label:'选择具体错误',value:group.id,disabled:busy,onChange:setSelected,
        options:family.variants.map(item=>({value:item.id,label:item.error.message+' · '+item.count+' 次'}))})):null,
    h('pre',{className:'drm-error-message'},group.error.message),
    h('p',{className:'drm-muted'},'当前规则'+(sessionId?'':'（该特征最近记录的会话）')+'：'+
      (group.current.source==='original'?'原始策略':ERROR_ACTION[group.current.action]+' · '+ERROR_SCOPE[group.current.source]) +
      (group.providerAvailable===false ? '' : ' · '+(group.current.retryable && group.current.maxRetries>0?'允许':'不允许')+
        '重试 · 预算 '+group.current.maxRetries+' 次')),
    h(ErrorRuleEditor,{key:editor.key,editor,group,sessionId,busy,onSave,onConfirm,t}),
    h('details',{className:'drm-error-history',key:'history:'+group.id},h('summary',null,'选中特征 '+group.count+' 次 · 最近 '+group.occurrences.length+' 次请求记录'),
      h('ol',null,...group.occurrences.map(entry=>h('li',{key:entry.id},new Date(entry.time).toLocaleString()+' · '+entry.sessionId+' · 第 '+entry.turn+' 轮 / 第 '+entry.step+' 步 · 事件 #'+entry.seq+' · '+ERROR_OUTCOME[entry.outcome],
        entry.decision?h('div',{className:'drm-muted'},'发生时：'+ERROR_ACTION[entry.decision.action]+' · '+(entry.decision.retryable?'策略允许重试':'策略不重试')):null)))));
}
function targetLabel(t, scope, target) {
  if (scope==='global') return t('allTargets');
  if (scope==='model') {
    try {
      const pair=JSON.parse(target);
      if (Array.isArray(pair) && pair.length===2) return pair.join(' / ');
    } catch { return target; }
  }
  return target;
}

function SavedRuleCard({rule, info, rules, revision, busy, onSave, onConfirm, t}) {
  const [draft,setDraft]=useState(null);
  const close=()=>setDraft(null);
  const edit=sync.savedEditor(rule,info,rules,draft);
  const stale=draft && (draft.revision!==revision || edit.missingTarget);
  const disabled=busy || stale || !edit.canSave;
  const label=(scope,target)=>t(scope)+' · '+targetLabel(t,scope,target);
  const optionId=(scope,target)=>JSON.stringify([scope,target]);
  const submit=async event=>{
    event.preventDefault();
    if (disabled) return;
    const input={...edit.input,revision:draft.revision};
    if (edit.confirm) {
      onConfirm({input,group:rule,targetLabel:label(input.scope,input.target),onDone:close});
    } else if (await onSave(input)) close();
  };
  return h('article',{className:'drm-error-card drm-saved-rule','data-testid':'retry-saved-rule'},
    h('div',{className:'drm-setting-line'},
      h('h4',null,t(rule.action)+' · '+t(rule.scope)),
      h('span',{className:'drm-caption'},t('detailUpdate',{time:new Date(rule.updatedAt).toLocaleString()}))),
    h('div',{className:'drm-model'},targetLabel(t,rule.scope,rule.target)),
    h('pre',{className:'drm-error-message'},rule.error.code+(rule.error.status?' · HTTP '+rule.error.status:'')+' · '+rule.error.message),
    !draft ? h('div',{className:'drm-setting-line'},
      h('button',{type:'button',disabled:busy,onClick:()=>setDraft({revision,scope:rule.scope,target:rule.target,action:rule.action,copy:false})},t('edit')),
      h('button',{type:'button',disabled:busy,onClick:()=>onConfirm({group:rule,hasHistory:info.count>0,
        targetLabel:label(rule.scope,rule.target)+' · '+t(rule.action),input:{op:'remove-error-rule',ruleId:rule.id,revision}})},
        t('removeRule',{scope:t(rule.scope)}))) :
    h('form',{onSubmit:submit,className:'drm-edit-saved'},
      h('div',{className:'drm-field'},t('appliesTo'),h(SearchableSelect,{label:t('appliesTo'),disabled:busy,
        value:edit.missingTarget ? '' : optionId(edit.scope,edit.target),placeholder:t('targetGone'),options:info.targets.map(({scope,target})=>({value:optionId(scope,target),label:label(scope,target)})),
        onChange:id=>{const [scope,target]=JSON.parse(id);setDraft({...draft,scope,target,copy:false});}})),
      h(Choices,{label:t('action'),disabled:busy,value:edit.action,
        choices:['deny','allow','keep'].filter(edit.allowed).map(value=>[value,t(value)]),onChange:action=>setDraft({...draft,action})}),
      !edit.missingTarget && !edit.allowed('allow') && h('p',{className:'drm-help'},t(info.protected?'protectedError':'notRequest')),
      edit.moving && !stale && !edit.collision && h('label',{className:'drm-keep-source'},
        h('input',{type:'checkbox',checked:draft.copy,disabled:busy,onChange:e=>setDraft({...draft,copy:e.target.checked})}),t('keepSource')),
      edit.moving && !stale && !draft.copy && !edit.collision && h('p',{className:'drm-help'},t('moveRule')),
      (stale || edit.collision) && h(ErrorText,{text:t(edit.missingTarget?'targetGone':stale?'stale':'collision')}),
      h('div',{className:'drm-setting-line'},h('button',{type:'button',disabled:busy,onClick:close},t('cancelEdit')),
        h('button',{type:'submit',className:'drm-primary',disabled},t(edit.input.copy?'addRule':'saveEdit')))),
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
    moveRule: "保存后，原范围的规则将移到所选范围。",
    collision: "该范围已有此错误的规则，请直接修改对应条目。",
    stale: "规则已在别处更新，请取消修改后重新打开。",
    targetGone: "关联记录已失效，请重新选择范围。",
    reloadRules: "规则详情尚未加载，请刷新错误列表或重新打开设置。",
    missingPolicy: "当前查不到此提供商的重试策略。可以先保存，提供商恢复可用后，规则才会作用于后续请求。",
    protectedError: "取消或专属恢复错误只能采用原始策略。",
    notRequest: "没有对应的模型请求记录，不能强制放行。",
    quotaHint: "匹配这类 403 预扣配额错误时忽略金额变化，不会放行其他认证错误。重试不能补充配额。",
    ruleHistory: "关联历史 · {count} 次",
    noHistory: "暂无可见的历史记录，仍可修改规则。",
    risk: "认证、配额或配置错误需要确认后才能允许重试。",
    budgetZero: "当前重试次数为 0，保存允许规则不会启用重试。",
    selectAction: "先选择处理方式，再保存。",
    activeRules: "会话 ＞ 提供商／模型 ＞ 全局。更具体的规则优先。",
    appliesTo: "适用范围",
    detailUpdate: "更新于 {time}",
    showing: "历史记录最多展示最近 10 次。",
    noRules: "暂无已配置规则。",
    ruleScopeHint: "这里只显示本对话的会话规则，以及全部模型和全局规则。新增、修改或撤销模型、全局规则也会影响其他对话。",
    sharedScope: "此范围适用于其他对话。只想影响本次对话，请选“当前会话”。",
    removeTitle: "确认撤销规则",
    removeHint: "撤销后按剩余规则或原始策略处理；若没有其他规则匹配，新错误会重新记入收件箱。",
    missingHistory: "这里没有关联历史。撤销后，若找不到原记录或摘要，需要等错误再次出现才能重新配置。",
    confirmRemove: "确认撤销",
    cancelRemove: "取消撤销",
    removeRule: "撤销{scope}规则",
    removed: "规则已撤销，当前结果已按剩余规则更新。",
    allTargets: "所有会话和模型",
  },
  en: {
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
    moveRule: "Saving moves the existing rule to the selected scope.",
    collision: "A rule for this target already exists. Edit it directly.",
    stale: "Settings changed elsewhere. Cancel and reopen this editor.",
    targetGone: "Related record expired. Select another scope.",
    reloadRules: "Rule details are not loaded. Refresh the inbox or reopen settings.",
    missingPolicy: "The provider policy is currently unavailable. Save now for future requests when the provider is available.",
    protectedError: "Cancellation and dedicated recovery must use the original policy.",
    notRequest: "No matching request was recorded. Retry cannot be forced.",
    quotaHint: "This specific HTTP 403 pre-charge error ignores changing amounts, not other authentication errors. Retries cannot restore quota.",
    ruleHistory: "Related records · {count}",
    noHistory: "No history available here. You can still edit this rule.",
    risk: "Allowing authentication, quota or configuration errors requires confirmation.",
    budgetZero: "The retry limit is zero. This rule cannot enable retries by itself.",
    selectAction: "Select an action before saving.",
    activeRules: "Session > provider/model > global. The most specific rule wins.",
    appliesTo: "Applies to",
    detailUpdate: "Updated {time}",
    showing: "Only the 10 newest records are shown.",
    noRules: "No configured rules.",
    ruleScopeHint: "Session rules are limited to this conversation. Creating, changing or removing a model or global rule also affects other conversations.",
    sharedScope: "This scope applies across conversations. Choose the current session to limit its effect.",
    removeTitle: "Remove this rule?",
    removeHint: "The remaining rules or original policy will apply. New unmatched errors will be recorded again.",
    missingHistory: "No visible history. Without a record or summary, you need a new occurrence to recreate this rule.",
    confirmRemove: "Remove rule",
    cancelRemove: "Cancel removal",
    removeRule: "Remove {scope} rule",
    removed: "Rule removed. The remaining rules now determine what applies.",
    allTargets: "All sessions and models",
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
  const query = '?compact=1&errors=1'+(sessionId?'&session='+encodeURIComponent(sessionId):'');
  const {data,readError,busy,submit,refresh} = useRetryView(query, 5000, sessionId, 'inbox');
  const [error,setError]=useState(''),[filters,setFilters]=useState({}),[tab,setTab]=useState('pending');
  const [confirmation,setConfirmation]=useState(null),[notice,setNotice]=useState(''),[page,setPage]=useState(0);
  const [confirmationError,setConfirmationError]=useState('');
  const removing=confirmation?.input.op==='remove-error-rule';
  const listRef=useRef(null);
  const save=async input=>{
    setError('');setNotice('');setConfirmationError('');
    try {
      const visibility=input.op==='ignore-error'||input.op==='restore-error';
      const revision = visibility ? data?.visibilityRevision : input.revision ?? data?.revision;
      await submit(input.op==='sync-errors' ? input : {...input,revision});
      setNotice(input.op==='ignore-error'?'已移入“已忽略”，后续此类错误也会收起；重试规则未改变。'
        :input.op==='restore-error'?'已取消忽略，未配置的保留期内记录会回到待配置；已配置规则不变。'
        :input.op==='sync-errors'?'已读取本会话最近的错误；未恢复运行。':input.op==='remove-error-rule'?t('removed'):
          input.op==='edit-error-rule'?t('ruleChanged'):t('ruleSaved'));
      confirmation?.onDone?.();
      setConfirmation(null);return true;
    }
    catch(e){
      if (confirmation) setConfirmationError(e.message);
      else setError(e.message);
      return false;
    }
  };
  const confirm = choice => {
    setConfirmationError('');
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
    h('div',{className:'drm-heading'},h('div',null,h('h3',null,'错误收件箱'),h('p',{className:'drm-muted'},'默认只显示尚未配置的错误。忽略和恢复会影响所有对话的列表，不改变重试策略。'))),
    h('div',{className:'drm-error-tabs'},...Object.entries({pending:'待配置',rules:t('configured'),ignored:'已忽略'}).map(([key,label])=>
      h('button',{type:'button',key,'aria-label':label,'aria-pressed':tab===key,onClick:()=>{setTab(key);changePage(0);}},label+' · '+(key==='rules'?(data?.rules.length??0):(data?.views?.[key]?.length??0))))),
    h(ErrorText,{text:error||readError||data?.collectionError}),
    h('div',{className:'drm-error-toolbar'},h('input',{type:'search','aria-label':searchLabel,placeholder:searchLabel,
      value:filter.text,onChange:e=>updateFilter({text:e.target.value})}),
      sessionId?h('button',{type:'button',disabled:busy,onClick:()=>save({op:'sync-errors',sessionId})},'读取本会话已有错误'):null,
      h('button',{type:'button',disabled:busy,onClick:()=>{setError('');refresh();}},'刷新错误')),
    busy || notice ? h('p',{className:'drm-muted',role:'status'},busy?'正在处理…':notice):null,
    !data?(readError ? null : h('p',{role:'status'},'正在读取错误…')):h(React.Fragment,null,
      ruleTab && h(React.Fragment,null,
        h(RuleFilters,{t,filter,update:updateFilter,count:total,total:available,filtered}),
        h('p',{className:'drm-help'},t('ruleHelp')+' '+t('activeRules')),
        sessionId && h('p',{className:'drm-help'},t('ruleScopeHint'))),
      total>INBOX_PAGE_SIZE && h(InboxPages,{page:currentPage,total,onChange:changePage,busy}),
      h('div',{ref:listRef,className:'drm-inbox-list','data-testid':tab==='rules'?'retry-error-rules':'retry-error-families'},
        !total && h('p',{className:'drm-empty'},filtered?t('none'):ruleTab?t('noRules'):tab==='ignored'?'没有已忽略的错误。':'没有待配置的错误。'),
        ...items.slice(currentPage*INBOX_PAGE_SIZE,(currentPage+1)*INBOX_PAGE_SIZE).map(item=>ruleTab
          ? data.ruleInfo?.[item.id]
            ? h(SavedRuleCard,{key:item.id,rule:item,info:data.ruleInfo[item.id],rules:data.rules,revision:data.revision,busy,onSave:save,onConfirm:confirm,t})
            : h(ErrorText,{key:item.id,text:t('reloadRules')})
          :h(ErrorFamilyCard,{key:tab+item.familyKey,family:item,rules:data.rules,sessionId,busy,onSave:save,onConfirm:confirm,view:tab,t})))),
    h('p',{className:'drm-foot'},'规则只匹配选中的具体错误。记录最多保留 30 天、1000 次。忽略不会改变重试策略，每类仅保留最近一条脱敏摘要，最多 500 类。'),
    h(Modal,{open:!!confirmation,onClose:()=>{if(!busy)setConfirmation(null);},className:'drm-confirm',
      title:removing?t('removeTitle'):'确认放行错误重试',closeLabel:removing?t('cancelRemove'):'取消放行'},
      confirmation?h('div',{className:'drm-panel drm-confirm-body'},
        h('p',null,removing?t('removeHint'):'仅允许下列具体错误重试。放行不会恢复密钥或配额，每次重试可能产生费用。'),
        h('p',{className:'drm-muted'},'作用范围：'+(confirmation.targetLabel ?? (confirmation.input.scope==='session'?'会话 '+confirmation.input.sessionId:
          confirmation.input.scope==='model'?confirmation.group.provider+' / '+confirmation.group.model+'（所有对话）':'全局（所有对话和模型）'))),
        h('pre',{className:'drm-error-message'},confirmation.group.error.code+' · '+confirmation.group.error.message),
        removing ? !confirmation.hasHistory && h('p',{className:'drm-warning'},t('missingHistory')) : h(React.Fragment,null,
          (confirmation.group.ruleFingerprint || confirmation.group.error.message.includes('[金额] required')) && h('p',{className:'drm-warning'},t('quotaHint')),
          h('p',{className:'drm-muted'},'仍遵守已有次数、间隔与取消；不会重跑已结束轮次。')),
        h(ErrorText,{text:confirmationError}),
        h('button',{type:'button',disabled:busy,onClick:()=>setConfirmation(null)},'取消'),
        h('button',{type:'button',className:removing?'drm-danger':'drm-primary',disabled:busy,
          onClick:()=>save(removing?confirmation.input:{...confirmation.input,confirmRisk:true})},
          removing?t('confirmRemove'):'确认仅放行此错误')):null));
}

function RetryProgress({active,busy,onCancel}) {
  const [now,setNow] = useState(Date.now);
  useEffect(()=>{
    if (active.phase !== 'waiting') return;
    setNow(Date.now());
    const timer = setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[active.until,active.phase]);
  const seconds = Math.max(0, Math.ceil((active.until - now)/1000));
  return h('div',{className:'drm-running'},
    h('div',{className:'drm-setting-line'},h('strong',null,active.phase==='waiting'?'等待重试':'正在重试'),
      h('span',null,'第 '+active.retry+' / '+active.maxRetries+' 次')),
    h('progress',{max:active.maxRetries,value:active.retry,'aria-label':'当前重试进度'}),
    h('div',{className:'drm-setting-line'},h('span',{className:'drm-caption'},active.code,
      active.phase==='waiting' && seconds>0 ? ' · 约 '+seconds+' 秒后重试' : ''),
      h('button',{type:'button',className:'drm-danger',disabled:busy,onClick:onCancel},'取消本次重试')),
    h('p',{className:'drm-help'},'取消将停止本轮，保留排队消息。'));
}

function SessionControl({sessionId, useSession, useProjection, t}) {
  const running = useSession(state=>state.running);
  const opened = useSession(state=>state.openState === 'open');
  const route = useProjection('modelSelection', state=>JSON.stringify([opened, state?.next?.provider, state?.next?.model]));
  return h(SessionPanel,{key:sessionId,sessionId,running,route,t});
}
function SessionPanel({sessionId, running, route, t}) {
  const [panel, setPanel] = useState('');
  const {data,error,busy,save,saved,refresh} = useData(sessionId,running,route);
  const session = data?.session;
  const label = session?.active ? '重试 '+session.active.retry+'/'+session.active.maxRetries : session ? (session.maxRetries===0?'重试已关':'重试 '+session.maxRetries+' 次') : '重试设置';
  const choose = maxRetries=>save({op:'session',sessionId,maxRetries});
  const close = ()=>setPanel('');
  const openSettings = ()=>{setPanel('settings');refresh();};
  return h(React.Fragment, null, h('style', null, CSS),
    h('button',{type:'button',className:'drm-trigger','aria-label':'当前对话重试设置','aria-haspopup':'dialog','aria-expanded':!!panel,
      'data-running':!!session?.active,'data-testid':'retry-session-trigger',
      title:session?'当前对话重试设置 · '+SOURCE[session.source]+' · '+label:'当前对话重试设置',onClick:openSettings},label),
    panel==='settings' && h(Modal,{open:true,onClose:close,title:'当前对话重试设置',closeLabel:'关闭重试设置',className:'drm-session-modal'},
      h('div',{className:'drm-panel drm-session-body','data-testid':'retry-session-dialog'},
        h(ErrorText,{text:error}),
        !session && !error && h('p',{role:'status'},'正在读取本对话配置…'),
        error && h('button',{type:'button',disabled:busy,onClick:refresh},'重新读取'),
        session && h(React.Fragment,null,
          h('div',{className:'drm-session-caption'},
            h('div',{className:'drm-model'},h('strong',null,session.model||'尚未选择模型'),h('small',null,session.provider||'')),
            h('span',{className:'drm-current','data-off':session.maxRetries===0},session.maxRetries?'最多重试 '+session.maxRetries+' 次':'已关闭重试')),
          session.active && h(RetryProgress,{active:session.active,busy,onCancel:()=>save({op:'cancel',sessionId,retryId:session.active.retryId})}),
          h('h3',null,'本对话重试次数'),
          h(Choices,{choices:COUNT_CHOICES,value:session.override,onChange:choose,disabled:busy,label:'快捷选择本对话重试次数'}),
          h('div',{className:'drm-row'},h('span',{className:'drm-caption'},'完整选项 · 0–100 次'),
            h(RetrySelect,{label:'本对话重试次数',value:session.override,disabled:busy,onChange:choose,inherit:'继承上级设置'})),
          h('p',{className:'drm-muted','data-testid':'retry-effective'},'当前生效：'+SOURCE[session.source]+' · '+session.maxRetries+' 次 · '+(session.retryIntervalMs===null?'继承提供商间隔':'间隔 '+session.retryIntervalMs/1000+' 秒')),
          h('p',{className:'drm-help'},'选择后自动保存，仅影响本对话的新步骤。'),
          h('div',{className:'drm-actionbar'},
            h('span',{className:'drm-feedback',role:'status'},busy?'正在保存…':saved.session || saved.cancel),
            h('button',{type:'button',onClick:()=>setPanel('errors')},'错误收件箱与规则'))))),
    panel==='errors' && h(Modal,{open:true,onClose:close,title:'本会话错误收件箱',closeLabel:'关闭错误收件箱',className:'drm-inbox-modal',contentClassName:'drm-inbox-content'},
      h('div',{className:'drm-panel'},h('button',{type:'button',onClick:openSettings},'← 返回重试设置'),h(ErrorInbox,{sessionId,t}))));
}

function RetryIcon({size}) {
  return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.8,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':true},
    h('path',{d:'M20 9a8.5 8.5 0 1 0 .4 5M20 3v6h-6M12 7v5l3 2'}));
}
function apply(ctx) {
  ctx.effect(()=>ctx.locale.register(FILTER_NS, FILTER_TEXT), 'retry-manager: rule filters');
  ctx.slots.inject('settings.section',()=>ctx.slots.register({name:'settings.section',id:'dsh-retry-manager',order:45,locale:FILTER_NS,label:()=> '请求重试'},SettingsCard));
  ctx.slots.inject('settings.section.icon',()=>ctx.slots.register({name:'settings.section.icon',id:'dsh-retry-manager'},RetryIcon));
  ctx.slots.inject('conversation.session.header.utilities',()=>ctx.slots.register({name:'conversation.session.header.utilities',id:'dsh-retry-manager',order:25,locale:FILTER_NS},SessionControl));
}
