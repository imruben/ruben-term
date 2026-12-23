// ruben-term · the window: tabs, panes, the side panels and the command palette.
// The Go side (window.go.main.App) owns the shells; this side draws them with xterm.js.
//
// A tab holds one or more panes. The layout of a tab is its DOM: a .leaf is a pane,
// a .split[data-dir=row|col] holds leaves and splits with a .gutter between each two,
// and flex-grow is the share of the space each one takes.
'use strict';

const api = window.go.main.App;
const rt = window.runtime;
const $ = (id) => document.getElementById(id);

const THEMES = {
  dark: {
    background: '#0f1012', foreground: '#d4d7dd', cursor: '#e6b450', cursorAccent: '#0f1012',
    selectionBackground: 'rgba(230, 180, 80, 0.28)', selectionInactiveBackground: 'rgba(230, 180, 80, 0.16)',
    black: '#23262b', red: '#ef6b73', green: '#9ccf7a', yellow: '#e6b450',
    blue: '#6cb0f5', magenta: '#c792ea', cyan: '#5ccfe6', white: '#c5c9d1',
    brightBlack: '#666d79', brightRed: '#ff8a90', brightGreen: '#b8e394', brightYellow: '#ffcc66',
    brightBlue: '#8cc4ff', brightMagenta: '#d9a9ff', brightCyan: '#7fe3f5', brightWhite: '#f0f2f5',
  },
  light: {
    background: '#fbfaf8', foreground: '#2b2d31', cursor: '#b8730a', cursorAccent: '#fbfaf8',
    selectionBackground: 'rgba(184, 115, 10, 0.24)', selectionInactiveBackground: 'rgba(184, 115, 10, 0.14)',
    black: '#2b2d31', red: '#c4342d', green: '#3d7a1f', yellow: '#9a6a00',
    blue: '#2161c7', magenta: '#8a3fc0', cyan: '#0f7c8c', white: '#8a8f98',
    brightBlack: '#6b7079', brightRed: '#d9453d', brightGreen: '#4c8f29', brightYellow: '#b07d00',
    brightBlue: '#2f74e0', brightMagenta: '#9d52d6', brightCyan: '#1590a3', brightWhite: '#c5c9d1',
  },
};

let boot = null;          // what Bootstrap() said: platform, config, profiles
let cfg = null;
let isMac = false;
let fontSize = 13;
const tabs = [];          // { key, el, view, panes: [], focused, zoomed }
let activeTab = null;
const bySession = new Map();   // session id → pane
const early = new Map();       // output that arrived before its pane knew its session id
const exited = new Map();      // session id → exit code, for an end that came that early too
const byLeaf = new WeakMap();  // .leaf element → pane
let seq = 0;

// the pane you are typing in
const cur = () => (activeTab ? activeTab.focused : null);
const allPanes = () => tabs.flatMap((t) => t.panes);

// what the side panels and the palette know, per profile
const cache = new Map();  // profileId → { ports, ssh, projects }
const known = (pid) => {
  if (!cache.has(pid)) cache.set(pid, { ports: null, ssh: null, projects: null });
  return cache.get(pid);
};

// ───────────────────────── helpers ─────────────────────────

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

function icon(path, size) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${size || 16} ${size || 16}`);
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
}

let toastTimer = 0;
// act: { label, run }, a button in it.
function toast(msg, info, act) {
  const t = $('toast');
  t.textContent = String(msg && msg.message ? msg.message : msg);
  if (act) t.append(el('button', { type: 'button', class: 'btn small', text: act.label, onclick: () => { t.hidden = true; act.run(); } }));
  t.classList.toggle('info', !!info);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, act ? 10000 : info ? 2500 : 6000);
}

function decode(b64) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(b64);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const profile = (id) => boot.profiles.find((p) => p.id === id);
const shortPath = (p) => (p || '').replace(/^\/(home|Users)\/[^/]+/, '~');
const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";   // quoted for a posix shell

function stored(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* not kept, that is all */ }
}

// ───────────────────────── theme and font ─────────────────────────

const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
function themeName(theme = cfg.theme) {
  if (theme === 'light') return 'light';
  if (theme === 'system') return systemDark.matches ? 'dark' : 'light';
  return 'dark';
}
function termTheme() {
  return Object.assign({}, THEMES[themeName()], cfg.colors || {});
}
function applyLook() {
  document.documentElement.dataset.theme = themeName();
  const theme = termTheme();
  document.documentElement.style.setProperty('--bg', theme.background);
  for (const p of [...allPanes(), ...jobPanes()]) {
    p.term.options.theme = theme;
    p.term.options.fontFamily = cfg.fontFamily;
    p.term.options.fontSize = fontSize;
    p.term.options.lineHeight = cfg.lineHeight;
    p.term.options.scrollback = cfg.scrollback;
    p.term.options.cursorBlink = cfg.cursorBlink;
    fitPane(p);
  }
  if (git.view && git.diff && !git.dirty) buildEditor(false);
}
systemDark.addEventListener('change', () => { if (cfg && cfg.theme === 'system') applyLook(); });

function zoomText(delta) {
  fontSize = delta === 0 ? cfg.fontSize : Math.min(40, Math.max(6, fontSize + delta));
  applyLook();
}

// ───────────────────────── panes ─────────────────────────

function fitPane(p) {
  if (!p.el.isConnected || p.el.clientWidth < 20 || p.el.clientHeight < 20) return;
  try { p.fit.fit(); } catch (_) { /* not laid out yet */ }
}

// every pane refits when its box changes: the window, a split, a gutter, the side panel
const resizes = new ResizeObserver((entries) => {
  requestAnimationFrame(() => {
    for (const e of entries) {
      const p = byLeaf.get(e.target);
      if (p && !p.gone) fitPane(p);
    }
  });
});

// Creates a pane of a tab: its box and its terminal. The caller puts p.el in the
// layout and then calls startPane.
function makePane(tab, opts) {
  const prof = profile(opts.profileId);
  const term = new Terminal({
    allowProposedApi: true,
    fontFamily: cfg.fontFamily,
    fontSize,
    lineHeight: cfg.lineHeight,
    scrollback: cfg.scrollback,
    cursorBlink: cfg.cursorBlink,
    cursorStyle: 'bar',
    cursorInactiveStyle: 'outline',
    theme: termTheme(),
    macOptionIsMeta: true,
    macOptionClickForcesSelection: true,   // ⌥-drag selects text even when a program owns the mouse
    rightClickSelectsWord: false,
    drawBoldTextInBrightColors: false,
    minimumContrastRatio: 1,
    windowsPty: boot.platform === 'windows' ? { backend: 'conpty', buildNumber: boot.windowsBuild } : undefined,
  });
  const p = {
    key: ++seq, id: null, tab, profileId: opts.profileId, el: el('div', { class: 'leaf' }), host: el('div', { class: 'host' }),
    term, fit: new FitAddon.FitAddon(), search: new SearchAddon.SearchAddon(),
    label: opts.label || prof.name, title: '', cwd: opts.cwd || '',
    unacked: 0, born: Date.now(), dead: false, gone: false,
    // for the next start: an id for what it shows (screens.json), what it is running
    uid: opts.uid || Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
    running: '', dirty: false, serialize: new SerializeAddon.SerializeAddon(),
    restore: opts.restore || null,
  };
  p.el.style.flexGrow = '1';
  p.name = opts.name || '';
  p.head = el('div', { class: 'pane-head' }, el('span', { class: 'mark' }), nameBox());
  p.head.addEventListener('mousedown', (ev) => { if (ev.target.tagName !== 'INPUT') { ev.preventDefault(); focusPane(p); } });
  p.head.addEventListener('dblclick', () => renamePane(p));
  p.el.append(p.head, p.host);
  byLeaf.set(p.el, p);
  tab.panes.push(p);
  term.loadAddon(p.fit);
  term.loadAddon(p.search);
  term.loadAddon(p.serialize);
  term.loadAddon(new WebLinksAddon.WebLinksAddon((ev, uri) => { api.OpenURL(uri).catch(toast); }));
  try {
    term.loadAddon(new Unicode11Addon.Unicode11Addon());
    term.unicode.activeVersion = '11';
  } catch (_) { /* widths fall back to Unicode 6 */ }
  return p;
}

// Opens the terminal of a pane that is already in the layout and starts its shell.
async function startPane(p, opts) {
  const term = p.term;
  term.open(p.host);
  try {
    const gl = new WebglAddon.WebglAddon();
    gl.onContextLoss(() => gl.dispose());   // falls back to the DOM renderer
    term.loadAddon(gl);
  } catch (_) { /* no WebGL: the DOM renderer draws */ }
  resizes.observe(p.el);

  term.textarea.addEventListener('focus', () => setFocused(p));
  term.attachCustomKeyEventHandler((ev) => onTermKey(p, ev));
  term.onData((data) => {
    if (p.dead) { closePane(p); return; }
    if (p.id) {
      p.sentInput = true;
      if (p.job && data === '\x03') p.job.stopAsked = Date.now();
      api.Write(p.id, data);
    }
  });
  term.onBinary((data) => { if (p.id) { p.sentInput = true; api.WriteBinary(p.id, btoa(data)); } });
  term.onResize(({ cols, rows }) => { if (p.id) api.Resize(p.id, cols, rows); });
  term.onTitleChange((title) => {
    // Windows shells call themselves by their full path: keep the program's name
    const exe = /^.*[\\/]([^\\/]+)\.exe$/i.exec(title);
    paneTitle(p, exe ? exe[1] : title);
  });
  term.onBell(() => { if (p.tab !== activeTab) p.tab.el.classList.add('bell'); });
  term.onSelectionChange(() => {
    if (cfg.copyOnSelect && term.hasSelection()) rt.ClipboardSetText(term.getSelection());
  });
  // OSC 7: the shell says which folder it is in → new tabs, splits and launchers open there
  term.parser.registerOscHandler(7, (data) => {
    const m = /^file:\/\/[^/]*(\/.*)$/.exec(data);
    if (m) {
      const was = p.cwd;
      try { p.cwd = decodeURIComponent(m[1]); } catch (_) { p.cwd = m[1]; }
      renderTab(p.tab);
      if (p === cur() && p.cwd !== was) gitSoon(true);
    }
    return true;
  });
  // OSC 7777 (ruben-term's zsh): "run;<command>" when a command starts, "idle" at the prompt
  term.parser.registerOscHandler(7777, (data) => {
    const was = p.running;
    if (data === 'idle') p.running = '';
    else if (data.startsWith('run;')) p.running = data.slice(4).trim();
    if (p.running !== was) saveSoon();
    if (data === 'idle' && was && p.tab === activeTab) gitSoon(true);   // a command ended: files may have changed
    return true;
  });
  // OSC 52: programs that own the mouse (Claude Code, opencode, vim, tmux…) copy by sending
  // "<targets>;<base64 text>". Reading the clipboard back ("?") is refused on purpose.
  term.parser.registerOscHandler(52, (data) => {
    const i = data.indexOf(';');
    if (i < 0) return true;
    const b64 = data.slice(i + 1);
    if (b64 === '?') return true;
    try {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      rt.ClipboardSetText(new TextDecoder().decode(bytes));
    } catch (_) { /* not valid base64: ignore */ }
    return true;
  });
  p.el.addEventListener('contextmenu', (ev) => {   // right click: copy the selection, or paste
    ev.preventDefault();
    if (term.hasSelection()) copySelection(p); else paste(p);
  });

  fitPane(p);
  if (opts.screen) {               // what it showed when the app was closed
    term.write(opts.screen);
    term.write('\r\n\x1b[2m── restored · ' + new Date(opts.savedAt || Date.now()).toLocaleString() + ' ──\x1b[0m\r\n');
  }
  p.running = opts.run || '';
  p.restored = !!opts.restored;
  p.plan = { cwd: opts.cwd || '', run: opts.run || '', typed: opts.typed || '' };   // to start it again
  await startShell(p, opts);
}

// Restored panes of one shell start one after another, each once the one before has
// printed something: a stopped WSL asked for many shells at once can leave some of
// them hanging, with nothing on screen and deaf to the keyboard.
const startGates = new Map();
async function startTurn(profileId) {
  const before = startGates.get(profileId);
  let done;
  const mine = new Promise((r) => { done = r; });
  startGates.set(profileId, mine);
  await before;
  // Count from the start of this turn. Starting all timers at enqueue time
  // released every waiting pane together during a slow WSL boot.
  const timer = setTimeout(release, 10000);
  function release() {
    clearTimeout(timer);
    if (startGates.get(profileId) === mine) startGates.delete(profileId);
    done();
  }
  return release;
}

// Starts the shell of a pane whose terminal is already open.
async function startShell(p, opts) {
  const term = p.term;
  term.write('\x1b[2mstarting ' + profile(p.profileId).name + '…\x1b[0m');
  const release = p.restored ? await startTurn(p.profileId) : null;
  if (p.gone) { release?.(); return; }
  p.born = Date.now();
  p.heard = false;
  p.sentInput = false;
  p.release = release;
  p.unacked = 0;
  try {
    const id = p.job && p.job.target.compose ? await api.ComposeRun(p.profileId, p.job.target.compose, term.cols, term.rows)
      : p.job ? await api.MakeRun(p.profileId, p.job.root, p.job.target, term.cols, term.rows)
      : await api.NewSession(p.profileId, opts.cwd || '', opts.run || '', opts.typed || '', term.cols, term.rows);
    if (p.gone) { api.CloseSession(id); early.delete(id); exited.delete(id); return; }   // closed while it was starting
    p.id = id;
    bySession.set(id, p);
    term.write('\x1b[2K\r');
    // A fresh ConPTY clears the viewport. Move the saved lines just above it
    // before delivering even the first buffered bytes from the new console.
    if (p.restored && boot.platform === 'windows') {
      term.write('\r\n'.repeat(term.rows - 1) + '\x1b[H');
    }
    for (const chunk of early.get(id) || []) feed(p, chunk);
    early.delete(id);
    // It may have ended before we knew its id (a shell that fails right away, which
    // happens most when a restore starts many at once): without this the pane would
    // stay attached to nothing, deaf to the keyboard.
    if (exited.has(id)) { const code = exited.get(id); exited.delete(id); sessionEnded(p, code); return; }
    api.Resize(id, term.cols, term.rows);
    // A shell that says nothing at all for a long time is stuck (WSL that was still
    // starting): offer to start it again.
    setTimeout(() => {
      if (p.id !== id || p.heard || p.gone || p.job) return;   // a make target may be quiet
      if (p.profileId.startsWith('wsl:') && canRetry(p)) {
        p.retried = true;
        restartShell(p);
        return;
      }
      p.retryButton = el('button', { class: 'btn retry-shell', text: 'Shell not answering · Restart shell', onclick: () => {
        if (p.id === id && !p.gone) { p.term.focus(); restartShell(p); }
      } });
      p.el.append(p.retryButton);
    }, 20000);
  } catch (err) {
    if (p.job) {
      term.write('\x1b[2K\r\x1b[31m' + String(err && err.message ? err.message : err).replace(/\n/g, '\r\n') + '\x1b[0m');
      jobEnded(p, 1);
      return;
    }
    p.dead = true;
    term.write('\x1b[2K\r\x1b[31m' + String(err && err.message ? err.message : err).replace(/\n/g, '\r\n') +
      '\x1b[0m\r\n\x1b[2mpress a key to close\x1b[0m');
  } finally {
    if (!p.id) release?.();
  }
}

function canRetry(p) {
  return p.restored && !p.retried && !p.plan.run && !p.sentInput;
}

// Recovery always opens a plain shell: a launcher may already have run.
function restartShell(p) {
  const id = p.id;
  p.retryButton?.remove();
  p.release?.();
  if (id) { bySession.delete(id); api.CloseSession(id); }
  p.id = null;
  p.running = '';
  p.term.write('\r\n');
  startShell(p, { cwd: p.plan.cwd, typed: p.plan.typed });
}

function hasScreenText(term) {
  const buf = term.buffer.active;
  for (let i = 0; i < term.rows; i++) {
    if (buf.getLine(buf.baseY + i)?.translateToString(true).trim()) return true;
  }
  return false;
}

function feed(p, bytes) {
  const id = p.id;
  p.dirty = true;
  p.term.write(bytes, () => {
    if (p.gone || p.id !== id) return;
    // ConPTY can send only mode switches and cursor controls before WSL starts.
    if (!p.heard && (boot.platform !== 'windows' || hasScreenText(p.term))) {
      p.heard = true;
      p.release?.();
      p.retryButton?.remove();
    }
    p.unacked += bytes.length;
    if (p.unacked >= 65536 && p.id) {     // tell the Go side what has been drawn (flow control)
      api.Ack(p.id, p.unacked);
      p.unacked = 0;
    }
  });
}

// The pane that has the keyboard: bookkeeping only (the terminal already has the focus).
function setFocused(p) {
  const tab = p.tab;
  if (tab === activeTab) seePane(p);
  if (tab.focused === p && p.el.classList.contains('focused')) return;
  const before = cur() && cur().profileId;
  for (const q of tab.panes) q.el.classList.toggle('focused', q === p);
  tab.focused = p;
  renderTab(tab);
  if (tab === activeTab && before !== p.profileId) refreshPanel();
  else if (tab === activeTab) gitSoon();
}
function focusPane(p) {
  setFocused(p);
  p.term.focus();
}

// Splits the pane you are in. dir "row": side by side · "col": one above the other.
// The new pane opens in the same folder, with the same shell.
function splitPane(dir) {
  const p = cur();
  if (!p) return;
  const tab = p.tab;
  unzoom(tab);
  const np = makePane(tab, { profileId: p.profileId, cwd: p.cwd });
  const parent = p.el.parentElement;
  if (parent.classList.contains('split') && parent.dataset.dir === dir) {
    const half = String((parseFloat(p.el.style.flexGrow) || 1) / 2);   // share the space of this one
    p.el.style.flexGrow = half;
    np.el.style.flexGrow = half;
    p.el.after(gutter(), np.el);
  } else {
    const split = el('div', { class: 'split', 'data-dir': dir });
    split.style.flexGrow = p.el.style.flexGrow || '1';
    p.el.replaceWith(split);
    p.el.style.flexGrow = '1';
    split.append(p.el, gutter(), np.el);
  }
  tab.view.classList.toggle('multi', tab.panes.length > 1);
  renderTab(tab);
  startPane(np, { cwd: p.cwd });
  focusPane(np);
}

// The line between two panes: drag it to resize them, double click to make them equal.
function gutter() {
  const g = el('div', { class: 'gutter' });
  g.addEventListener('pointerdown', (ev) => {
    const a = g.previousElementSibling;
    const b = g.nextElementSibling;
    const row = g.parentElement.dataset.dir === 'row';
    const sa = row ? a.offsetWidth : a.offsetHeight;
    const total = sa + (row ? b.offsetWidth : b.offsetHeight);
    const grow = (parseFloat(a.style.flexGrow) || 1) + (parseFloat(b.style.flexGrow) || 1);
    const from = row ? ev.clientX : ev.clientY;
    const min = Math.min(80, total / 2);
    g.setPointerCapture(ev.pointerId);
    g.classList.add('drag');
    const move = (e) => {
      const na = Math.max(min, Math.min(total - min, sa + (row ? e.clientX : e.clientY) - from));
      a.style.flexGrow = String(grow * na / total);
      b.style.flexGrow = String(grow * (total - na) / total);
    };
    const up = () => {
      g.classList.remove('drag');
      g.removeEventListener('pointermove', move);
      g.removeEventListener('pointerup', up);
      g.removeEventListener('pointercancel', up);
      saveSoon();
      if (cur()) cur().term.focus();
    };
    g.addEventListener('pointermove', move);
    g.addEventListener('pointerup', up);
    g.addEventListener('pointercancel', up);
    ev.preventDefault();
  });
  g.addEventListener('dblclick', () => {
    for (const c of g.parentElement.children) if (!c.classList.contains('gutter')) c.style.flexGrow = '1';
    saveSoon();
  });
  return g;
}

function closePane(p) {
  if (p.gone) return;
  if (p.job) forgetJob(p.job);
  const tab = p.tab;
  p.gone = true;
  p.release?.();
  if (p.id) { bySession.delete(p.id); api.CloseSession(p.id); p.id = null; }
  resizes.unobserve(p.el);
  tab.panes.splice(tab.panes.indexOf(p), 1);
  if (!tab.panes.length) {       // the last pane takes the tab with it
    p.term.dispose();
    closeTab(tab);
    return;
  }
  if (tab.zoomed) unzoom(tab);
  // the pane to go to: the one that was next to this one
  const near = nearest(p, tab.panes);
  const parent = p.el.parentElement;
  const prev = p.el.previousElementSibling;
  const g = prev && prev.classList.contains('gutter') ? prev : p.el.nextElementSibling;
  if (g && g.classList.contains('gutter')) g.remove();
  p.term.dispose();
  p.el.remove();
  if (parent.classList.contains('split')) {     // a split with one thing left is that thing
    const kids = [...parent.children].filter((c) => !c.classList.contains('gutter'));
    if (kids.length === 1) {
      kids[0].style.flexGrow = parent.style.flexGrow || '1';
      parent.replaceWith(kids[0]);
    }
  }
  tab.view.classList.toggle('multi', tab.panes.length > 1);
  if (tab.focused === p) {
    tab.focused = near;
    if (tab === activeTab) focusPane(near); else setFocused(near);
  }
  renderTab(tab);
}

const centre = (r) => [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
function nearest(p, panes) {
  const [x, y] = centre(p.el.getBoundingClientRect());
  let best = panes[0];
  let bestD = Infinity;
  for (const q of panes) {
    const [qx, qy] = centre(q.el.getBoundingClientRect());
    const d = Math.hypot(qx - x, qy - y);
    if (d < bestD) { best = q; bestD = d; }
  }
  return best;
}

// Moves to the pane on that side: the closest one, preferring the one facing this one.
// False when there is none.
function focusSide(dx, dy) {
  const p = cur();
  if (!p || p.tab.panes.length < 2) return false;
  const zoomed = p.tab.zoomed;
  unzoom(p.tab);
  const r = p.el.getBoundingClientRect();
  let best = null;
  let bestScore = Infinity;
  for (const q of p.tab.panes) {
    if (q === p) continue;
    const s = q.el.getBoundingClientRect();
    let gap;
    let overlap;
    if (dx) {
      gap = dx > 0 ? s.left - r.right : r.left - s.right;
      overlap = Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top);
    } else {
      gap = dy > 0 ? s.top - r.bottom : r.top - s.bottom;
      overlap = Math.min(r.right, s.right) - Math.max(r.left, s.left);
    }
    if (gap < -2) continue;                       // not on that side
    const score = gap + (overlap > 0 ? 0 : 100000) - overlap / 1000;
    if (score < bestScore) { best = q; bestScore = score; }
  }
  if (best) focusPane(best);
  else if (zoomed === p) toggleZoom();    // nowhere to go: stay as it was
  return !!best;
}
function focusNext(delta) {
  const p = cur();
  if (!p || p.tab.panes.length < 2) return;
  unzoom(p.tab);
  // in the order they are on screen
  const order = [...p.tab.view.querySelectorAll('.leaf')].map((e) => byLeaf.get(e));
  focusPane(order[(order.indexOf(p) + delta + order.length) % order.length]);
}

// One pane over the whole tab, and back.
function toggleZoom() {
  const p = cur();
  if (!p) return;
  const tab = p.tab;
  if (tab.zoomed) { unzoom(tab); return; }
  if (tab.panes.length < 2) return;
  tab.zoomed = p;
  tab.view.classList.add('zoomed');
  p.el.classList.add('zoom');
  renderTab(tab);
}
function unzoom(tab) {
  if (!tab.zoomed) return;
  tab.zoomed.el.classList.remove('zoom');
  tab.view.classList.remove('zoomed');
  tab.zoomed = null;
  renderTab(tab);
}

// ───────────────────────── tabs ─────────────────────────

// What a pane is called: the name you gave it, else what its program says. Claude Code
// puts the subject of the conversation in the title, after a sign: a turning circle
// while it works (other AI tools use dots), ✳ while it waits for you.
const WORKING = /^[\u25d0-\u25d3\u2800-\u28ff]\s+/;
const WAITING = /^\u2733\ufe0f?\s+/;
function paneInfo(p) {
  const raw = p.title || p.label;
  const text = raw.replace(WORKING, '').replace(WAITING, '').trim() || p.label;
  const claude = WAITING.test(raw) || progName(p.running) === 'claude' || (WORKING.test(raw) && p.claude);
  const auto = text === 'Claude Code' ? 'Claude' : text;
  const folder = p.cwd ? baseName(p.cwd) || p.cwd : '';
  return {
    auto, name: p.name || auto, claude, working: WORKING.test(raw), asks: !!p.asks,
    where: folder && folder !== auto && !(auto === '~' && !claude) ? folder : profile(p.profileId)?.name || '',
    // under a name you gave: what it is really doing
    topic: p.name && p.name !== auto ? auto : '',
  };
}
function sayState(i) { return i.working ? 'Working' : i.asks ? 'Finished: it waits for you' : i.claude ? 'Waiting for you' : ''; }

// The title of a pane changed. Work that ends where you are not looking leaves a dot.
function paneTitle(p, title) {
  const was = p.title;
  p.title = title;
  if (WAITING.test(title)) p.claude = true;
  else if (!WORKING.test(title)) p.claude = false;
  if (WORKING.test(title)) p.asks = false;
  else if (WORKING.test(was) && WAITING.test(title) && !(document.hasFocus() && p === cur())) p.asks = true;
  if (was.replace(WORKING, '◐ ') === title.replace(WORKING, '◐ ')) return;     // only the circle turned
  renderTab(p.tab);
}
function seePane(p) {
  if (!p.asks) return;
  p.asks = false;
  renderTab(p.tab);
}

function stateMark(working, asks, claude) {
  if (working) return el('span', { class: 'run-st run' });
  if (asks) return el('span', { class: 'asks' });
  return claude ? svgEl(CLAUDE_ICON) : null;
}
function renderTab(tab) {
  saveSoon();
  const p = tab.focused;
  if (!p) return;
  const all = tab.panes.map(paneInfo);
  const i = paneInfo(p);
  const name = tab.name || i.name;
  const n = tab.panes.length;
  const mark = stateMark(all.some((x) => x.working), all.some((x) => x.asks), i.claude);
  tab.el.querySelector('.mark').replaceChildren(...(mark ? [mark] : []));
  tab.el.classList.toggle('asking', all.some((x) => x.asks));
  tab.el.querySelector('.title').textContent = name;
  tab.el.querySelector('.where').textContent = [i.where, tab.name && tab.name !== i.name ? i.name : i.topic].filter(Boolean).join(' · ');
  tab.el.querySelector('.panes').textContent = n > 1 ? (tab.zoomed ? `1/${n}` : String(n)) : '';
  tab.el.title = [name, ...(n > 1 ? all.map((x) => `· ${x.name}${sayState(x) ? ` (${sayState(x)})` : ''}`) : [i.auto !== name ? i.auto : '', sayState(i)]),
    p.cwd ? shortPath(p.cwd) : '', '', 'Double-click to rename'].filter((x, k, l) => x || k === l.length - 2).join('\n');
  if (n > 1) tab.panes.forEach((q, k) => renderPaneHead(q, all[k]));
}

// The strip on top of each pane of a split tab.
function renderPaneHead(p, i) {
  const mark = stateMark(i.working, i.asks, i.claude);
  p.head.querySelector('.mark').replaceChildren(...(mark ? [mark] : []));
  p.head.querySelector('.title').textContent = i.name;
  p.head.querySelector('.where').textContent = [i.where, i.topic].filter(Boolean).join(' · ');
  p.head.title = [i.name, i.topic, sayState(i), p.cwd ? shortPath(p.cwd) : '', 'Double-click to rename'].filter(Boolean).join('\n');
}

// Type the name in its place. An empty one goes back to the automatic name.
function rename(box, now, auto, done) {
  if (box.querySelector('input')) return;
  const inp = el('input', { type: 'text', class: 'rename', value: now, placeholder: auto, maxlength: '60', spellcheck: 'false', 'aria-label': 'Name' });
  let over = false;
  const end = (keep) => {
    if (over) return;
    over = true;
    const name = inp.value.trim();
    inp.remove();
    box.classList.remove('renaming');
    if (keep) done(name === auto ? '' : name);
  };
  inp.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
    ev.preventDefault();
    end(ev.key === 'Enter');
    if (cur()) cur().term.focus();
  });
  for (const e of ['click', 'dblclick', 'pointerdown']) inp.addEventListener(e, (ev) => ev.stopPropagation());
  inp.addEventListener('blur', () => end(true));
  box.classList.add('renaming');
  box.querySelector('.names').append(inp);
  inp.focus();
  inp.select();
}
function renameTab(tab) {
  const i = paneInfo(tab.focused);
  rename(tab.el, tab.name || i.name, i.name, (name) => { tab.name = name; renderTab(tab); });
}
function renamePane(p) {
  const i = paneInfo(p);
  rename(p.head, i.name, i.auto, (name) => { p.name = name; renderTab(p.tab); });
}
const nameBox = () => el('span', { class: 'names' }, el('span', { class: 'title' }), el('span', { class: 'where' }));

// A tab that is not in the tab bar yet: addTab() puts it there.
function makeTab(opts) {
  const tab = {
    key: ++seq, panes: [], focused: null, zoomed: null, name: opts.name || '',
    view: el('div', { class: 'tabview' }),
    el: el('div', { class: 'tab', role: 'tab', tabindex: '0' },
      el('span', { class: 'dot' }),
      el('span', { class: 'mark' }),
      nameBox(),
      el('span', { class: 'panes' }),
      el('button', { class: 'close', title: 'Close tab', 'aria-label': 'Close tab' }, icon('M4 4l8 8M12 4l-8 8'))),
  };
  tab.el.addEventListener('click', (ev) => {
    if (ev.target.closest('.close')) closeTab(tab); else activate(tab);
  });
  tab.el.addEventListener('dblclick', (ev) => { if (!ev.target.closest('.close')) renameTab(tab); });
  tab.el.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    openMenu(tab.el, [
      { label: 'Rename', run: () => { activate(tab); renameTab(tab); } },
      ...(tab.name ? [{ label: 'Use the automatic name', run: () => { tab.name = ''; renderTab(tab); } }] : []),
      { label: 'Close', run: () => closeTab(tab) },
    ]);
  });
  tab.el.addEventListener('auxclick', (ev) => { if (ev.button === 1) closeTab(tab); });
  tab.el.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') activate(tab); });
  return tab;
}
function addTab(tab) {
  $('tabs').append(tab.el);
  $('terms').append(tab.view);
  tabs.push(tab);
}

// Opens a tab. opts: profileId, cwd (a folder of that profile's machine), run (a
// command to start in it), label (the tab's name until the shell sets a title).
function openTab(opts) {
  opts = opts || {};
  const here = cur();
  const profileId = opts.profileId || (here && here.profileId) || boot.defaultProfile;
  if (!profile(profileId)) { toast('No shell to open'); return null; }

  const tab = makeTab(opts);
  addTab(tab);

  if (opts.layout) {               // a tab of the last run: its panes, splits and sizes
    const root = buildLayout(tab, opts.layout, profileId, opts.screens || {}, opts.savedAt);
    root.style.flexGrow = '1';
    tab.view.append(root);
    const leaves = [...tab.view.querySelectorAll('.leaf')].map((e) => byLeaf.get(e));
    tab.focused = leaves[opts.focused] || leaves[0];
    tab.view.classList.toggle('multi', leaves.length > 1);
    activate(tab);
    for (const q of leaves) {
      const r = q.restore || {};
      q.restore = null;
      startPane(q, Object.assign({ restored: true, cwd: q.cwd, screen: r.screen, savedAt: r.savedAt }, restartPlan(r.running, q.profileId)));
    }
    if (tab === activeTab) focusPane(tab.focused);   // its terminal exists only now
    return tab;
  }
  const p = makePane(tab, { profileId, cwd: opts.cwd, label: opts.label });
  tab.view.append(p.el);
  tab.focused = p;
  activate(tab);
  startPane(p, opts);
  if (tab === activeTab) focusPane(p);   // its terminal exists only now
  return tab;
}

// The DOM of a saved layout (see sessionState), with its panes made but not started.
// A shell this computer does not have becomes the default one.
function buildLayout(tab, node, fallbackProfile, screens, savedAt) {
  const grow = String(Number(node && node.grow) > 0 ? Number(node.grow) : 1);
  const kids = node && Array.isArray(node.children) ? node.children.filter(Boolean) : [];
  if (node && (node.split === 'row' || node.split === 'col') && kids.length) {
    if (kids.length === 1) {
      const only = buildLayout(tab, kids[0], fallbackProfile, screens, savedAt);
      only.style.flexGrow = grow;
      return only;
    }
    const split = el('div', { class: 'split', 'data-dir': node.split });
    split.style.flexGrow = grow;
    kids.forEach((k, i) => {
      if (i) split.append(gutter());
      split.append(buildLayout(tab, k, fallbackProfile, screens, savedAt));
    });
    return split;
  }
  const pane = (node && node.pane) || {};
  const profileId = profile(pane.profileId) ? pane.profileId : fallbackProfile;
  const uid = typeof pane.uid === 'string' && pane.uid ? pane.uid : undefined;
  const p = makePane(tab, {
    profileId, cwd: typeof pane.cwd === 'string' ? pane.cwd : '', uid, name: typeof pane.name === 'string' ? pane.name : '',
    restore: { screen: uid && typeof screens[uid] === 'string' ? screens[uid] : '', running: typeof pane.running === 'string' ? pane.running : '', savedAt },
  });
  p.el.style.flexGrow = grow;
  return p.el;
}

// What a restored pane does with the program that was running in it: a program of the
// launchers (Claude, opencode, your own) and ssh start again, Claude and opencode
// continuing their last conversation; anything else waits at the prompt for Enter.
const RESUMABLE = { claude: '--continue', opencode: '--continue' };
const AI_PROGRAMS = ['claude', 'opencode', 'gemini', 'codex', 'copilot', 'aider', 'cursor-agent', 'qwen', 'crush', 'amp', 'goose'];
const progName = (cmd) => (cmd.trim().split(/\s+/)[0] || '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
function restartPlan(cmd, profileId) {
  cmd = (cmd || '').trim();
  if (!cmd) return {};
  const typed = profile(profileId) && profile(profileId).kind === 'posix' ? { typed: cmd } : {};
  const words = cmd.split(/\s+/);
  const prog = progName(cmd);
  const args = words.slice(1);
  if (prog === 'ssh') return { run: cmd };
  if (!aiOn() && AI_PROGRAMS.includes(prog)) return typed;
  const launched = allLaunchers().some((l) => l && l.command && progName(l.command) === prog);
  if (RESUMABLE[prog] !== undefined) {
    if (args.some((a) => a === '-p' || a === '--print')) return typed;          // one answer, not a session
    if (args.some((a) => /^(-c|--continue|-r|--resume)$/.test(a))) return { run: cmd };
    return { run: `${words[0]} ${RESUMABLE[prog]}` };   // not its first prompt again
  }
  return launched ? { run: cmd } : typed;
}

function activate(tab) {
  if (activeTab !== tab) {
    const before = cur() && cur().profileId;
    if (activeTab) {
      activeTab.el.classList.remove('active');
      activeTab.el.setAttribute('aria-selected', 'false');
      activeTab.view.classList.remove('active');
    }
    activeTab = tab;
    tab.el.classList.add('active');
    tab.el.classList.remove('bell');
    tab.el.setAttribute('aria-selected', 'true');
    tab.view.classList.add('active');
    tab.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    closeFind();
    if (before !== tab.focused.profileId) refreshPanel(); else gitSoon();
    saveSoon();
  }
  focusPane(tab.focused);
}

function closeTab(tab) {
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  tabs.splice(i, 1);
  for (const p of tab.panes.splice(0)) {
    if (p.job) forgetJob(p.job);
    p.gone = true;
    p.release?.();
    if (p.id) { bySession.delete(p.id); api.CloseSession(p.id); }
    resizes.unobserve(p.el);
    p.term.dispose();
  }
  tab.el.remove();
  tab.view.remove();
  if (activeTab === tab) {
    activeTab = null;
    const next = tabs[Math.min(i, tabs.length - 1)];
    if (next) activate(next);
  }
  saveSoon();
  if (!tabs.length) quit();     // the last tab: the next start opens one new tab
}

function stepTab(delta) {
  if (tabs.length < 2 || !activeTab) return;
  activate(tabs[(tabs.indexOf(activeTab) + delta + tabs.length) % tabs.length]);
}

// ───────────────────────── session: the tabs of the last run ─────────────────────────
// Saved (session.json, by the Go side) a moment after any change: each tab's splits,
// their sizes, and each pane's shell and folder. The programs that ran in them are not
// started again: a restored pane is a shell in the same folder.

let restoring = true;            // nothing is saved until the start has restored
let saveTimer = 0;
let lastSaved = '';

function nodeState(node) {
  const grow = Math.round((parseFloat(node.style.flexGrow) || 1) * 1000) / 1000;
  if (node.classList.contains('leaf')) {
    const p = byLeaf.get(node);
    return { grow, pane: { profileId: p.profileId, cwd: p.cwd || '', uid: p.uid, running: p.running || '', name: p.name || undefined } };
  }
  return { grow, split: node.dataset.dir, children: [...node.children].filter((c) => !c.classList.contains('gutter')).map(nodeState) };
}
function sessionState() {
  return {
    version: 1,
    savedAt: Date.now(),
    active: Math.max(0, tabs.indexOf(activeTab)),
    tabs: tabs.filter((t) => t.view.firstElementChild).map((t) => ({
      focused: Math.max(0, [...t.view.querySelectorAll('.leaf')].indexOf(t.focused && t.focused.el)),
      layout: nodeState(t.view.firstElementChild),
      name: t.name || undefined,
    })),
  };
}
function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (restoring) return Promise.resolve();
  const state = sessionState();
  const same = JSON.stringify(Object.assign({}, state, { savedAt: 0 }));
  if (same === lastSaved) return Promise.resolve();
  lastSaved = same;
  return api.SaveSession(JSON.stringify(state)).catch(() => { lastSaved = ''; });
}

// What every pane shows (its last 2000 lines), kept in screens.json: every 30 seconds
// when something was written, and when the window closes.
function saveScreens(force) {
  if (restoring) return Promise.resolve();
  const panes = allPanes();
  if (!force && !panes.some((p) => p.dirty)) return Promise.resolve();
  const out = {};
  for (const p of panes) {
    try { out[p.uid] = p.serialize.serialize({ scrollback: 2000, excludeAltBuffer: true, excludeModes: true }); } catch (_) { /* not drawn yet */ }
    p.dirty = false;
  }
  return api.SaveScreens(JSON.stringify(out)).catch(() => {});
}
setInterval(() => { saveScreens(false); }, 30000);

// The window is closing (the Go side asked): save everything, then close for real.
let closingNow = false;
rt.EventsOn('app:closing', async () => {
  if (closingNow) return;
  closingNow = true;
  try { await Promise.all([saveNow(), saveScreens(true)]); } catch (_) { /* close anyway */ }
  rt.Quit();
});
function saveSoon() {
  if (restoring) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 400);
}
// Quits: the Go side asks the window to save first (app:closing).
function quit() { rt.Quit(); }

// Opens the tabs of the last run. False when there is nothing to open.
async function restoreSession() {
  let s = null;
  let screens = {};
  try { s = JSON.parse((await api.LoadSession()) || 'null'); } catch (_) { s = null; }
  if (!s || !Array.isArray(s.tabs) || !s.tabs.length) return false;
  try { screens = JSON.parse((await api.LoadScreens()) || '{}') || {}; } catch (_) { screens = {}; }
  for (const t of s.tabs) {
    if (t && t.layout) openTab({ layout: t.layout, name: typeof t.name === 'string' ? t.name : '', focused: Number(t.focused) || 0, profileId: boot.defaultProfile, screens, savedAt: s.savedAt });
  }
  if (!tabs.length) return false;
  activate(tabs[Math.min(Number(s.active) || 0, tabs.length - 1)]);
  return true;
}

rt.EventsOn('pty:data', (id, b64) => {
  const bytes = decode(b64);
  const p = bySession.get(id);
  if (p) { feed(p, bytes); return; }
  if (!early.has(id)) early.set(id, []);
  early.get(id).push(bytes);
});

rt.EventsOn('pty:exit', (id, code) => {
  const p = bySession.get(id);
  early.delete(id);
  if (!p) {                    // still starting: startShell() handles it
    exited.set(id, code);
    if (exited.size > 64) exited.delete(exited.keys().next().value);   // panes closed by us
    return;
  }
  sessionEnded(p, code);
});

function sessionEnded(p, code) {
  p.release?.();
  p.retryButton?.remove();
  if (p.id) bySession.delete(p.id);
  p.id = null;
  if (p.job) { jobEnded(p, code); return; }
  const quick = Date.now() - p.born < 2500;
  // A restored pane whose shell ends as it starts (WSL can fail to start one when a
  // restore starts many at once): try once more before giving up on it.
  if (quick && canRetry(p)) {
    p.retried = true;
    startShell(p, p.plan);
    return;
  }
  // A shell that fails as it starts has something to say: keep it readable.
  if (code !== 0 && quick) {
    p.dead = true;
    p.term.write(`\r\n\x1b[2m[ended with code ${code} · press a key to close]\x1b[0m`);
    return;
  }
  closePane(p);
}

// ───────────────────────── clipboard ─────────────────────────

function copySelection(p) {
  const text = p.term.getSelection();
  if (!text) return false;
  rt.ClipboardSetText(text);
  p.term.clearSelection();
  return true;
}
function paste(p) {
  rt.ClipboardGetText().then((text) => { if (text) p.term.paste(text); p.term.focus(); });
}

// ───────────────────────── keys ─────────────────────────

const VIEWS = ['ports', 'ssh', 'projects', 'git', 'files'];
// Git and Files share the Git panel: Files shows only the repo's files.
const gitView = () => view === 'git' || view === 'files';

// Every configurable shortcut in the app. Defaults use ⌘ on macOS and Ctrl+Shift on
// Windows/Linux, so Ctrl+C, Ctrl+R, Ctrl+W… keep going to the shell. Ctrl+Alt is only
// used with arrows by default (with letters/digits it is AltGr on many keyboards).
const SHORTCUTS = [
  { action: 'openClaude',   group: 'Tools', label: 'Open Claude',             win: ['Ctrl+Shift+L'], mac: ['Meta+Shift+L'] },
  { action: 'openOpencode', group: 'Tools', label: 'Open opencode',           win: ['Ctrl+Shift+K'], mac: ['Meta+Shift+K'] },
  { action: 'openVSCode',   group: 'Tools', label: 'Open Visual Studio Code', win: ['Ctrl+Shift+S'], mac: ['Meta+Shift+S'] },

  { action: 'new',  group: 'Tabs', label: 'New tab',      win: ['Ctrl+Shift+T'],                     mac: ['Meta+T'] },
  { action: 'next', group: 'Tabs', label: 'Next tab',     win: ['Ctrl+Shift+ArrowRight', 'Ctrl+Tab'], mac: ['Meta+Shift+ArrowRight', 'Ctrl+Tab', 'Meta+Shift+]'] },
  { action: 'renameTab', group: 'Tabs', label: 'Rename tab', win: ['Ctrl+Shift+R'], mac: ['Meta+Shift+R'] },
  { action: 'prev', group: 'Tabs', label: 'Previous tab', win: ['Ctrl+Shift+ArrowLeft', 'Ctrl+Shift+Tab'], mac: ['Meta+Shift+ArrowLeft', 'Ctrl+Shift+Tab', 'Meta+Shift+['] },

  { action: 'splitRight', group: 'Panes', label: 'Split right',             win: ['Ctrl+Shift+D'],        mac: ['Meta+D'] },
  { action: 'splitDown',  group: 'Panes', label: 'Split down',              win: ['Ctrl+Shift+E'],        mac: ['Meta+Shift+D'] },
  { action: 'focusLeft',  group: 'Panes', label: 'Focus pane to the left',  win: ['Ctrl+Alt+ArrowLeft'],  mac: ['Meta+Alt+ArrowLeft'] },
  { action: 'focusRight', group: 'Panes', label: 'Focus pane to the right', win: ['Ctrl+Alt+ArrowRight'], mac: ['Meta+Alt+ArrowRight'] },
  { action: 'focusUp',    group: 'Panes', label: 'Focus pane above',        win: ['Ctrl+Alt+ArrowUp'],    mac: ['Meta+Alt+ArrowUp'] },
  { action: 'focusDown',  group: 'Panes', label: 'Focus pane below',        win: ['Ctrl+Alt+ArrowDown'],  mac: ['Meta+Alt+ArrowDown'] },
  { action: 'paneLeft',   group: 'Panes', label: 'Previous pane',           win: [],                      mac: ['Meta+['] },
  { action: 'paneRight',  group: 'Panes', label: 'Next pane',               win: [],                      mac: ['Meta+]'] },
  { action: 'zoom',       group: 'Panes', label: 'Maximise pane, and back', win: ['Ctrl+Shift+Enter'],    mac: ['Meta+Shift+Enter'] },
  { action: 'close',      group: 'Panes', label: 'Close pane',              win: ['Ctrl+Shift+W'],        mac: ['Meta+W'] },

  { action: 'ports',    group: 'Side panels', label: 'Ports',                      win: ['Ctrl+Shift+1'],                 mac: ['Ctrl+1'] },
  { action: 'ssh',      group: 'Side panels', label: 'SSH',                        win: ['Ctrl+Shift+2'],                 mac: ['Ctrl+2'] },
  { action: 'projects', group: 'Side panels', label: 'Projects',                   win: ['Ctrl+Shift+3'],                 mac: ['Ctrl+3'] },
  { action: 'git',      group: 'Side panels', label: 'Git',                        win: ['Ctrl+Shift+G', 'Ctrl+Shift+4'], mac: ['Meta+Shift+G', 'Ctrl+4'] },
  { action: 'files',    group: 'Side panels', label: 'Files',                      win: ['Ctrl+Shift+5'],                 mac: ['Ctrl+5'] },
  { action: 'docker',   group: 'Side panels', label: 'Docker',                     win: ['Ctrl+Shift+6'],                 mac: ['Ctrl+6'] },
  { action: 'claudeCommit', group: 'Git panel', label: 'Commit with Claude', win: ['Ctrl+Shift+M'], mac: ['Meta+Shift+M'] },
  { action: 'actions',      group: 'Git panel', label: 'GitHub Actions',     win: ['Ctrl+Shift+A'], mac: ['Meta+Shift+A'] },
  { action: 'deploys',      group: 'Git panel', label: 'Deploys (Dokploy)',  win: ['Ctrl+Shift+J'], mac: ['Meta+Shift+J'] },
  { action: 'server',       group: 'Git panel', label: 'Server (Dokploy)',   win: ['Ctrl+Shift+X'], mac: ['Meta+Shift+X'] },
  { action: 'runMain',      group: 'Run', label: 'Start / stop the project (make dev)', win: ['Ctrl+Shift+U'], mac: ['Meta+Shift+U'] },
  { action: 'runOutput',    group: 'Run', label: 'Show / hide its output',              win: ['Ctrl+Shift+Y'], mac: ['Meta+Shift+Y'] },
  { action: 'panel',    group: 'Side panels', label: 'Show / hide the last panel', win: ['Ctrl+Shift+B'],                 mac: ['Meta+B'] },

  { action: 'openFile',    group: 'Files', label: 'Open a file by name',     win: ['Ctrl+Shift+O'], mac: ['Meta+O'] },
  { action: 'searchFiles', group: 'Files', label: 'Search inside the files', win: ['Ctrl+Shift+H'], mac: ['Meta+Shift+F'] },

  { action: 'find',      group: 'Terminal', label: 'Find',             win: ['Ctrl+Shift+F'], mac: ['Meta+F'] },
  { action: 'copy',      group: 'Terminal', label: 'Copy',             win: ['Ctrl+Shift+C'], mac: ['Meta+C'] },
  { action: 'paste',     group: 'Terminal', label: 'Paste',            win: ['Ctrl+Shift+V'], mac: ['Meta+V'] },
  { action: 'zoomIn',    group: 'Terminal', label: 'Bigger text',      win: ['Ctrl+='],       mac: ['Meta+='] },
  { action: 'zoomOut',   group: 'Terminal', label: 'Smaller text',     win: ['Ctrl+-'],       mac: ['Meta+-'] },
  { action: 'zoomReset', group: 'Terminal', label: 'Normal text size', win: ['Ctrl+0'],       mac: ['Meta+0'] },

  { action: 'palette', group: 'App', label: 'Commands',           win: ['Ctrl+Shift+P'], mac: ['Meta+K', 'Meta+Shift+P'] },
  { action: 'keys',    group: 'App', label: 'Keyboard shortcuts', win: ['Ctrl+Shift+/'], mac: ['Meta+/'] },
  { action: 'config',  group: 'App', label: 'Settings',           win: ['Ctrl+,'],       mac: ['Meta+,'] },
];
const SHORTCUT_BY_ACTION = new Map(SHORTCUTS.map((s) => [s.action, s]));
const MOD_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock']);
const KEY_SYM = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };
const SYM_KEY = { '←': 'ArrowLeft', '→': 'ArrowRight', '↑': 'ArrowUp', '↓': 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', ' ': 'Space', space: 'Space', enter: 'Enter', return: 'Enter', tab: 'Tab', esc: 'Escape', escape: 'Escape', backspace: 'Backspace', delete: 'Delete', del: 'Delete', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', insert: 'Insert', plus: '=' };
const CODE_CHAR = { Slash: '/', Equal: '=', Minus: '-', Comma: ',', Period: '.', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Backquote: '`', Space: 'Space' };
const SHELL_CTRL = {
  C: 'Ctrl+C interrupts running programs',
  D: 'Ctrl+D closes the shell',
  R: 'Ctrl+R searches command history',
  Z: 'Ctrl+Z suspends running programs',
  L: 'Ctrl+L clears the screen',
  W: 'Ctrl+W deletes the previous word',
  A: 'Ctrl+A jumps to the start of the line',
  E: 'Ctrl+E jumps to the end of the line',
  K: 'Ctrl+K cuts to the end of the line',
  U: 'Ctrl+U clears the current line',
};

// Normalizes a shortcut string into canonical "Ctrl+Alt+Shift+Meta+Key" form.
function normalizeCombo(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let s = raw.trim();
  if (!s) return '';
  let ctrl = false, alt = false, shift = false, meta = false;
  // Support macOS symbol strings like "⌘⇧L" or "⌃1"
  if (/[⌘⌃⌥⇧]/.test(s) && !s.includes('+')) {
    if (s.includes('⌃')) { ctrl = true; s = s.replace(/⌃/g, ''); }
    if (s.includes('⌥')) { alt = true; s = s.replace(/⌥/g, ''); }
    if (s.includes('⇧')) { shift = true; s = s.replace(/⇧/g, ''); }
    if (s.includes('⌘')) { meta = true; s = s.replace(/⌘/g, ''); }
  }
  const parts = s.includes('+') ? s.split('+').map((p) => p.trim()).filter(Boolean) : [s];
  // Handle trailing "+" as the "+" key itself (e.g. "Ctrl++")
  if (/\+\s*\+$/.test(raw.trim())) parts.push('+');
  let key = '';
  for (const p of parts) {
    const low = p.toLowerCase();
    if (low === 'ctrl' || low === 'control' || p === '⌃') ctrl = true;
    else if (low === 'alt' || low === 'option' || low === 'opt' || p === '⌥') alt = true;
    else if (low === 'shift' || p === '⇧') shift = true;
    else if (low === 'meta' || low === 'cmd' || low === 'command' || low === 'win' || low === 'super' || p === '⌘') meta = true;
    else key = p;
  }
  if (!key) return '';
  const low = key.toLowerCase();
  if (SYM_KEY[key]) key = SYM_KEY[key];
  else if (SYM_KEY[low]) key = SYM_KEY[low];
  else if (key === '+') key = '=';
  else if (/^f([1-9]|1[0-2])$/i.test(key)) key = key.toUpperCase();
  else if (/^arrow(left|right|up|down)$/i.test(key)) key = 'Arrow' + key[5].toUpperCase() + key.slice(6).toLowerCase();
  else if (key.length === 1) key = key.toUpperCase();
  return [ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', meta && 'Meta', key].filter(Boolean).join('+');
}

// Converts a KeyboardEvent to a canonical combo string, or "" for bare modifiers.
function eventToCombo(ev) {
  if (MOD_KEYS.has(ev.key)) return '';
  const code = ev.code || '';
  let key = '';
  if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (ev.key === '+') key = '=';
  else if (CODE_CHAR[code]) key = CODE_CHAR[code];
  else if (/^Key[A-Z]$/.test(code)) {
    key = ev.key && ev.key.length === 1 && /[a-zA-Z]/.test(ev.key) ? ev.key.toUpperCase() : code.slice(3);
  } else if (/^(Arrow(Left|Right|Up|Down)|Enter|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Insert|F([1-9]|1[0-2]))$/.test(ev.key)) {
    key = ev.key;
  } else if (ev.key && ev.key.length === 1) {
    key = ev.key.toUpperCase();
  } else {
    return '';
  }
  return [ev.ctrlKey && 'Ctrl', ev.altKey && 'Alt', ev.shiftKey && 'Shift', ev.metaKey && 'Meta', key].filter(Boolean).join('+');
}

function formatCombo(combo) {
  const norm = normalizeCombo(combo);
  if (!norm) return '';
  const parts = norm.split('+');
  const key = parts.pop();
  const dispKey = KEY_SYM[key] || key;
  const mods = new Set(parts);
  if (isMac) {
    return (mods.has('Meta') ? '⌘' : '') + (mods.has('Ctrl') ? '⌃' : '') + (mods.has('Alt') ? '⌥' : '') + (mods.has('Shift') ? '⇧' : '') + dispKey;
  }
  return [mods.has('Ctrl') && 'Ctrl', mods.has('Alt') && 'Alt', mods.has('Shift') && 'Shift', mods.has('Meta') && 'Win', dispKey].filter(Boolean).join('+');
}

function defaultCombos(item) {
  return (isMac ? item.mac : item.win).map(normalizeCombo).filter(Boolean);
}

function effectiveCombos(action, map) {
  const item = SHORTCUT_BY_ACTION.get(action);
  if (!item) return [];
  const src = map || (cfg && cfg.shortcuts) || {};
  if (Object.prototype.hasOwnProperty.call(src, action)) {
    const v = normalizeCombo(src[action]);
    return v ? [v] : [];
  }
  return defaultCombos(item);
}

function isShortcutCustom(action, map) {
  const item = SHORTCUT_BY_ACTION.get(action);
  if (!item) return false;
  const src = map || (cfg && cfg.shortcuts) || {};
  if (!Object.prototype.hasOwnProperty.call(src, action)) return false;
  const curVal = normalizeCombo(src[action]);
  const defVal = defaultCombos(item)[0] || '';
  return curVal !== defVal;
}

// Finds duplicate bindings and risky combinations for a shortcuts map.
function shortcutWarnings(map) {
  const byCombo = new Map();
  for (const item of SHORTCUTS) {
    for (const c of effectiveCombos(item.action, map)) {
      if (!byCombo.has(c)) byCombo.set(c, []);
      byCombo.get(c).push(item);
    }
  }
  const warns = new Map();
  const add = (action, w) => { if (!warns.has(action)) warns.set(action, []); warns.get(action).push(w); };
  for (const item of SHORTCUTS) {
    const combos = effectiveCombos(item.action, map);
    for (const c of combos) {
      const holders = byCombo.get(c) || [];
      if (holders.length > 1) {
        const others = holders.filter((h) => h.action !== item.action);
        add(item.action, { kind: 'conflict', combo: c, others, text: `Already used by ${others.map((o) => o.label).join(', ')}` });
      }
      if (isMac ? /^Meta\+[1-9]$/.test(c) : /^Alt\+[1-9]$/.test(c)) {
        add(item.action, { kind: 'warn', combo: c, text: 'Overrides Go to tab 1 to 9' });
      }
      const parts = c.split('+');
      const key = parts[parts.length - 1];
      const mods = new Set(parts.slice(0, -1));
      if (!mods.has('Ctrl') && !mods.has('Alt') && !mods.has('Meta') && !/^F([1-9]|1[0-2])$/.test(key)) {
        add(item.action, { kind: 'warn', combo: c, text: 'Without Ctrl/Alt, this will block typing that key in the terminal' });
      }
      if (!isMac && mods.size === 1 && mods.has('Ctrl') && SHELL_CTRL[key]) {
        add(item.action, { kind: 'warn', combo: c, text: `Usually used by the shell (${SHELL_CTRL[key]})` });
      }
      if (!isMac && mods.has('Ctrl') && mods.has('Alt') && !mods.has('Shift') && !mods.has('Meta') && /^[A-Z0-9]$/.test(key)) {
        add(item.action, { kind: 'warn', combo: c, text: 'Ctrl+Alt with letters or digits is AltGr on many keyboards' });
      }
    }
  }
  return warns;
}

let comboToAction = new Map();
function rebuildShortcuts() {
  comboToAction = new Map();
  for (const item of SHORTCUTS) {
    for (const c of effectiveCombos(item.action)) {
      if (!comboToAction.has(c)) comboToAction.set(c, item.action);
    }
  }
}

function shortcut(ev) {
  const combo = eventToCombo(ev);
  if (!combo) return null;
  if (comboToAction.has(combo)) return comboToAction.get(combo);
  if (isMac && /^Meta\+[1-9]$/.test(combo)) return 'tab' + combo.slice(5);
  if (!isMac && /^Alt\+[1-9]$/.test(combo)) return 'tab' + combo.slice(4);
  return null;
}

// Runs a command in the focused pane when its shell is at the prompt; otherwise
// opens a new tab in the same folder so a running program is not disturbed.
function runInPane(command, label) {
  const p = cur();
  if (!p || !p.id || p.dead || p.gone || p.running) {
    launch({ name: label, command });
    return;
  }
  p.sentInput = true;
  api.Write(p.id, command + '\r');
  p.term.focus();
}

function toolCommand(prog) {
  const found = (cfg.ai && cfg.ai.tools || []).find((l) => l && l.command && progName(l.command) === prog);
  return found ? { name: found.name || prog, command: found.command } : { name: prog === 'claude' ? 'Claude' : prog, command: prog };
}

function run(action) {
  const p = cur();
  switch (action) {
    case 'openClaude': { const t = toolCommand('claude'); runInPane(t.command, t.name); break; }
    case 'openOpencode': { const t = toolCommand('opencode'); runInPane(t.command, t.name); break; }
    case 'openVSCode': runInPane('code .', 'VS Code'); break;
    case 'new': openTab({ cwd: p && p.cwd }); break;
    case 'close': if (p) closePane(p); break;          // the pane; its tab when it is the last one
    case 'closeTab': if (activeTab) closeTab(activeTab); break;
    case 'renameTab': if (activeTab) renameTab(activeTab); break;
    case 'next': stepTab(1); break;
    case 'prev': stepTab(-1); break;
    case 'splitRight': splitPane('row'); break;
    case 'splitDown': splitPane('col'); break;
    // From the panel, ← goes back to the terminal; from the rightmost pane, → goes into
    // the open panel.
    case 'focusLeft': if ($('panel').contains(document.activeElement)) { if (p) p.term.focus(); } else focusSide(-1, 0); break;
    case 'focusRight': focusSide(1, 0) || focusPanel(); break;
    case 'focusUp': focusSide(0, -1); break;
    case 'focusDown': focusSide(0, 1); break;
    case 'paneLeft': focusNext(-1); break;
    case 'paneRight': focusNext(1); break;
    case 'zoom': toggleZoom(); break;
    case 'palette': togglePalette(); break;
    case 'panel': showView(view ? '' : lastView); break;
    case 'ports': case 'ssh': case 'projects': case 'git': case 'files': showView(view === action ? '' : action); break;
    case 'claudeCommit': if (aiOn()) claudeCommit(); else showView('git'); break;
    case 'actions': if ($('ci').hidden) openCI(); else closeCI(); break;
    case 'deploys': if ($('deploys').hidden) openDeploys(); else closeDeploys(); break;
    case 'server': if ($('deploys').hidden || !dep.win.all) openDeploys('', true); else closeDeploys(); break;
    case 'docker': if (dockOpen()) closeDocker(); else openDocker(); break;
    case 'runMain': runMain(); break;
    case 'runOutput': toggleOutput(); break;
    case 'openFile': openPicker('files'); break;
    case 'searchFiles': openPicker('grep'); break;
    case 'find': openFind(); break;
    case 'copy': if (p) copySelection(p); break;
    case 'paste': if (p) paste(p); break;
    case 'zoomIn': zoomText(1); break;
    case 'zoomOut': zoomText(-1); break;
    case 'zoomReset': zoomText(0); break;
    case 'config': toggleSettings(); break;
    case 'keys': toggleKeys(); break;
    case 'configFile': api.OpenConfig().catch(toast); break;
    case 'reload': reloadConfig(); break;
    default:
      if (action.startsWith('tab')) { const n = tabs[Number(action.slice(3)) - 1]; if (n) activate(n); }
  }
}

// Keys pressed in a terminal. Returning false keeps xterm from sending them to the shell.
function onTermKey(p, ev) {
  if (ev.type !== 'keydown') return true;
  if (p.job && !p.job.moved && drawerKey(p, ev)) {
    ev.preventDefault();
    ev.stopPropagation();
    return false;
  }
  const action = shortcut(ev);
  if (action) {
    ev.preventDefault();
    ev.stopPropagation();
    run(action);
    return false;
  }
  if (!isMac && ev.ctrlKey && !ev.shiftKey && !ev.altKey && !ev.metaKey) {
    // Windows habits: Ctrl+C copies when something is selected (else it interrupts),
    // Ctrl+V pastes.
    if (ev.key === 'c' && p.term.hasSelection()) { ev.preventDefault(); copySelection(p); return false; }
    if (ev.key === 'v' && boot.platform === 'windows') { ev.preventDefault(); paste(p); return false; }
  }
  return true;
}

// The same shortcuts when the focus is somewhere else (a panel, the bar).
window.addEventListener('keydown', (ev) => {
  if (ev.target.closest && ev.target.closest('.xterm')) return;   // the terminal handles its own
  if (ev.target.classList && ev.target.classList.contains('rename')) return;   // so does the name of a tab
  if (!$('dialog').hidden) return;                        // so does a dialog
  if (setup) {                                            // and the welcome guide
    if (ev.key === 'Escape' && !setup.first && ev.target.tagName !== 'SELECT') { ev.preventDefault(); endSetup(false); }
    return;
  }
  if (!$('settings').hidden) {                            // the dialog keeps its keys
    if (recordingAction) {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.key === 'Escape') { recordingAction = null; renderShortcutsList(); return; }
      if ((ev.key === 'Backspace' || ev.key === 'Delete') && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.metaKey) {
        setDraftShortcut(recordingAction, '');
        recordingAction = null;
        renderShortcutsList();
        return;
      }
      const combo = eventToCombo(ev);
      if (!combo) return;
      setDraftShortcut(recordingAction, combo);
      recordingAction = null;
      renderShortcutsList();
      return;
    }
    if (ev.key === 'Escape') { ev.preventDefault(); closeSettings(); return; }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); saveSettings(); return; }
    if (shortcut(ev) === 'config') { ev.preventDefault(); closeSettings(); }
    return;
  }
  if (!$('keys').hidden) {                                // so does the shortcuts window
    if (ev.key === 'Escape' || shortcut(ev) === 'keys') { ev.preventDefault(); closeKeys(); }
    return;
  }
  if (!$('ci').hidden) {                                  // and the Actions window
    if (ev.key === 'Escape' || shortcut(ev) === 'actions') { ev.preventDefault(); closeCI(); }
    return;
  }
  if (dockOpen()) {                                       // and the Docker window
    if (ev.key === 'Escape' && dock.win.id) { ev.preventDefault(); $('docker-back').click(); return; }
    if (ev.key === 'Escape' || shortcut(ev) === 'docker') { ev.preventDefault(); closeDocker(); }
    return;
  }
  if (!$('deploys').hidden) {                             // and the Server window
    if (ev.key === 'Escape' || shortcut(ev) === 'deploys') { ev.preventDefault(); closeDeploys(); }
    if (shortcut(ev) === 'server') { ev.preventDefault(); run('server'); }
    return;
  }
  if (ev.key === 'Escape') {
    if (!$('palette').hidden) { closePalette(); return; }
    if (!$('menu').hidden) { closeMenu(); return; }
    if (ev.target.classList && ev.target.classList.contains('git-filter') && ev.target.value) {
      ev.preventDefault();
      ev.target.value = git.filter = '';
      $('git-files').replaceChildren(...fileTree());
      return;
    }
    if (gitView() && (windowed() || $('panel').contains(ev.target))) {
      if (ev.target.closest('.cm-editor') && ev.target.closest('.cm-editor').querySelector('.cm-panels')) return;   // its search box
      ev.preventDefault();
      if (windowed()) { showView(''); return; }
      if (git.open) { closeDiff(); return; }
      if (git.wide) { showView(''); return; }
    }
    if (drawerJob) { closeDrawer(); return; }
    if (!$('find').hidden) closeFind();
    if (ev.target.id === 'projects-filter' && ev.target.value) { ev.target.value = ''; renderProjects(); return; }
    if (cur()) cur().term.focus();
    return;
  }
  const action = shortcut(ev);
  if (!action || action === 'copy' || action === 'paste') return;
  if (!$('palette').hidden && action !== 'palette') return;
  ev.preventDefault();
  run(action);
}, true);

// ───────────────────────── find ─────────────────────────

function openFind() {
  const p = cur();
  if (!p) return;
  $('find').hidden = false;
  const input = $('find-input');
  const sel = p.term.getSelection();
  if (sel && !sel.includes('\n')) input.value = sel;
  input.focus();
  input.select();
}
function closeFind() {
  if ($('find').hidden) return;
  $('find').hidden = true;
  $('find').classList.remove('miss');
  for (const p of allPanes()) p.search.clearDecorations();
}
function find(back) {
  const q = $('find-input').value;
  const p = cur();
  if (!p || !q) { $('find').classList.remove('miss'); return; }
  const found = back ? p.search.findPrevious(q) : p.search.findNext(q);
  $('find').classList.toggle('miss', !found);
}
$('find').addEventListener('submit', (ev) => { ev.preventDefault(); find(false); });
$('find-input').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && ev.shiftKey) { ev.preventDefault(); find(true); }
});
$('find-input').addEventListener('input', () => find(false));
$('find-prev').addEventListener('click', () => find(true));
$('find-close').addEventListener('click', () => { closeFind(); if (cur()) cur().term.focus(); });

// ───────────────────────── launchers, profiles, the bar ─────────────────────────

// The AI tools (none while AI is off) and the launchers: AI tools first.
function aiOn() { return !!(cfg.ai && cfg.ai.enabled); }
function aiTools() { return aiOn() ? cfg.ai.tools || [] : []; }
function allLaunchers() { return [...aiTools(), ...(cfg.launchers || [])]; }

// Starts a launcher (Claude, opencode…) in a new tab, in the folder of the pane you are in.
function launch(l, where) {
  const p = cur();
  const profileId = (where && where.profileId) || (p && p.profileId) || boot.defaultProfile;
  openTab({ profileId, cwd: (where && where.cwd) || (p && p.cwd) || '', run: l.command, label: l.name });
}

function cdCommand(profileId, cwd) {
  const prof = profile(profileId);
  if (prof && prof.kind === 'posix') return `cd -- ${shq(cwd)}\r`;
  if (profileId === 'powershell') return `Set-Location -LiteralPath '${String(cwd).replace(/'/g, "''")}'\r`;
  return `cd /d "${String(cwd).replace(/"/g, '')}"\r`;
}

// Opens a project in the current pane when its shell is at the prompt; otherwise
// opens a new tab so a running program is not disturbed.
function openProject(where) {
  const p = cur();
  if (!p || !p.id || p.dead || p.gone || p.running || p.profileId !== where.profileId) {
    openTab(where);
    return;
  }
  p.sentInput = true;
  api.Write(p.id, cdCommand(p.profileId, where.cwd));
  if (profile(p.profileId)?.kind === 'windows') {
    p.cwd = where.cwd;
    renderTab(p.tab);
    gitSoon(true);
  }
  p.term.focus();
}

function renderBar() {
  const box = $('launchers');
  box.replaceChildren();
  for (const l of allLaunchers().slice(0, 3)) {
    box.append(el('button', {
      class: 'launcher', text: l.name, title: `${l.command} · in a new tab, in this folder`,
      onclick: () => launch(l),
    }));
  }
  $('profile-btn').hidden = boot.profiles.length < 2;
  const tip = (label, action) => { const k = keyText(action); return k ? `${label} (${k})` : label; };
  $('new-tab').title = tip('New tab', 'new');
  $('palette-btn').title = tip('Commands', 'palette');
  $('keys-btn').title = tip('Keyboard shortcuts', 'keys');
  $('settings-btn').title = tip('Settings', 'config');
  document.querySelectorAll('.view-btn').forEach((b) => { b.title = tip(b.textContent, b.dataset.view); });
  document.querySelector('.view-btn[data-view="git"]').hidden = cfg.git.bar;   // the project bar has them
  $('server-btn').hidden = !depOn();
  $('docker-btn').hidden = !cfg.docker;
  setGitBadge(git.st);
}

function closeMenu() { $('menu').hidden = true; $('menu').replaceChildren(); }
function openMenu(anchor, items) {
  const menu = $('menu');
  menu.classList.remove('card');
  // title: a heading · line: between groups · dot, hint, faint: of the make targets (run.js)
  menu.replaceChildren(...items.map((it) => (it.line ? el('div', { class: 'menu-line' }) : it.title ? el('div', { class: 'menu-title', text: it.title }) : el('button', {
    role: 'menuitem', class: it.faint ? 'faint' : '', title: it.hint || false, onclick: () => { closeMenu(); it.run(); },
  }, it.dot ? el('span', { class: 'job-dot ' + it.dot }) : null, el('span', { text: it.label }), it.hint ? el('span', { class: 'hint', text: it.hint }) : null))));
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const up = r.bottom + 4 + menu.offsetHeight > window.innerHeight;     // from the project bar
  menu.style.top = `${up ? Math.max(6, r.top - 4 - menu.offsetHeight) : r.bottom + 4}px`;
  menu.style.left = `${Math.max(6, Math.min(r.left, window.innerWidth - menu.offsetWidth - 6))}px`;
  menu.querySelector('button').focus();
}
window.addEventListener('mousedown', (ev) => {
  if (!$('menu').hidden && !ev.target.closest('#menu') && !ev.target.closest('#profile-btn, [data-menu]')) closeMenu();
}, true);

$('new-tab').addEventListener('click', () => run('new'));
$('profile-btn').addEventListener('click', (ev) => {
  if (!$('menu').hidden) { closeMenu(); return; }
  openMenu(ev.currentTarget, boot.profiles.map((p) => ({ label: p.name, run: () => openTab({ profileId: p.id }) })));
});
$('palette-btn').addEventListener('click', () => togglePalette());
document.querySelectorAll('.view-btn').forEach((b) => b.addEventListener('click', () => run(b.dataset.view)));
$('win-min').addEventListener('click', () => rt.WindowMinimise());
$('win-max').addEventListener('click', () => rt.WindowToggleMaximise());
$('win-close').addEventListener('click', () => quit());
$('bar').addEventListener('dblclick', (ev) => {       // like a title bar
  if (ev.target === $('bar') || ev.target === $('drag')) rt.WindowToggleMaximise();
});
$('tabs').addEventListener('wheel', (ev) => {
  if (ev.deltaY) { stepTab(ev.deltaY > 0 ? 1 : -1); ev.preventDefault(); }
}, { passive: false });
window.addEventListener('focus', () => { if (view === 'ports') refreshPorts(); gitSoon(); if (cur()) seePane(cur()); });
window.addEventListener('resize', () => { if (gitView()) layoutGit(); });

// ───────────────────────── side panels: ports · ssh · projects ─────────────────────────
// One at a time, each with its own button and key. They look at the machine of the
// pane you are in: a WSL distro, or Windows itself in a PowerShell tab.

const panelProfile = () => (cur() && cur().profileId) || boot.defaultProfile;
let view = '';              // the open panel: '', 'ports', 'ssh' or 'projects'
let lastView = 'ports';     // what Ctrl+Shift+B opens again
let portsTimer = 0;

// open: { file, staged }, the diff to show first (Git).
function showView(name, open) {
  const was = view;
  view = VIEWS.includes(name) ? name : '';
  if (view) lastView = view;
  if ((was === 'git' || was === 'files') && !gitView()) { saveDiff(true); }
  if (gitView() && was !== 'git' && was !== 'files') git.wide = cfg.git.view !== 'side';
  layoutGit();
  restartGitTimer();
  $('panel').hidden = !view;
  for (const v of VIEWS) if (v !== 'files') $('v-' + v).hidden = v !== (view === 'files' ? 'git' : view);
  document.querySelectorAll('.view-btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  clearInterval(portsTimer);
  if (view === 'ports') portsTimer = setInterval(() => { if (document.hasFocus()) refreshPorts(); }, 4000);
  refreshPanel();
  if (view === 'projects') { $('projects-filter').focus(); $('projects-filter').select(); }
  else if (gitView() && git.wide) focusPanel();
  else if (cur()) cur().term.focus();
  if (view === 'git' && open) openDiff(open.file, open.staged);
  else if (view === 'git' && was !== 'git' && windowed()) openFirstDiff();
}

// Draws the open panel with what is known and asks for fresh data.
function refreshPanel() {
  const pid = panelProfile();
  if (view === 'ports') { renderPorts(); refreshPorts(); }
  if (view === 'ssh') { renderSSH(); loadSSH(pid); }
  if (view === 'projects') { renderProjects(); loadProjects(pid); }
  if (gitView()) { renderGit(); refreshGit(true); } else gitSoon();
}

let portsBusy = false;
async function refreshPorts() {
  if (portsBusy) return;
  portsBusy = true;
  const pid = panelProfile();
  try {
    known(pid).ports = await api.Ports(pid);
  } catch (err) {
    known(pid).ports = known(pid).ports || [];
  } finally {
    portsBusy = false;
  }
  if (pid === panelProfile()) renderPorts();
}
async function loadSSH(pid) {
  try { known(pid).ssh = await api.SSHHosts(pid); } catch (_) { known(pid).ssh = []; }
  if (pid === panelProfile()) renderSSH();
  renderPalette();
}
async function loadProjects(pid) {
  try { known(pid).projects = await api.Projects(pid); } catch (_) { known(pid).projects = []; }
  if (pid === panelProfile()) renderProjects();
  renderPalette();
}

function fillRows(listId, countId, items, emptyText, build) {
  const list = $(listId);
  $(countId).textContent = items && items.length ? String(items.length) : '';
  if (!items) { list.replaceChildren(el('li', { class: 'empty', text: 'looking…' })); return; }
  if (!items.length) { list.replaceChildren(el('li', { class: 'empty', text: emptyText })); return; }
  keepFocus(list, () => list.replaceChildren(...items.map(build)));
}

const armed = new Set();   // "pid:port" of the stop buttons waiting for the second click
let hiding = '';           // "pid:port" of the row asking what to hide

// A rule of Settings → Ports: a port number, a program (or container) name, or a
// folder: anything with a / hides the programs whose folder has it in its path.
function portRule(rule, p) {
  if (/^\d+$/.test(rule)) return Number(rule) === p.port;
  if (rule.includes('/')) return !!p.cwd && p.cwd.includes(rule);
  const r = rule.toLowerCase();
  return (p.process || '').toLowerCase() === r || (p.docker || '').toLowerCase() === r;
}
const portHidden = (p, rules = cfg.hiddenPorts || []) => rules.some((r) => portRule(r, p));
const visiblePorts = (list) => list && list.filter((p) => !portHidden(p));
// The folder to hide: a tool's own hidden folder (~/.vscode-server/bin/<build> gives
// /.vscode-server/, so it still matches after an update), else the folder itself.
const portFolder = (cwd) => { const m = cwd.match(/\/\.[^/]+\//); return m ? m[0] : cwd; };

function hidePorts(rule) {
  hiding = '';
  cfg.hiddenPorts = [...(cfg.hiddenPorts || []).filter((r) => r !== rule), rule];
  renderPorts(true);
  api.SaveConfig(cfg).then((b) => { boot = b; cfg = b.config; renderPorts(); }).catch(toast);
}

function renderPorts(now) {
  if (view !== 'ports') return;
  const pid = panelProfile();
  if (!now && document.querySelector('#ports .act:hover, #ports .act:focus')) {
    // do not move a button from under the pointer: draw a moment later
    if (!renderPorts.retry) renderPorts.retry = setTimeout(() => { renderPorts.retry = 0; renderPorts(); }, 1200);
    return;
  }
  const all = known(pid).ports;
  fillRows('ports', 'ports-count', visiblePorts(all), 'nothing is listening', (p) => {
    const who = p.docker ? p.docker : (p.process || 'other user');
    const sub = p.docker ? 'docker' : shortPath(p.cwd) === '~' ? '~' : p.project;
    const key = `${p.pid}:${p.port}`;
    if (hiding === key) {
      const name = p.docker || p.process;
      const opt = (text, title, rule) => el('button', { class: 'act', text, title, onclick: () => hidePorts(rule) });
      return el('li', { class: 'row hiding', 'data-k': key },
        el('span', { class: 'ask', text: `Hide ${p.port}:` }),
        el('div', { class: 'acts' },
          opt('port', `Hide port ${p.port}, whatever listens on it`, String(p.port)),
          name ? opt(name, `Hide every port of ${name}`, name) : null,
          p.cwd && p.cwd !== '/' && shortPath(p.cwd) !== '~' ? opt('folder', `Hide every port of the programs in\n${portFolder(p.cwd)}`, portFolder(p.cwd)) : null,
          el('button', { class: 'act', text: '×', title: 'Cancel', 'aria-label': 'Cancel', onclick: () => { hiding = ''; renderPorts(true); } })));
    }
    const hide = el('button', {
      class: 'act', text: 'hide', title: 'Hide from this list (Settings → Ports shows it again)',
      onclick: () => { hiding = key; renderPorts(true); },
    });
    const kill = el('button', {
      class: 'act danger' + (armed.has(key) ? ' armed' : ''), text: armed.has(key) ? 'sure?' : 'stop',
      title: p.pid ? `Stop ${who} (pid ${p.pid}) · Shift+click: kill -9` : 'Belongs to another user: stop it with sudo',
      disabled: !p.pid,
      onclick: async (ev) => {
        if (!armed.has(key)) {
          armed.add(key);
          ev.currentTarget.textContent = 'sure?';
          ev.currentTarget.classList.add('armed');
          setTimeout(() => { armed.delete(key); }, 3000);
          return;
        }
        armed.delete(key);
        try { await api.KillProcess(pid, p.pid, ev.shiftKey); } catch (err) { toast(err); }
        setTimeout(refreshPorts, 350);
      },
    });
    return el('li', { class: 'row', 'data-k': key },
      el('button', {
        class: 'main', title: `Open http://localhost:${p.port}` + (p.cwd ? `\n${shortPath(p.cwd)}` : '') + (p.addr !== '*' ? `\nlistens on ${p.addr}` : ''),
        onclick: () => api.OpenURL(`http://localhost:${p.port}`).catch(toast),
      },
      el('span', { class: 'port', text: String(p.port) }),
      el('span', { class: 'name' + (p.docker || p.process ? '' : ' unknown'), text: who }),
      sub ? el('span', { class: 'sub', text: sub }) : null),
      el('div', { class: 'acts' }, hide, kill),
    );
  });
  const hidden = all ? all.length - visiblePorts(all).length : 0;
  if (hidden) {
    $('ports').append(el('li', { class: 'empty hidden-note' },
      `${hidden === 1 ? 'One port is' : hidden + ' ports are'} hidden · `,
      el('button', { class: 'link', text: 'show in Settings', onclick: () => openSettings('ports') })));
  }
}

function renderSSH() {
  if (view !== 'ssh') return;
  const pid = panelProfile();
  fillRows('ssh', 'ssh-count', known(pid).ssh, 'no servers yet', (h) => {
    const sub = [h.user, h.hostName && h.hostName !== h.name ? h.hostName : ''].filter(Boolean).join('@');
    return el('li', { class: 'row', 'data-k': h.name },
      el('button', { class: 'main', title: `${sshCommand(pid, h)} · in a new tab`, onclick: () => ssh(pid, h) },
        el('span', { class: 'name', text: h.name }),
        sub ? el('span', { class: 'sub', text: sub }) : null),
      h.saved ? el('div', { class: 'acts' }, el('button', { class: 'act', text: 'edit', title: 'Edit in Settings', onclick: () => openSettings('servers') })) : null,
    );
  });
  addSettingsLink('ssh', 'Add a server', 'servers');
}
// A host of ~/.ssh/config is reached by its name; a server of Settings by its address.
function sshCommand(profileId, h) {
  const posix = profile(profileId).kind === 'posix';
  const q = (s) => (posix ? (/^[\w@.:\/~+-]+$/.test(s) && !s.startsWith('~') ? s : s.startsWith('~/') ? '~/' + shq(s.slice(2)) : shq(s)) : (/\s/.test(s) ? `"${s}"` : s));
  if (!h.saved) return 'ssh ' + q(h.name);
  const args = ['ssh'];
  if (h.port && h.port !== '22') args.push('-p', q(h.port));
  if (h.identity) args.push('-i', q(h.identity));
  args.push(q(h.user ? `${h.user}@${h.hostName}` : h.hostName));
  return args.join(' ');
}
function ssh(profileId, h) {
  openTab({ profileId, run: sshCommand(profileId, h), label: h.name });
}
// A link to Settings under an empty panel.
function addSettingsLink(listId, text, section) {
  const empty = $(listId).querySelector('.empty');
  if (empty && !empty.querySelector('.link') && empty.textContent !== 'looking…') {
    empty.append(' · ', el('button', { class: 'link', text, onclick: () => openSettings(section) }));
  }
}

// Projects: one group per project folder of Settings (projectRoots). A group
// folds when you click its name; the filter looks in all of them.
function renderProjects() {
  if (view !== 'projects') return;
  const pid = panelProfile();
  const all = known(pid).projects;
  const box = $('projects');
  const words = $('projects-filter').value.toLowerCase().split(/\s+/).filter(Boolean);
  const launchers = allLaunchers().slice(0, 2);
  const folded = stored('rt.folded', {});
  if (!all) { $('projects-count').textContent = ''; box.replaceChildren(el('div', { class: 'empty', text: 'looking…' })); return; }
  const shown = all.filter((p) => words.every((w) => p.name.toLowerCase().includes(w) || p.root.toLowerCase() === w));
  $('projects-count').textContent = words.length ? `${shown.length} of ${all.length}` : (all.length ? String(all.length) : '');
  if (!shown.length) {
    box.replaceChildren(el('div', { class: 'empty', text: all.length ? 'nothing matches' : cfg.projectRoots.length ? 'no folders found' : 'no project folders yet' }));
    if (!all.length) addSettingsLink('projects', cfg.projectRoots.length ? 'Settings' : 'Add one', 'projects');
    return;
  }
  const groups = [];
  for (const p of shown) {
    let g = groups.find((x) => x.root === p.root);
    if (!g) groups.push(g = { root: p.root, items: [] });
    g.items.push(p);
  }
  keepFocus(box, () => box.replaceChildren(...groups.flatMap((g) => {
    const open = words.length > 0 || !folded[g.root];
    const head = el('button', {
      class: 'group-head', 'data-k': 'group:' + g.root, 'aria-expanded': String(open), title: open ? 'Fold' : 'Unfold',
      onclick: () => {
        if (words.length) return;
        const f = stored('rt.folded', {});
        if (f[g.root]) delete f[g.root]; else f[g.root] = true;
        store('rt.folded', f);
        renderProjects();
      },
    }, icon('M4 6.5l4 4 4-4'), el('span', { text: g.root }), el('span', { class: 'count', text: String(g.items.length) }));
    if (!open) return [head];
    return [head, el('ul', { class: 'rows' }, ...g.items.map((p) => el('li', { class: 'row', 'data-k': p.path },
      el('button', { class: 'main', title: `${shortPath(p.path)} · open in a new tab`, onclick: () => openTab({ profileId: pid, cwd: p.path }) },
        el('span', { class: 'git' + (p.git ? ' on' : ''), title: p.git ? 'git repo' : '' }),
        el('span', { class: 'name', text: p.name })),
      el('div', { class: 'acts' }, ...launchers.map((l) => el('button', {
        class: 'act', text: l.name, title: `${l.command} in ${p.name}`,
        onclick: () => launch(l, { profileId: pid, cwd: p.path }),
      }))))))];
  })));
}
$('projects-filter').addEventListener('input', renderProjects);
$('projects-filter').addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter') return;                       // Enter: the first one that matches
  const first = $('projects').querySelector('.row .main');
  if (first) { ev.preventDefault(); first.click(); }
});

// The panel by keyboard: Ctrl+Alt+→ (⌘⌥→) from the rightmost pane comes in, ↑ ↓ go
// from row to row, ← → between the buttons of a row, Enter presses one, Esc or
// Ctrl+Alt+← (⌘⌥←) go back.
const STOPS = '#projects-filter, .git-filter, .row button.main, .group-head, .empty .link';
const viewBox = () => $('v-' + (view === 'files' ? 'git' : view));   // Files is part of the Git panel
function focusPanel() {
  if (!view) return false;
  const first = viewBox().querySelector(STOPS);
  if (!first) return false;
  first.focus();
  return true;
}
$('panel').addEventListener('keydown', (ev) => {
  if (ev.ctrlKey || ev.altKey || ev.metaKey || !view) return;
  const t = ev.target;
  if (t.tagName === 'TEXTAREA' || t.closest('.cm-editor, .git-diff-head')) return;
  const typing = t.tagName === 'INPUT';
  if (ev.shiftKey) return;
  const row = t.closest('.row');
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    const stops = [...viewBox().querySelectorAll(STOPS)];
    const next = stops[stops.indexOf(row ? row.querySelector('.main') : t) + (ev.key === 'ArrowDown' ? 1 : -1)];
    ev.preventDefault();
    if (next) next.focus();
    return;
  }
  if (typing || (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight')) return;
  ev.preventDefault();
  if (t.classList.contains('group-head') || (t.closest('.row.tree') && t.hasAttribute('aria-expanded'))) {   // → unfolds, ← folds
    if ((t.getAttribute('aria-expanded') === 'true') !== (ev.key === 'ArrowRight')) t.click();
    return;
  }
  if (!row) return;
  const btns = [...row.querySelectorAll('button:not([disabled])')];
  const next = btns[btns.indexOf(t) + (ev.key === 'ArrowRight' ? 1 : -1)];
  if (next) next.focus();
});

// Draws a list again without losing the keyboard: the focus goes back to the same
// button of the same row ([data-k]), or to the first row when that one is gone.
function keepFocus(box, draw) {
  const a = document.activeElement;
  if (!a || !box.contains(a)) { draw(); return; }
  const holder = a.closest('[data-k]');
  const k = holder && holder.dataset.k;
  const i = holder && holder !== a ? [...holder.querySelectorAll('button')].indexOf(a) : -1;
  draw();
  const again = k != null && [...box.querySelectorAll('[data-k]')].find((e) => e.dataset.k === k);
  const target = again ? (i < 0 ? again : again.querySelectorAll('button')[i] || again.querySelector('button'))
    : box.querySelector(STOPS);
  if (target) target.focus(); else if (cur()) cur().term.focus();
}

// ───────────────────────── git ─────────────────────────
// The Git panel: the repo of the pane you are in, like VS Code's Source Control.
// Staged changes compare the last commit with the index; changes compare the index
// with the files, and that side can be edited (Ctrl+S saves). The diff opens in the
// panel, or over the terminals (git.wide). GitHub runs and releases come from gh.

const git = {
  pid: '', dir: '', st: null, err: '', busy: false, again: false,
  open: null,          // { file, staged }: the diff that is shown
  diff: null,          // what GitDiff returned for it
  view: null,          // the editor: a MergeView (split) or an EditorView (inline)
  edit: null,          // the editor you type in
  saved: '',           // the file as it is on disk, to know about unsaved edits
  dirty: false,
  wide: false,         // the panel covers the terminals
  style: '',           // split | inline, for now (the setting is the default)
  files: null,         // every file of the repo (the Files section), when it is open
  dirs: new Set(),     // the folders unfolded in it
  filter: '',          // what the Files section is filtered by
  fit: false,          // the panel grows so the lines of the open file fit (the button)
  keepW: 0,            // the width while files are open (it only grows)
  loading: null,       // the file being opened, while the last one still shows
  openW: 0,            // the width you dragged the panel to with a file open
  noList: false,       // a file open in the side panel hides the list (you asked)
  focus: null,         // only the changes (true) or the whole file, for now
  doing: new Map(),    // repo (repoKey) → the push, pull, commit… that is running
  msgs: new Map(),     // repo → the commit message being written
  gh: new Map(),       // repo → GhInfo (or 'asking')
  log: null, tags: null, releases: null, runs: null, extrasFor: '',
  jobs: new Map(),     // run id → its jobs, for the runs that are unfolded
  runsAt: 0,
  allRuns: stored('rt.gitAllRuns', false),
};
let gitTimer = 0;
let gitSoonTimer = 0;

const gitFolded = () => stored('rt.gitFold', { history: true, tags: true, releases: true });
const isStaged = (f) => f.kind === 'changed' && f.x !== '.';
const isChanged = (f) => f.kind === 'untracked' || (f.kind === 'changed' && f.y !== '.');
const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
const gitRoot = () => (git.st && git.st.repo ? git.st.root : '');
const repoKey = (pid = git.pid, root = gitRoot()) => pid + '\n' + root;
const gitDoing = () => git.doing.get(repoKey()) || '';
function setDoing(key, op) {
  if (op) git.doing.set(key, op); else git.doing.delete(key);
  if (gitView()) renderGitBar();
  renderFlow();
}
// Git (or Files) is open as a window over the terminals.
const windowed = () => gitView() && git.wide && cfg.git.view === 'window';

function ago(iso) {
  const t = Date.parse(iso);
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(t).toLocaleDateString();
}

// The Git button in the bar shows, without opening the panel, how many files have
// uncommitted changes and how many commits wait to be pushed or pulled.
function setGitBadge(st) {
  const b = document.querySelector('.view-btn[data-view="git"]');
  const repo = !!(st && st.repo);
  const n = repo ? st.files.length : 0;
  const ahead = repo ? st.ahead : 0;
  const behind = repo ? st.behind : 0;
  const parts = [];
  if (n) parts.push(el('span', { class: 'vb-n', text: String(n) }));
  if (behind) parts.push(el('span', { class: 'vb-sync', text: '↓' + behind }));
  if (ahead) parts.push(el('span', { class: 'vb-sync', text: '↑' + ahead }));
  b.replaceChildren(el('span', { text: 'Git' }), ...parts);
  b.classList.toggle('dirty', n > 0);
  $('files-btn').hidden = cfg.git.bar || (!repo && view !== 'files');
  const keys = keyText('git');
  const what = !repo ? 'Git' : [n ? `${n} uncommitted ${n === 1 ? 'change' : 'changes'}` : 'No uncommitted changes',
    ahead ? `${ahead} to push` : '', behind ? `${behind} to pull` : ''].filter(Boolean).join(' · ');
  b.title = keys ? `${what} (${keys})` : what;
}

// Looks again a moment after something happened (a command ended, the folder changed).
function gitSoon(full) {
  renderFlow();
  clearTimeout(gitSoonTimer);
  gitSoonTimer = setTimeout(() => refreshGit(full), 300);
}
function restartGitTimer() {
  clearInterval(gitTimer);
  if (cfg.git.refresh > 0) {
    gitTimer = setInterval(() => { if (document.hasFocus()) refreshGit(); }, cfg.git.refresh * 1000);
  }
}

// Asks git again; the project bar uses it too, so it runs with the panel closed.
// full: the history, tags, releases and runs too.
async function refreshGit(full) {
  if (git.busy) { git.again = git.again === 'full' || full ? 'full' : 'yes'; return; }
  const p = cur();
  const pid = panelProfile();
  const dir = (p && p.cwd) || '';
  git.busy = true;
  let moved = false;
  try {
    const st = dir ? await api.GitStatus(pid, dir) : { repo: false, root: '', files: [] };
    moved = pid !== git.pid || st.root !== gitRoot();
    if (moved && git.open) await closeDiff();
    git.st = st;
    git.err = '';
  } catch (err) {
    git.st = null;
    git.err = String(err && err.message ? err.message : err);
  } finally {
    git.pid = pid;
    git.dir = dir;
    git.busy = false;
  }
  if (moved) {
    git.log = git.tags = git.releases = git.runs = git.files = null;
    git.dirs.clear();
    git.filter = '';
    git.jobs.clear();
    $('git-msg').value = git.msgs.get(gitRoot()) || '';
    if (gitView()) fitMessage();
  }
  if (git.st) flowSeen();
  renderGit();
  if (gitRoot() && gitView()) {
    if (full || moved) loadGitExtras();
    if (git.open) reloadDiff();
  }
  if (git.again) {
    const again = git.again;
    git.again = '';
    refreshGit(again === 'full');
  }
}

// The history and tags, and from GitHub the releases and runs (of the sections that
// are unfolded).
async function loadGitExtras() {
  const root = gitRoot();
  const pid = git.pid;
  if (!root) return;
  const fold = gitFolded();
  const same = () => root === gitRoot() && pid === git.pid;
  const jobs = [];
  if (fold.files === false || view === 'files') jobs.push(api.GitFiles(pid, root).then((f) => { if (same()) git.files = f; }));
  if (!fold.history) jobs.push(api.GitLog(pid, root).then((l) => { if (same()) git.log = l; }));
  if (!fold.tags) jobs.push(api.GitTags(pid, root).then((t) => { if (same()) git.tags = t; }));
  if (cfg.git.github) jobs.push(ghInfo(pid, root).then((info) => {
    if (!info.ready || !same()) return null;
    const more = [];
    if (!fold.releases) more.push(api.GhReleases(pid, root).then((r) => { if (same()) git.releases = r; }));
    if (!fold.actions && !cfg.git.bar) more.push(loadRuns());
    return Promise.allSettled(more);
  }));
  await Promise.allSettled(jobs);
  if (same()) renderGit();
}
// again: ask once more when it was not ready a while ago (true), or in any case ('now').
async function ghInfo(pid, root, again) {
  const k = repoKey(pid, root);
  const known = git.gh.get(k);
  const old = known && !known.then && !known.ready && (again === 'now' || (again && Date.now() - known.at > 120000));
  if (known && !old) return known;
  const asking = api.GhInfo(pid, root).then((info) => { info.at = Date.now(); git.gh.set(k, info); return info; });
  if (!old) git.gh.set(k, asking);
  return asking;
}
const ghKnown = () => {
  const info = git.gh.get(repoKey());
  return info && !info.then ? info : null;
};
// A page of this repo on GitHub, or '' when it is not on GitHub (or gh is not set up).
function ghPage(path) {
  const info = cfg.git.github && ghKnown();
  return info && info.ready ? info.url + path : '';
}
const ghPath = (p) => p.split('/').map(encodeURIComponent).join('/');
// The file as it is on GitHub: on the branch this one tracks, else the default branch.
function ghRef() {
  const up = git.st && git.st.upstream;
  return ghPath(up && up.includes('/') ? up.slice(up.indexOf('/') + 1) : 'HEAD');
}
function ghFilePage(f) {
  if (f.kind === 'untracked' || (f.x === 'A' && f.y === '.')) return '';
  return ghPage(`/blob/${ghRef()}/${ghPath(f.orig || f.path)}`);
}
async function loadRuns() {
  const root = gitRoot();
  const pid = git.pid;
  const info = ghKnown();
  if (!root || !info || !info.ready) return;
  git.runsAt = Date.now();
  try {
    const runs = await api.GhRuns(pid, root, git.allRuns ? '' : (git.st.branch || ''));
    if (root !== gitRoot()) return;
    git.runs = runs;
    for (const id of git.jobs.keys()) {      // the unfolded ones that still run: their jobs too
      const r = runs.find((x) => x.databaseId === id);
      if (r && r.status !== 'completed') loadJobs(id, true);
    }
  } catch (err) {
    git.runs = git.runs || [];
  }
  renderGit();
}
async function loadJobs(id, quiet) {
  try {
    const jobs = await api.GhJobs(git.pid, gitRoot(), id);
    if (git.jobs.has(id)) git.jobs.set(id, jobs);
  } catch (err) { if (!quiet) toast(err); }
  renderGit();
}
const runActive = (r) => r.status !== 'completed';
// Workflow runs: every 10 seconds while one runs, every minute otherwise.
setInterval(() => {
  if (!gitView() || cfg.git.bar || !document.hasFocus() || gitFolded().actions || !cfg.git.github) return;
  const live = (git.runs || []).some(runActive);
  if (live || Date.now() - git.runsAt > 60000) loadRuns();
}, 10000);

// ── drawing ──

// The side panel grows while it shows a diff, so its longest lines fit (up to 75% of
// the window); the width you set or dragged is the least it gets.
function diffWidth() {
  const d = git.diff;
  if (!d || d.binary || d.tooBig || cfg.git.wordWrap) return 0;
  let cols = 0;
  for (const text of [d.original || '', d.modified || '']) {
    for (const line of text.split('\n')) cols = Math.max(cols, line.replace(/\t/g, '    ').length);
  }
  const ctx = diffWidth.ctx || (diffWidth.ctx = document.createElement('canvas').getContext('2d'));
  ctx.font = `${Math.max(10, fontSize - 0.5)}px ${cfg.fontFamily}`;
  const ch = ctx.measureText('0').width;
  const sides = git.open.plain || (git.style || cfg.git.diffStyle) === 'inline' ? 1 : 2;
  const want = sides * (Math.min(cols, 200) * ch + 70) + 20;
  return Math.round(Math.min(want, window.innerWidth * 0.75));
}

// With a file open in the side panel, the list stays beside it (like VS Code), so you
// can switch files without going back; unless you hid it or the window is too small.
const LIST_W = 280;
const listBeside = () => !git.wide && !!git.open && !git.noList && window.innerWidth >= 900;

function layoutGit() {
  const on = gitView();
  const panel = $('panel');
  const beside = on && listBeside();
  panel.classList.toggle('git', on);
  panel.classList.toggle('wide', on && git.wide);
  panel.classList.toggle('beside', beside);
  panel.classList.toggle('window', windowed());
  $('git-shade').hidden = !windowed();
  $('terms').inert = windowed();
  const fit = git.open && git.fit ? diffWidth() : 0;
  let w = beside ? Math.min(Math.max(cfg.git.panelWidth, LIST_W + Math.max(fit, 480)), window.innerWidth * 0.85)
    : Math.max(cfg.git.panelWidth, fit);
  // Going from file to file it does not shrink, so the panel does not jump around.
  if (on && git.open) { w = Math.max(w, Math.min(git.keepW, window.innerWidth * 0.85)); git.keepW = w; } else git.keepW = 0;
  panel.style.width = on && !git.wide ? `${Math.round(git.open && git.openW ? Math.min(git.openW, window.innerWidth - 160) : w)}px` : '';
  $('panel-grip').hidden = !on || git.wide;
  const showDiff = on && (!!git.open || git.wide);
  document.querySelector('#v-git .git-side').hidden = on && !git.wide && !!git.open && !beside;
  document.querySelector('#v-git .git-diff').hidden = !showDiff;
  if (showDiff && !git.open) {
    $('git-diff-title').replaceChildren();
    $('git-diff-tools').replaceChildren(gitTool(ICON.x, 'Close (Esc)', () => showView('')));
    $('git-back').hidden = true;
    $('git-editor').replaceChildren(el('div', { class: 'git-note', text: !gitRoot() ? '' : git.st.files.length || view === 'files' ? 'Pick a file to see it.' : 'Nothing changed since the last commit.' }));
  }
}

function gitTool(path, title, onclick, props) {
  return el('button', Object.assign({ type: 'button', class: 'icon-btn small', title, 'aria-label': title, onclick }, props || {}), icon(path));
}
function gitAct(path, title, onclick, cls) {
  return el('button', { type: 'button', class: 'act icon-act' + (cls ? ' ' + cls : ''), title, 'aria-label': title, onclick }, icon(path));
}
const ICON = {
  plus: 'M8 3v10M3 8h10',
  minus: 'M3 8h10',
  undo: 'M5.5 4.5L3 7l2.5 2.5M3 7h6.5a3 3 0 0 1 0 6H7',
  open: 'M9 3h4v4M13 3L7.5 8.5M11 9.5V13H3V5h3.5',
  up: 'M8 13V3M4 7l4-4 4 4',
  down: 'M8 3v10M4 9l4 4 4-4',
  trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5',
  edit: 'M10.5 3l2.5 2.5L6 12.5H3.5V10z',
  play: 'M5 3.5v9l7-4.5z',
  stop: 'M4.5 4.5h7v7h-7z',
  branch: 'M5 3v10M5 9c0-2 6-1 6-4.5M11 3v1.5',
  prev: 'M4 9.5l4-4 4 4',
  next: 'M4 6.5l4 4 4-4',
  prevFile: 'M8 13V3M4 7l4-4 4 4M3 13h10',
  nextFile: 'M8 3v10M4 9l4 4 4-4M3 3h10',
  split: 'M2.5 3.5h11v9h-11zM8 3.5v9',
  inline: 'M2.5 3.5h11v9h-11zM2.5 8h11',
  wide: 'M3 6V3h3M13 6V3h-3M3 10v3h3M13 10v3h-3',
  narrow: 'M6 3v3H3M10 3v3h3M6 13v-3H3M10 13v-3h3',
  save: 'M3 3h8l2 2v8H3zM5.5 3v3h4.5V3M5.5 13v-4h5v4',
  x: 'M4 4l8 8M12 4l-8 8',
  copy: 'M5.5 5.5h7v7h-7zM3.5 10.5v-7h7',
  grow: 'M2 8h12M5 5L2 8l3 3M11 5l3 3-3 3',
  shrink: 'M1.5 8h4.5M13.5 8H9M4 5l3 3-3 3M12 5L9 8l3 3',
  list: 'M2.5 3.5h11v9h-11zM6 3.5v9',
  fold: 'M5 2.5l3 3 3-3M5 13.5l3-3 3 3M2.5 8h11',
  unfold: 'M5 5.5l3-3 3 3M5 10.5l3 3 3-3M2.5 8h11',
};

// The branch bar, the commit box and the lists.
function renderGit() {
  setGitBadge(git.st);
  renderFlow();
  if (!gitView()) return;
  const st = git.st;
  const repo = !!(st && st.repo);
  const files = view === 'files';
  $('v-git').querySelector('h2 > span').textContent = files ? 'Files' : 'Git';
  $('git-more').hidden = files;
  $('git-repo').hidden = !repo || files;
  $('git-count').textContent = files ? (repo && git.files ? String(git.files.length) : '')
    : repo && st.files.length ? String(st.files.length) : '';
  const box = $('git-lists');
  layoutGit();
  $('git-tabs').hidden = !windowed();
  for (const b of $('git-tabs').children) b.setAttribute('aria-pressed', String(b.dataset.tab === view));
  $('git-write').hidden = !aiOn();
  if (!repo) {
    const p = cur();
    const text = git.err ? git.err : !st ? 'looking…'
      : !(p && p.cwd) ? 'This pane does not say which folder it is in.' : `${shortPath(p.cwd)} is not in a git repo.`;
    box.replaceChildren(el('div', { class: 'empty', text }));
    return;
  }
  if (files) {
    keepFocus(box, () => box.replaceChildren(filesInput(), el('ul', { class: 'rows', id: 'git-files' }, ...fileTree())));
    if (git.open) renderDiffHead();
    return;
  }
  renderGitBar();
  keepFocus(box, () => box.replaceChildren(...gitLists()));
  if (git.open) renderDiffHead();
}

function renderGitBar() {
  const st = git.st;
  if (!st || !st.repo) return;
  const b = $('git-branch');
  b.replaceChildren(icon(ICON.branch), el('span', { text: st.branch || `detached at ${st.commit || '?'}` }));
  b.title = st.upstream ? `${st.branch} → ${st.upstream} · switch branch` : 'Switch branch';
  const s = $('git-sync');
  const doing = gitDoing();
  s.classList.toggle('busy', !!doing);
  s.disabled = $('git-write').disabled = $('git-commit').disabled = !!doing;
  if (doing) {
    s.replaceChildren(icon('M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.6h-2.6'), el('span', { text: GIT_LABEL[doing] + '…' }));
    s.title = 'Working…';
  } else if (!st.branch) {
    s.replaceChildren(el('span', { text: 'Fetch' }));
    s.title = 'git fetch';
  } else if (!st.upstream) {
    s.replaceChildren(icon(ICON.up), el('span', { text: 'Publish' }));
    s.title = `Push ${st.branch} to the remote and track it`;
  } else {
    s.replaceChildren(icon(ICON.down), el('span', { text: String(st.behind) }), icon(ICON.up), el('span', { text: String(st.ahead) }));
    s.title = st.ahead || st.behind ? `${st.behind} to pull, ${st.ahead} to push · click to sync` : `Up to date with ${st.upstream} (as of the last fetch) · click to fetch`;
  }
  const staged = st.files.some(isStaged);
  $('git-msg').placeholder = `Message (${isMac ? '⌘' : 'Ctrl+'}Enter to commit on "${st.branch || 'HEAD'}")`;
  $('git-commit').textContent = staged || !cfg.git.smartCommit || !st.files.length ? 'Commit' : 'Commit all';
  $('git-commit').title = staged ? 'Commit the staged changes' : cfg.git.smartCommit ? 'Nothing is staged: commit every change' : 'Stage changes first';
}

function gitGroup(key, title, count, acts, rows, opts) {
  const fold = gitFolded();
  const open = opts && opts.open !== undefined ? opts.open : !fold[key];
  const head = el('div', { class: 'git-group', 'data-k': 'group:' + key },
    el('button', {
      class: 'group-head', 'aria-expanded': String(open), title: open ? 'Fold' : 'Unfold',
      onclick: () => {
        const f = gitFolded();
        f[key] = open;
        store('rt.gitFold', f);
        renderGit();
        if (!f[key] && ['files', 'history', 'tags', 'releases', 'actions'].includes(key)) loadGitExtras();
      },
    }, icon('M4 6.5l4 4 4-4'), el('span', { text: title }), count !== '' ? el('span', { class: 'count', text: String(count) }) : null),
    acts && acts.length ? el('div', { class: 'acts' }, ...acts) : null);
  if (!open) return [head];
  return [head, rows];
}

const MAX_ROWS = 400;
function fileRows(files, staged) {
  const shown = files.slice(0, MAX_ROWS).map((f) => gitFileRow(f, staged));
  if (files.length > MAX_ROWS) shown.push(el('li', { class: 'empty', text: `and ${files.length - MAX_ROWS} more` }));
  return el('ul', { class: 'rows' }, ...shown);
}

function gitFileRow(f, staged) {
  const letter = f.kind === 'conflict' ? '!' : f.kind === 'untracked' ? 'U' : staged ? f.x : f.y;
  const name = baseName(f.path);
  const dir = f.path.length > name.length ? f.path.slice(0, -name.length - 1) : '';
  const sel = git.open && git.open.file.path === f.path && git.open.staged === staged;
  const root = gitRoot();
  const acts = [];
  const page = ghFilePage(f);
  if (page) acts.push(gitAct(ICON.open, 'Open on GitHub', () => api.OpenURL(page)));
  if (staged) {
    acts.push(gitAct(ICON.minus, 'Unstage', () => gitDo(() => api.GitUnstage(git.pid, root, [f.path]))));
  } else {
    acts.push(gitAct(ICON.undo, f.kind === 'untracked' ? 'Delete this new file' : 'Discard the changes', (ev) => armed2(ev, () => discard([f]))));
    acts.push(gitAct(ICON.plus, f.kind === 'conflict' ? 'Mark as resolved (stage)' : 'Stage', () => gitDo(() => api.GitStage(git.pid, root, [f.path]))));
  }
  return el('li', { class: 'row git-file' + (sel ? ' sel' : ''), 'data-k': (staged ? 's:' : 'w:') + f.path },
    el('button', { class: 'main', title: (f.orig ? `${f.orig} → ` : '') + f.path, onclick: () => openDiff(f, staged) },
      el('span', { class: 'name' + (letter === 'D' ? ' gone' : ''), text: name }),
      dir ? el('span', { class: 'sub', text: dir }) : null),
    el('div', { class: 'acts' }, ...acts),
    f.add || f.del ? el('span', { class: 'lines' }, el('span', { class: 'fl-add', text: '+' + f.add }), el('span', { class: 'fl-del', text: '−' + f.del })) : null,
    el('span', { class: 'st st-' + (letter === '!' ? 'C' : letter), text: letter, title: GIT_STATE[letter] || '' }));
}
const GIT_STATE = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', U: 'untracked', T: 'type changed', '!': 'conflict' };

// A button that asks "sure?" first: the second click within 3 seconds does it.
function armed2(ev, run) {
  const b = ev.currentTarget;
  if (!b.classList.contains('armed')) {
    b.classList.add('armed');
    b.title = 'Click again to confirm';
    setTimeout(() => { b.classList.remove('armed'); }, 3000);
    return;
  }
  b.classList.remove('armed');
  run();
}

async function discard(files) {
  const tracked = files.filter((f) => f.kind !== 'untracked').map((f) => f.path);
  const untracked = files.filter((f) => f.kind === 'untracked').map((f) => f.path);
  if (git.open && files.some((f) => f.path === git.open.file.path)) { git.dirty = false; await closeDiff(true); }
  gitDo(() => api.GitDiscard(git.pid, gitRoot(), tracked, untracked));
}

// Runs a git call and looks again; an error is shown.
async function gitDo(call, done, full) {
  try {
    await call();
    if (done) toast(done, true);
  } catch (err) {
    toast(err);
  }
  await refreshGit(full);
}

function gitLists() {
  const st = git.st;
  const root = gitRoot();
  const conflicts = st.files.filter((f) => f.kind === 'conflict');
  const staged = st.files.filter(isStaged);
  const changes = st.files.filter((f) => f.kind !== 'conflict' && isChanged(f));
  const out = [];
  if (!st.files.length) out.push(el('div', { class: 'empty', text: 'No changes.' }));
  if (conflicts.length) {
    out.push(...gitGroup('conflicts', 'Merge conflicts', conflicts.length, [], fileRows(conflicts, false), { open: true }));
  }
  if (staged.length) {
    out.push(...gitGroup('staged', 'Staged changes', staged.length, [
      gitAct(ICON.minus, 'Unstage all', () => gitDo(() => api.GitUnstage(git.pid, root, []))),
    ], fileRows(staged, true)));
  }
  if (changes.length) {
    out.push(...gitGroup('changes', 'Changes', changes.length, [
      gitAct(ICON.undo, 'Discard all changes', (ev) => armed2(ev, () => discard(changes))),
      gitAct(ICON.plus, 'Stage all', () => gitDo(() => api.GitStage(git.pid, root, changes.map((f) => f.path)))),
    ], fileRows(changes, false)));
  }
  out.push(...(windowed() ? [] : filesGroup()), ...historyGroup(), ...tagsGroup());
  if (cfg.git.github) out.push(...githubGroups());
  return out;
}

// Files: every file of the repo, as folders you unfold, or filtered by name. A file with
// changes opens its diff; the others open as they are, and you can edit them.
function filesGroup() {
  const open = gitFolded().files === false;
  const files = git.files;
  if (!open) return gitGroup('files', 'Files', '', [], null, { open: false });
  const box = el('div', { class: 'git-files-box' }, filesInput(), el('ul', { class: 'rows', id: 'git-files' }, ...fileTree()));
  return gitGroup('files', 'Files', files ? files.length : '', [
    ...(ghPage('') ? [gitAct(ICON.open, 'Open the repo on GitHub', () => api.OpenURL(ghPage(`/tree/${ghRef()}`)))] : []),
    gitAct(ICON.fold, 'Fold every folder', () => { git.dirs.clear(); renderGit(); }),
  ], box, { open: true });
}

function filesInput() {
  const input = git.filterInput || (git.filterInput = el('input', {
    type: 'search', class: 'git-filter', placeholder: 'Filter files', spellcheck: 'false', 'aria-label': 'Filter files',
    oninput: (ev) => { git.filter = ev.target.value; $('git-files').replaceChildren(...fileTree()); },
  }));
  input.value = git.filter;
  input.title = `Search inside the files: ${keyText('searchFiles')} · open a file by name: ${keyText('openFile')}`;
  return input;
}

function fileTree() {
  const files = git.files;
  if (!files) return [el('li', { class: 'empty', text: 'looking…' })];
  if (!files.length) return [el('li', { class: 'empty', text: 'No files.' })];
  const marks = new Map();
  for (const f of git.st.files) marks.set(f.path, f.kind === 'conflict' ? '!' : f.kind === 'untracked' ? 'U' : f.y !== '.' ? f.y : f.x);
  const q = git.filter.trim().toLowerCase();
  if (q) {
    const hits = files.filter((p) => p.toLowerCase().includes(q));
    if (!hits.length) return [el('li', { class: 'empty', text: 'No file matches.' })];
    const rows = hits.slice(0, MAX_ROWS).map((p) => treeFile(p, 0, marks, true));
    if (hits.length > MAX_ROWS) rows.push(el('li', { class: 'empty', text: `and ${hits.length - MAX_ROWS} more` }));
    return rows;
  }
  // A folder is changed when a file in it is.
  const changedDirs = new Set();
  for (const p of marks.keys()) for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) changedDirs.add(p.slice(0, i));
  const rows = [];
  const walk = (prefix, depth) => {
    const dirs = new Set();
    const here = [];
    for (const p of files) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const i = rest.indexOf('/');
      if (i < 0) here.push(p); else dirs.add(rest.slice(0, i));
    }
    for (const d of [...dirs].sort()) {
      const path = prefix + d;
      const isOpen = git.dirs.has(path);
      rows.push(treeDir(path, d, depth, isOpen, changedDirs.has(path)));
      if (isOpen && rows.length < 3000) walk(path + '/', depth + 1);
    }
    for (const p of here) if (rows.length < 3000) rows.push(treeFile(p, depth, marks, false));
  };
  walk('', 0);
  return rows;
}

function treeDir(path, name, depth, open, changed) {
  const gh = ghPage('') ? ghPage(`/tree/${ghRef()}/${ghPath(path)}`) : '';
  return el('li', { class: 'row tree', 'data-k': 'd:' + path, style: `padding-left: ${8 + depth * 14}px` },
    el('button', {
      class: 'main', title: path, 'aria-expanded': String(open),
      onclick: () => { if (open) git.dirs.delete(path); else git.dirs.add(path); renderGit(); },
    }, icon(open ? 'M4 6.5l4 4 4-4' : 'M6.5 4l4 4-4 4'), el('span', { class: 'name dir' + (changed ? ' changed' : ''), text: name })),
    el('div', { class: 'acts' },
      gh ? gitAct(ICON.open, 'Open on GitHub', () => api.OpenURL(gh)) : null,
      gitAct(ICON.copy, 'Copy the path', () => { rt.ClipboardSetText(path); toast(`Copied ${path}`, true); })));
}

function treeFile(path, depth, marks, flat) {
  const name = baseName(path);
  const dir = path.length > name.length ? path.slice(0, -name.length - 1) : '';
  const mark = marks.get(path);
  const gh = mark !== 'U' && mark !== 'A' && ghPage('') ? ghPage(`/blob/${ghRef()}/${ghPath(path)}`) : '';
  const sel = git.open && git.open.file.path === path;
  return el('li', { class: 'row tree' + (sel ? ' sel' : ''), 'data-k': 'f:' + path, style: `padding-left: ${8 + depth * 14 + (flat ? 0 : 16)}px` },
    el('button', { class: 'main', title: path + (mark ? '\nHas changes: click to see them' : ''), onclick: () => openRepoFile(path) },
      el('span', { class: 'name' + (mark ? ' changed' : ''), text: name }),
      flat && dir ? el('span', { class: 'sub', text: dir }) : null),
    el('div', { class: 'acts' },
      gh ? gitAct(ICON.open, 'Open on GitHub', () => api.OpenURL(gh)) : null,
      gitAct(ICON.copy, 'Copy the path', () => { rt.ClipboardSetText(path); toast(`Copied ${path}`, true); })),
    mark ? el('span', { class: 'st st-' + (mark === '!' ? 'C' : mark), text: mark, title: GIT_STATE[mark] || '' }) : null);
}

// A file from the Files section: its diff when it has changes, else the file itself.
// line: open the file itself at that line (from a search), even when it has changes.
function openRepoFile(path, line) {
  if (line) {
    git.gotoLine = line;
    if (git.open && git.open.plain && git.open.file.path === path && git.view) { gotoLine(); return; }
    openDiff({ path, kind: 'untracked', x: '?', y: '?' }, false, true);
    return;
  }
  const f = git.st.files.find((x) => x.path === path);
  if (f) { openDiff(f, f.kind !== 'conflict' && !isChanged(f) && isStaged(f)); return; }
  openDiff({ path, kind: 'untracked', x: '?', y: '?' }, false, true);
}

function historyGroup() {
  const log = git.log;
  const rows = el('ul', { class: 'rows' }, ...(!log ? [el('li', { class: 'empty', text: 'looking…' })]
    : !log.length ? [el('li', { class: 'empty', text: 'No commits yet.' })]
      : log.map((c) => el('li', { class: 'row', 'data-k': 'c:' + c.hash },
        el('button', {
          class: 'main', title: `${c.subject}\n${c.author} · ${c.when}${c.refs ? '\n' + c.refs : ''}\nClick to copy ${c.hash}`,
          onclick: () => { rt.ClipboardSetText(c.hash); toast(`Copied ${c.hash}`, true); },
        },
        el('span', { class: 'hash', text: c.hash }),
        el('span', { class: 'name', text: c.subject }),
        c.refs ? el('span', { class: 'refs', text: c.refs.replace(/HEAD -> /, '').split(', ').filter((r) => r !== 'HEAD')[0] || '' }) : null),
        ghPage('') ? el('div', { class: 'acts' }, gitAct(ICON.open, 'Open on GitHub', () => api.OpenURL(ghPage('/commit/' + c.hash)))) : null))));
  return gitGroup('history', 'History', '', [], rows);
}

function tagsGroup() {
  const tags = git.tags;
  const rows = el('ul', { class: 'rows' }, ...(!tags ? [el('li', { class: 'empty', text: 'looking…' })]
    : !tags.length ? [el('li', { class: 'empty', text: 'No tags.' })]
      : tags.map((t) => el('li', { class: 'row', 'data-k': 't:' + t.name },
        el('button', {
          class: 'main', title: `${t.name} · ${t.annotated ? 'annotated' : 'lightweight'} · ${t.commit} · ${t.when}${t.message ? '\n' + t.message : ''}\nClick to copy the name`,
          onclick: () => { rt.ClipboardSetText(t.name); toast(`Copied ${t.name}`, true); },
        }, el('span', { class: 'name', text: t.name }), el('span', { class: 'sub', text: t.when })),
        el('div', { class: 'acts' },
          ghPage('') ? gitAct(ICON.open, 'Open on GitHub', () => api.OpenURL(ghPage('/tree/' + encodeURIComponent(t.name)))) : null,
          gitAct(ICON.up, 'Push this tag', () => pushTag(t.name)),
          gitAct(ICON.edit, 'Edit, rename or move', () => tagDialog(t)),
          gitAct(ICON.trash, 'Delete', () => deleteTag(t), 'danger'))))));
  return gitGroup('tags', 'Tags', tags && tags.length ? tags.length : '', [
    ...(ghPage('') ? [gitAct(ICON.open, 'Open the tags page on GitHub', () => api.OpenURL(ghPage('/tags')))] : []),
    gitAct(ICON.down, 'Fetch tags', () => gitSync('fetchTags')),
    gitAct(ICON.up, 'Push all tags', () => gitSync('pushTags')),
    gitAct(ICON.plus, 'New tag', () => tagDialog(null)),
  ], rows);
}

function githubGroups() {
  const info = ghKnown();
  if (!info) return gitGroup('github', 'GitHub', '', [], el('div', { class: 'empty', text: 'looking…' }), { open: true });
  if (!info.ready) {
    const note = el('div', { class: 'empty' });
    if (info.problem === 'missing') {
      note.append('Install the GitHub CLI (gh) to see Actions and releases. ',
        el('button', { class: 'link', text: 'cli.github.com', onclick: () => api.OpenURL('https://cli.github.com') }));
    } else if (info.problem === 'auth') {
      note.append('Log in to GitHub to see Actions and releases. ',
        el('button', { class: 'link', text: 'Run gh auth login', onclick: () => openTab({ profileId: git.pid, cwd: gitRoot(), run: 'gh auth login' }) }));
    } else {
      note.title = info.error || '';
      note.append('This repo is not on GitHub, or gh cannot reach it.');
    }
    return gitGroup('github', 'GitHub', '', [], note, { open: true });
  }
  return [...releasesGroup(info), ...(cfg.git.bar ? [] : actionsGroup(info))];   // the bar has its own Actions window
}

function releasesGroup(info) {
  const rels = git.releases;
  const rows = el('ul', { class: 'rows' }, ...(!rels ? [el('li', { class: 'empty', text: 'looking…' })]
    : !rels.length ? [el('li', { class: 'empty', text: 'No releases.' })]
      : rels.map((r) => {
        const page = `${info.url}/releases/tag/${encodeURIComponent(r.tagName)}`;
        const badge = r.isDraft ? 'draft' : r.isPrerelease ? 'pre-release' : r.isLatest ? 'latest' : '';
        return el('li', { class: 'row', 'data-k': 'r:' + r.tagName },
          el('button', { class: 'main', title: `${r.name || r.tagName} · ${r.tagName}\nOpen on GitHub`, onclick: () => api.OpenURL(page) },
            el('span', { class: 'name', text: r.name || r.tagName }),
            badge ? el('span', { class: 'badge' + (badge === 'latest' ? ' on' : ''), text: badge }) : null,
            el('span', { class: 'sub', text: ago(r.publishedAt || r.createdAt) })),
          el('div', { class: 'acts' },
            gitAct(ICON.open, 'Open on GitHub', () => api.OpenURL(page)),
            gitAct(ICON.trash, 'Delete this release', () => deleteRelease(r), 'danger')));
      })));
  return gitGroup('releases', 'Releases', '', [
    gitAct(ICON.open, 'Open the releases page', () => api.OpenURL(info.url + '/releases')),
    gitAct(ICON.plus, 'New release', () => releaseDialog(info)),
  ], rows);
}

const RUN_ICON = { ok: 'M3.5 8.5l3 3 6-7', fail: 'M4.5 4.5l7 7M11.5 4.5l-7 7', skip: 'M4 8h8' };
function runState(x) {
  if (x.status !== 'completed') return x.status === 'in_progress' ? 'run' : 'wait';
  return x.conclusion === 'success' ? 'ok' : x.conclusion === 'skipped' || x.conclusion === 'cancelled' || x.conclusion === 'neutral' ? 'skip' : 'fail';
}
function runDot(x) {
  const s = runState(x);
  const dot = el('span', { class: 'run-st ' + s, title: x.status === 'completed' ? x.conclusion : x.status.replace('_', ' ') });
  if (RUN_ICON[s]) dot.append(icon(RUN_ICON[s]));
  return dot;
}
function actionsGroup(info) {
  const runs = git.runs;
  const items = !runs ? [el('li', { class: 'empty', text: 'looking…' })]
    : !runs.length ? [el('li', { class: 'empty', text: git.allRuns ? 'No workflow runs.' : 'No runs for this branch.' })]
      : runs.flatMap((r) => {
        const id = r.databaseId;
        const open = git.jobs.has(id);
        const acts = [gitAct(ICON.open, 'Open on GitHub', () => api.OpenURL(r.url))];
        if (runActive(r)) acts.push(gitAct(ICON.stop, 'Cancel', (ev) => armed2(ev, () => runAction(r, 'cancel')), 'danger'));
        else {
          if (r.conclusion === 'failure') acts.push(gitAct(ICON.play, 'Re-run the failed jobs', () => runAction(r, 'rerunFailed')));
          acts.push(gitAct('M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.6h-2.6', 'Re-run all jobs', () => runAction(r, 'rerun')));
        }
        const row = el('li', { class: 'row run', 'data-k': 'run:' + id },
          el('button', {
            class: 'main', 'aria-expanded': String(open), title: `${r.displayTitle}\n${r.workflowName} #${r.number} · ${r.event} · ${r.headBranch}\n${open ? 'Hide' : 'Show'} the jobs`,
            onclick: () => {
              if (git.jobs.has(id)) git.jobs.delete(id); else { git.jobs.set(id, null); loadJobs(id); }
              renderGit();
            },
          },
          runDot(r),
          el('span', { class: 'name', text: r.displayTitle }),
          el('span', { class: 'sub', text: `${r.workflowName} · ${git.allRuns ? r.headBranch + ' · ' : ''}${ago(r.createdAt)}` })),
          el('div', { class: 'acts' }, ...acts));
        if (!open) return [row];
        const jobs = git.jobs.get(id);
        const sub = !jobs ? [el('li', { class: 'empty job', text: 'looking…' })]
          : jobs.flatMap((j) => {
            const steps = runState(j) === 'ok' ? [] : (j.steps || []).filter((s) => runState(s) !== 'ok' || j.status !== 'completed');
            return [el('li', { class: 'row job' },
              el('button', { class: 'main', title: `${j.name} · open on GitHub`, onclick: () => api.OpenURL(j.url) },
                runDot(j), el('span', { class: 'name', text: j.name }),
                el('span', { class: 'sub', text: jobTime(j) }))),
            ...steps.map((s) => el('li', { class: 'row step' }, el('span', { class: 'main' }, runDot(s), el('span', { class: 'name', text: s.name }))))];
          });
        return [row, ...sub];
      });
  return gitGroup('actions', 'Actions', runs && runs.some(runActive) ? `${runs.filter(runActive).length} running` : '', [
    el('button', {
      type: 'button', class: 'act', text: git.allRuns ? 'all branches' : 'this branch', title: 'Show the runs of this branch, or of all of them',
      onclick: () => { git.allRuns = !git.allRuns; store('rt.gitAllRuns', git.allRuns); git.runs = null; renderGit(); loadRuns(); },
    }),
    gitAct(ICON.open, 'Open Actions on GitHub', () => api.OpenURL(info.url + '/actions')),
  ], el('ul', { class: 'rows' }, ...items));
}
function jobTime(j) {
  const a = Date.parse(j.startedAt);
  const b = Date.parse(j.completedAt) || Date.now();
  if (!a || b < a) return j.status === 'queued' ? 'queued' : '';
  const s = Math.round((b - a) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}
async function runAction(r, op) {
  try {
    await api.GhRunAction(git.pid, gitRoot(), r.databaseId, op);
    toast(op === 'cancel' ? 'Cancelling the run' : 'Started again', true);
  } catch (err) { toast(err); }
  setTimeout(loadRuns, 1500);
}

// ── commit, push, pull ──

const GIT_LABEL = { push: 'Push', pull: 'Pull', fetch: 'Fetch', sync: 'Sync', pushTags: 'Push tags', fetchTags: 'Fetch tags', commit: 'Commit', claude: 'Claude is writing the message' };
const GIT_CMD = { push: 'git push', pull: 'git pull', fetch: 'git fetch --prune', sync: 'git pull && git push', pushTags: 'git push --tags', fetchTags: 'git fetch --tags' };

async function gitCommit(opts) {
  opts = opts || {};
  const st = git.st;
  if (!st || !st.repo || gitDoing()) return;
  const where = { pid: git.pid, root: st.root };
  const key = repoKey();
  const msg = $('git-msg').value.trim();
  let all = !!opts.all;
  if (!opts.amend && !all && !st.files.some(isStaged)) {
    if (!st.files.length) { toast('Nothing to commit.', true); return; }
    if (!cfg.git.smartCommit) { toast('Nothing is staged. Stage files with +, or turn on "Commit all when nothing is staged" in Settings → Git.'); return; }
    all = true;
  }
  if (!msg && !opts.amend) { toast('Write a commit message first.'); $('git-msg').focus(); return; }
  if (!await saveDiff(true)) return;
  setDoing(key, 'commit');
  try {
    const out = await api.GitCommit(where.pid, st.root, msg, all, !!opts.amend);
    if (repoKey() === key) { $('git-msg').value = ''; fitMessage(); }
    git.msgs.delete(st.root);
    toast(out || 'Committed', true);
  } catch (err) {
    toast(err);
    return;
  } finally {
    setDoing(key, '');
    await refreshGit(true);
  }
  if (opts.push) gitSync('push', { where });
}

function syncOp() {
  const st = git.st;
  if (!st.branch) return 'fetch';
  if (!st.upstream) return 'push';
  if (st.ahead && st.behind) return 'sync';
  if (st.ahead) return 'push';
  if (st.behind) return 'pull';
  return 'fetch';
}

// where: { pid, root }, when it may not be the repo you are in any more · asked: do not
// ask again.
async function gitSync(op, { where, asked } = {}) {
  let st = git.st;
  if (!where) {
    if (!st || !st.repo) return;
    where = { pid: git.pid, root: st.root };
  }
  const { pid, root } = where;
  const key = repoKey(pid, root);
  if (git.doing.has(key)) return;
  if (key !== repoKey() || asked) { try { st = await api.GitStatus(pid, root); } catch (err) { toast(err); return; } }
  if (!asked && (op === 'pushTags' || ((op === 'push' || op === 'sync') && cfg.git.confirmPush))) {
    const where = st.upstream || 'the remote, as a new branch';
    const text = op === 'pushTags'
      ? 'Push every local tag to the remote. A new tag can start a workflow (a release build, for example).'
      : op === 'sync' ? `Pull ${st.behind} and push ${st.ahead} commit${st.ahead === 1 ? '' : 's'} of ${st.branch} (${where}).`
        : `Push ${st.upstream ? `${st.ahead} commit${st.ahead === 1 ? '' : 's'} of ` : ''}${st.branch} to ${where}.`;
    if (!await dialog({ title: GIT_LABEL[op] + '?', text, ok: GIT_LABEL[op] })) return;
  }
  setDoing(key, op);
  try {
    await fetchOf(key).running;   // two at once would fight for git's locks
    await api.GitSync(pid, root, op);
    if (op === 'fetch' || op === 'pull' || op === 'sync') Object.assign(fetchOf(key), { at: Date.now(), ok: true, err: '' });
    if (op === 'push' || op === 'sync') api.GitStatus(pid, root).then((now) => watchPush(pid, now)).catch(() => {});
    toast({ push: 'Pushed', pull: 'Pulled', fetch: 'Fetched', sync: 'Synced', pushTags: 'Tags pushed', fetchTags: 'Tags fetched' }[op], true);
  } catch (err) {
    gitFailed(GIT_LABEL[op], err, GIT_CMD[op], where);
  } finally {
    setDoing(key, '');
    refreshGit(true);
  }
}

// A command that went wrong: say what git said, and offer to run it in a terminal (a
// password or a key it could not ask for here).
async function gitFailed(what, err, cmd, { pid, root } = { pid: git.pid, root: gitRoot() }) {
  const msg = String(err && err.message ? err.message : err);
  const ok = await dialog({ title: `${what} failed`, text: msg, ok: 'Run in a terminal', pre: true });
  if (!ok) return;
  const windows = profile(pid) && profile(pid).kind === 'windows';
  if (windowed()) showView('');
  openTab({ profileId: pid, cwd: root, run: windows ? cmd.replace(/ && /g, '; ') : cmd });
}

// ── tags and releases ──

function nextVersion() {
  const t = (git.tags || []).map((x) => x.name).find((n) => /^v?\d+\.\d+\.\d+$/.test(n));
  if (!t) return 'v0.1.0';
  const m = /^(v?)(\d+)\.(\d+)\.(\d+)$/.exec(t);
  return `${m[1]}${m[2]}.${m[3]}.${Number(m[4]) + 1}`;
}

async function tagDialog(t) {
  const root = gitRoot();
  if (!git.tags) { try { git.tags = await api.GitTags(git.pid, root); } catch (_) { git.tags = []; } }
  const v = await dialog({
    title: t ? `Tag ${t.name}` : 'New tag',
    text: t ? 'Rename it, change its message, or move it to another commit.' : 'A message makes it an annotated tag.',
    ok: t ? 'Save' : 'Create',
    fields: [
      { key: 'name', label: 'Name', value: t ? t.name : nextVersion(), mono: true },
      { key: 'message', label: 'Message', value: t ? t.message : '', placeholder: 'Optional' },
      { key: 'ref', label: 'Commit', value: t ? t.commit : '', placeholder: 'HEAD', mono: true },
      { key: 'push', label: t ? 'Update it on the remote too' : 'Push it', type: 'check', value: false,
        help: 'A pushed tag can start a workflow, like a release build.' },
    ],
  });
  if (!v) return;
  const name = v.name.trim();
  if (!name) return;
  try {
    if (!t) {
      await api.GitTag(git.pid, root, { name, message: v.message, ref: v.ref.trim(), force: false, push: v.push });
      toast(`Tag ${name} created` + (v.push ? ' and pushed' : ''), true);
    } else if (name === t.name) {
      await api.GitTag(git.pid, root, { name, message: v.message, ref: v.ref.trim() || t.commit, force: true, push: v.push });
      toast(`Tag ${name} updated`, true);
    } else {
      await api.GitTag(git.pid, root, { name, message: v.message, ref: v.ref.trim() || t.commit, force: false, push: v.push });
      await api.GitDeleteTag(git.pid, root, t.name, v.push);
      toast(`Tag ${t.name} is now ${name}`, true);
    }
  } catch (err) {
    toast(err);
  }
  refreshGit(true);
}

async function pushTag(name) {
  const ok = await dialog({ title: `Push ${name}?`, text: `Push the tag ${name} to the remote. A new tag can start a workflow, like a release build.`, ok: 'Push' });
  if (!ok) return;
  try { await api.GitPushTag(git.pid, gitRoot(), name, false); toast(`Pushed ${name}`, true); } catch (err) { gitFailed(`Push ${name}`, err, `git push origin refs/tags/${name}`); }
  refreshGit(true);
}

async function deleteTag(t) {
  const v = await dialog({
    title: `Delete ${t.name}?`, ok: 'Delete', danger: true,
    fields: [{ key: 'remote', label: 'Delete it on the remote too', type: 'check', value: false }],
  });
  if (!v) return;
  try { await api.GitDeleteTag(git.pid, gitRoot(), t.name, v.remote); toast(`Deleted ${t.name}`, true); } catch (err) { toast(err); }
  refreshGit(true);
}

async function releaseDialog(info) {
  if (!git.tags) { try { git.tags = await api.GitTags(git.pid, gitRoot()); } catch (_) { git.tags = []; } }
  const tag = nextVersion();
  const v = await dialog({
    title: 'New release',
    text: `Publishes a release of ${info.repo} on GitHub. If the tag does not exist yet, GitHub makes it on the target, and workflows that run on new tags start.`,
    ok: 'Publish',
    fields: [
      { key: 'tag', label: 'Tag', value: tag, mono: true },
      { key: 'title', label: 'Title', value: '', placeholder: 'Same as the tag' },
      { key: 'target', label: 'Target', value: git.st.branch || '', placeholder: 'The default branch', mono: true, help: 'A branch or commit, used when the tag is new.' },
      { key: 'notes', label: 'Notes', type: 'textarea', value: '', placeholder: 'What changed (Markdown)' },
      { key: 'generate', label: 'Add notes made from the commits and pull requests', type: 'check', value: true },
      { key: 'draft', label: 'Draft (not public yet)', type: 'check', value: false },
      { key: 'prerelease', label: 'Pre-release', type: 'check', value: false },
    ],
  });
  if (!v || !v.tag.trim()) return;
  try {
    const url = await api.GhCreateRelease(git.pid, gitRoot(), {
      tag: v.tag.trim(), title: v.title.trim(), notes: v.notes, generate: v.generate, draft: v.draft, prerelease: v.prerelease, target: v.target.trim(),
    });
    toast(`Release ${v.tag.trim()} published` + (url ? `\n${url}` : ''), true);
  } catch (err) {
    toast(err);
  }
  await api.GitSync(git.pid, gitRoot(), 'fetchTags').catch(() => {});
  refreshGit(true);
}

async function deleteRelease(r) {
  const v = await dialog({
    title: `Delete the release ${r.name || r.tagName}?`, ok: 'Delete', danger: true,
    text: 'It is deleted on GitHub. Its assets go with it.',
    fields: [{ key: 'tag', label: `Delete the tag ${r.tagName} too`, type: 'check', value: false }],
  });
  if (!v) return;
  try { await api.GhDeleteRelease(git.pid, gitRoot(), r.tagName, v.tag); toast('Release deleted', true); } catch (err) { toast(err); }
  refreshGit(true);
}

// ── branches and the menus ──

async function branchMenu(anchor) {
  const root = gitRoot();
  let list = [];
  try { list = await api.GitBranches(git.pid, root); } catch (err) { toast(err); return; }
  const local = list.filter((b) => !b.remote);
  const remote = list.filter((b) => b.remote && !local.some((l) => b.name.endsWith('/' + l.name)));
  const sw = (name) => gitDo(() => api.GitSwitch(git.pid, root, name, false), `On ${name}`, true);
  openMenu(anchor, [
    { label: 'New branch…', run: async () => {
      const v = await dialog({ title: 'New branch', text: `From ${git.st.branch || git.st.commit}; you go to it, with your changes.`, ok: 'Create', fields: [{ key: 'name', label: 'Name', value: '', mono: true }] });
      if (v && v.name.trim()) gitDo(() => api.GitSwitch(git.pid, root, v.name.trim(), true), `On ${v.name.trim()}`, true);
    } },
    ...local.map((b) => ({ label: (b.current ? '✓ ' : '') + b.name, run: () => { if (!b.current) sw(b.name); } })),
    ...remote.map((b) => ({ label: b.name, run: () => sw(b.name.slice(b.name.indexOf('/') + 1)) })),
  ]);
}

function moreMenu(anchor) {
  const st = git.st;
  const info = ghKnown();
  const repo = !!(st && st.repo);
  const items = [{ label: 'Refresh', run: () => refreshGit(true) }];
  if (repo) {
    items.push(
      { label: 'Pull', run: () => gitSync('pull') },
      { label: 'Push', run: () => gitSync('push') },
      { label: 'Fetch', run: () => gitSync('fetch') },
      { label: 'Stage all changes', run: () => gitDo(() => api.GitStage(git.pid, st.root, [])) },
      { label: 'Unstage all', run: () => gitDo(() => api.GitUnstage(git.pid, st.root, [])) },
      { label: 'New tag…', run: () => tagDialog(null) },
    );
    if (info && info.ready) {
      items.push({ label: 'New release…', run: () => releaseDialog(info) }, { label: 'Open on GitHub', run: () => api.OpenURL(info.url) });
    }
    items.push({ label: 'Terminal in the repo', run: () => openTab({ profileId: git.pid, cwd: st.root }) });
  }
  items.push({ label: git.wide ? 'Show in the side panel' : 'Show over the terminals', run: () => toggleGitWide() }, { label: 'Git settings', run: () => openSettings('git') });
  openMenu(anchor, items);
}

function commitMenu(anchor) {
  openMenu(anchor, [
    ...(aiOn() ? [{ label: 'Commit with Claude', run: () => claudeCommit() }, { label: 'Commit with Claude and push', run: () => claudeCommit({ push: true }) }] : []),
    { label: 'Commit', run: () => gitCommit({}) },
    { label: 'Commit and push', run: () => gitCommit({ push: true }) },
    { label: 'Commit all (stage every change)', run: () => gitCommit({ all: true }) },
    { label: 'Amend the last commit', run: () => gitCommit({ amend: true }) },
  ]);
}

function toggleGitWide() {
  git.wide = !git.wide;
  layoutGit();
  if (git.open) renderDiffHead();
  if (git.edit) git.edit.requestMeasure();
}

$('git-refresh').addEventListener('click', () => refreshGit(true));
$('git-more').addEventListener('click', (ev) => { if (!$('menu').hidden) closeMenu(); else moreMenu(ev.currentTarget); });
$('git-branch').addEventListener('click', (ev) => { if (!$('menu').hidden) closeMenu(); else branchMenu(ev.currentTarget); });
$('git-commit-more').addEventListener('click', (ev) => { if (!$('menu').hidden) closeMenu(); else commitMenu(ev.currentTarget); });
$('git-sync').addEventListener('click', () => { if (git.st && git.st.repo) gitSync(syncOp()); });
$('git-commit').addEventListener('click', () => gitCommit({}));
$('git-back').addEventListener('click', () => closeDiff());
$('git-write').addEventListener('click', () => claudeCommit({ write: true }));
$('git-tabs').addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b && b.dataset.tab !== view) showView(b.dataset.tab); });
$('git-shade').addEventListener('click', () => showView(''));
function fitMessage() {
  const box = $('git-msg');
  box.style.height = '';
  box.style.height = `${Math.min(160, box.scrollHeight + 2)}px`;
}
$('git-msg').addEventListener('input', (ev) => {
  if (gitRoot()) git.msgs.set(gitRoot(), ev.target.value);
  fitMessage();
});
$('git-msg').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); gitCommit({}); }
});

// The side panel's width while it shows Git: drag its left edge.
$('panel-grip').addEventListener('pointerdown', (ev) => {
  const grip = ev.currentTarget;
  const panel = $('panel');
  const from = ev.clientX;
  const start = panel.offsetWidth;
  grip.setPointerCapture(ev.pointerId);
  grip.classList.add('drag');
  const move = (e) => {
    const w = Math.max(280, Math.min(window.innerWidth - 160, start + from - e.clientX));
    panel.style.width = `${w}px`;
  };
  const up = () => {
    grip.classList.remove('drag');
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', up);
    grip.removeEventListener('pointercancel', up);
    const w = panel.offsetWidth;
    if (git.open) { git.openW = w; return; }    // dragged with a file open: that width, while files are open
    if (w === cfg.git.panelWidth) return;
    cfg.git.panelWidth = w;
    api.SaveConfig(cfg).then((b) => { boot = b; cfg = b.config; }).catch(() => {});
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', up);
  grip.addEventListener('pointercancel', up);
  ev.preventDefault();
});

// ── the diff ──

// The files in the order of the list, to go to the next and previous one.
function gitOrder() {
  const st = git.st;
  if (!st || !st.repo) return [];
  return [
    ...st.files.filter((f) => f.kind === 'conflict').map((f) => ({ f, staged: false })),
    ...st.files.filter(isStaged).map((f) => ({ f, staged: true })),
    ...st.files.filter((f) => f.kind !== 'conflict' && isChanged(f)).map((f) => ({ f, staged: false })),
  ];
}
// The Git window starts on the first change.
async function openFirstDiff() {
  if (flowStale() || !git.st) await refreshGit();
  const first = gitOrder()[0];
  if (windowed() && view === 'git' && !git.open && first) openDiff(first.f, first.staged);
}
function stepFile(delta) {
  const order = gitOrder();
  if (!order.length) return;
  const i = git.open ? order.findIndex((o) => o.f.path === git.open.file.path && o.staged === git.open.staged) : -1;
  const next = order[(i + delta + order.length) % order.length];
  openDiff(next.f, next.staged);
}
function stepChange(delta) {
  if (!git.edit || git.open.plain) return;
  (delta > 0 ? CM.goToNextChunk : CM.goToPreviousChunk)(git.edit);
}

// plain: the file as it is, not a diff (from the Files section).
async function openDiff(f, staged, plain) {
  if (git.open && git.open.file.path === f.path && git.open.staged === staged && !!git.open.plain === !!plain && git.view) {
    git.edit.focus();
    return;
  }
  if (!await saveDiff(true)) return;
  // From one file to the next the old one stays (read-only) until the new one is
  // there, so nothing flashes; "looking…" only when it takes a while.
  const switching = !!(git.open && git.view);
  const o = { file: f, staged, plain: !!plain };
  git.open = o;
  git.loading = o;
  if (switching) {
    git.edit.contentDOM.setAttribute('contenteditable', 'false');
    setTimeout(() => { if (git.loading === o) $('git-editor').replaceChildren(el('div', { class: 'git-note', text: 'looking…' })); }, 400);
  } else {
    destroyEditor();
    git.diff = null;
    $('git-editor').replaceChildren(el('div', { class: 'git-note', text: 'looking…' }));
  }
  layoutGit();
  renderDiffHead();
  renderGit();
  let d;
  try {
    d = await api.GitDiff(git.pid, gitRoot(), f, staged);
  } catch (err) {
    if (git.open && git.open.file === f) git.loading = null;
    if (git.open && git.open.file === f) $('git-editor').replaceChildren(el('div', { class: 'git-note', text: String(err.message || err) }));
    return;
  }
  if (!git.open || git.open.file !== f) return;
  git.loading = null;
  git.diff = d;
  buildEditor(true);
  renderDiffHead();
}

// The file changed on disk, or was staged: show it again, unless you are editing it.
async function reloadDiff() {
  const o = git.open;
  if (!o || git.dirty || !git.diff || git.loading) return;
  if (o.plain) {
    let d;
    try { d = await api.GitDiff(git.pid, gitRoot(), o.file, false); } catch (_) { return; }
    if (git.open !== o || git.dirty || d.modified === git.diff.modified) return;
    git.diff = d;
    buildEditor(false);
    return;
  }
  const f = git.st.files.find((x) => x.path === o.file.path && (o.staged ? isStaged(x) : (x.kind === 'conflict' || isChanged(x))));
  if (!f) { await closeDiff(true); openFirstDiff(); return; }      // nothing left to show for it here
  let d;
  try { d = await api.GitDiff(git.pid, gitRoot(), f, o.staged); } catch (_) { return; }
  if (git.open !== o || git.dirty) return;
  o.file = f;
  if (d.original === git.diff.original && d.modified === git.diff.modified && d.editable === git.diff.editable) return;
  git.diff = d;
  buildEditor(false);
}

function gotoLine() {
  const n = git.gotoLine;
  git.gotoLine = 0;
  if (!n || !git.edit) return;
  const doc = git.edit.state.doc;
  const line = doc.line(Math.max(1, Math.min(n, doc.lines)));
  git.edit.dispatch({ selection: { anchor: line.from, head: line.to }, effects: CM.EditorView.scrollIntoView(line.from, { y: 'center' }) });
  git.edit.focus();
}

function destroyEditor() {
  if (git.view) { try { git.view.destroy(); } catch (_) { /* gone already */ } }
  git.view = null;
  git.edit = null;
  git.dirty = false;
}

function scroller() {
  if (!git.view) return null;
  return git.view.b ? git.view.dom : git.view.scrollDOM;
}

// first: a file just opened, so go to its first change.
function buildEditor(first) {
  const host = $('git-editor');
  const s = scroller();
  const top = !first && s ? s.scrollTop : 0;
  destroyEditor();
  host.replaceChildren();
  const d = git.diff;
  const f = git.open.file;
  layoutGit();
  if (d.binary || d.tooBig) {
  layoutGit();
    host.append(el('div', { class: 'git-note', text: d.binary ? 'A binary file: there is no text to compare.' : 'This file is too big to show here.' }));
    return;
  }
  if (!window.CM) { host.append(el('div', { class: 'git-note', text: 'The editor did not load.' })); return; }
  const C = window.CM;
  const common = [
    C.lineNumbers(), C.highlightSpecialChars(), C.drawSelection(), C.highlightActiveLineGutter(),
    C.highlightSelectionMatches(), C.bracketMatching(), ...cmLook(), langFor(f.path),
    cfg.git.wordWrap ? C.EditorView.lineWrapping : [],
    C.keymap.of([
      { key: 'F7', run: () => { stepChange(1); return true; } },
      { key: 'Shift-F7', run: () => { stepChange(-1); return true; } },
      ...C.searchKeymap,
    ]),
  ];
  const edit = d.editable ? [
    C.history(),
    C.keymap.of([{ key: 'Mod-s', preventDefault: true, run: () => { saveDiff(); return true; } }, C.indentWithTab, ...C.defaultKeymap, ...C.historyKeymap]),
    C.EditorView.updateListener.of((u) => { if (u.docChanged) markDirty(); }),
  ] : [C.EditorState.readOnly.of(true), C.keymap.of(C.defaultKeymap)];
  const style = git.style || cfg.git.diffStyle;
  if (git.open.plain) {
    git.view = new C.EditorView({ parent: host, state: C.EditorState.create({ doc: d.modified, extensions: [...common, ...edit] }) });
    git.edit = git.view;
    git.saved = d.modified;
    git.dirty = false;
    if (first) requestAnimationFrame(() => { if (git.edit) { git.edit.focus(); gotoLine(); } });
    else requestAnimationFrame(() => { const sc = scroller(); if (sc) sc.scrollTop = top; });
    return;
  }
  const fold = (git.focus ?? cfg.git.focusChanges) ? { collapseUnchanged: { margin: 3, minSize: 4 } } : {};
  if (style === 'inline') {
    git.view = new C.EditorView({
      parent: host,
      state: C.EditorState.create({
        doc: d.modified,
        extensions: [...common, ...edit, C.unifiedMergeView({ original: d.original, mergeControls: d.editable, highlightChanges: true, gutter: true, syntaxHighlightDeletions: true, ...fold })],
      }),
    });
    git.edit = git.view;
  } else {
    git.view = new C.MergeView({
      parent: host,
      a: { doc: d.original, extensions: [...common, C.EditorState.readOnly.of(true)] },
      b: { doc: d.modified, extensions: [...common, ...edit] },
      revertControls: d.editable ? 'a-to-b' : undefined,
      highlightChanges: true,
      gutter: true,
      ...fold,
    });
    git.edit = git.view.b;
  }
  git.saved = d.modified;
  git.dirty = false;
  if (first) {
    requestAnimationFrame(() => {
      if (!git.edit) return;
      C.goToNextChunk(git.edit);
      git.edit.focus();
    });
  } else {
    requestAnimationFrame(() => { const sc = scroller(); if (sc) sc.scrollTop = top; });
  }
}

function markDirty() {
  const was = git.dirty;
  git.dirty = git.edit.state.doc.length !== git.saved.length || git.edit.state.doc.toString() !== git.saved;
  if (was !== git.dirty) renderDiffHead();
}

// Writes what you edited (true when there was nothing to write, or it worked).
async function saveDiff(quiet) {
  if (!git.edit || !git.diff || !git.diff.editable || !git.dirty) return true;
  const text = git.edit.state.doc.toString();
  const file = git.open.file.path;
  try {
    await api.GitSave(git.pid, gitRoot(), file, text, git.diff.crlf);
  } catch (err) {
    toast(err);
    return false;
  }
  git.saved = text;
  git.diff.modified = text;
  git.dirty = false;
  renderDiffHead();
  toast(quiet ? `Saved ${baseName(file)}` : 'Saved', true);
  gitSoon();
  return true;
}

async function closeDiff(nosave) {
  if (!nosave && !await saveDiff(true)) return;
  const was = git.open;
  destroyEditor();
  git.loading = null;
  git.open = null;
  git.diff = null;
  layoutGit();
  if (gitView() && git.st) renderGit();
  if (was) {     // back to its row
    const row = [...$('git-lists').querySelectorAll('[data-k]')].find((r) => r.dataset.k === (was.plain ? 'f:' : was.staged ? 's:' : 'w:') + was.file.path);
    const target = row ? row.querySelector('.main') : $('git-lists').querySelector('.row .main');
    if (target && gitView()) target.focus();
  }
}

function fitTool() {
  if (git.wide) return null;
  return gitTool(git.fit ? ICON.shrink : ICON.grow, git.fit ? 'Back to the normal width' : 'Make it wider so the lines fit', () => {
    git.fit = !git.fit;
    git.keepW = 0;
    git.openW = 0;
    layoutGit();
    renderDiffHead();
  });
}

function listTool() {
  if (git.wide) return null;
  return gitTool(ICON.list, git.noList ? 'Show the file list beside it' : 'Hide the file list', () => {
    git.noList = !git.noList;
    layoutGit();
    renderDiffHead();
  });
}

function renderDiffHead() {
  const o = git.open;
  if (!o) return;
  const f = o.file;
  const name = baseName(f.path);
  const dir = f.path.length > name.length ? f.path.slice(0, -name.length - 1) : '';
  const what = o.plain ? 'file' : o.staged ? 'staged' : f.kind === 'untracked' ? 'new file' : f.kind === 'conflict' ? 'conflict' : 'changes';
  $('git-back').hidden = git.wide || listBeside();
  $('git-diff-title').replaceChildren(...[
    el('span', { class: 'name', text: name, title: f.path }),
    git.dirty ? el('span', { class: 'dirty', title: 'Not saved', text: '●' }) : null,
    el('span', { class: 'badge', text: what }),
    dir ? el('span', { class: 'sub', text: dir }) : null].filter(Boolean));
  const style = git.style || cfg.git.diffStyle;
  const d = git.diff;
  if (o.plain) {
    const gh = ghPage('') ? ghPage(`/blob/${ghRef()}/${ghPath(f.path)}`) : '';
    $('git-diff-tools').replaceChildren(...[
      gh ? gitTool(ICON.open, 'Open on GitHub', () => api.OpenURL(gh)) : null,
      d && d.editable ? gitTool(ICON.save, `Save (${isMac ? '⌘S' : 'Ctrl+S'})`, () => saveDiff(), { disabled: !git.dirty }) : null,
      fitTool(),
      listTool(),
      gitTool(git.wide ? ICON.narrow : ICON.wide, git.wide ? 'Back to the side panel' : 'Over the terminals', () => toggleGitWide()),
      gitTool(ICON.x, 'Close (Esc)', () => (windowed() ? showView('') : closeDiff()))].filter(Boolean));
    return;
  }
  const tools = [
    gitTool(ICON.prev, 'Previous change (Shift+F7)', () => stepChange(-1)),
    gitTool(ICON.next, 'Next change (F7)', () => stepChange(1)),
    gitTool(ICON.prevFile, 'Previous file (Shift+F8)', () => stepFile(-1)),
    gitTool(ICON.nextFile, 'Next file (F8)', () => stepFile(1)),
    gitTool(style === 'inline' ? ICON.split : ICON.inline, style === 'inline' ? 'Side by side' : 'One column', () => {
      git.style = style === 'inline' ? 'split' : 'inline';
      if (git.dirty) { saveDiff(true).then(() => buildEditor(false)); } else if (git.diff) buildEditor(false);
      renderDiffHead();
    }),
    gitTool((git.focus ?? cfg.git.focusChanges) ? ICON.unfold : ICON.fold,
      (git.focus ?? cfg.git.focusChanges) ? 'Show the whole file' : 'Show only the changes', () => {
        git.focus = !(git.focus ?? cfg.git.focusChanges);
        if (git.dirty) { saveDiff(true).then(() => buildEditor(false)); } else if (git.diff) buildEditor(false);
        renderDiffHead();
      }),
  ];
  if (d && d.editable) tools.push(gitTool(ICON.save, `Save (${isMac ? '⌘S' : 'Ctrl+S'})`, () => saveDiff(), { disabled: !git.dirty }));
  if (o.staged) tools.push(gitTool(ICON.minus, 'Unstage this file', () => gitDo(() => api.GitUnstage(git.pid, gitRoot(), [f.path]))));
  else tools.push(gitTool(ICON.plus, 'Stage this file', async () => { if (await saveDiff(true)) gitDo(() => api.GitStage(git.pid, gitRoot(), [f.path])); }));
  tools.push(
    fitTool(),
    listTool(),
    gitTool(git.wide ? ICON.narrow : ICON.wide, git.wide ? 'Back to the side panel' : 'Over the terminals', () => toggleGitWide()),
    gitTool(ICON.x, 'Close (Esc)', () => (windowed() ? showView('') : closeDiff())));
  $('git-diff-tools').replaceChildren(...tools.filter(Boolean));
}

// The editor in the colours of the terminal.
function cmLook() {
  const C = window.CM;
  const t = termTheme();
  const tg = C.tags;
  const theme = C.EditorView.theme({
    '&': { height: '100%', backgroundColor: 'var(--bg)', color: t.foreground, fontSize: `${Math.max(10, fontSize - 0.5)}px` },
    '.cm-scroller': { fontFamily: cfg.fontFamily, lineHeight: '1.5' },
    '.cm-content': { caretColor: t.cursor },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: t.cursor, borderLeftWidth: '2px' },
    '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': { backgroundColor: t.selectionBackground },
    '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--faint)', border: 'none' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--fg)' },
    '.cm-panels': { backgroundColor: 'var(--surface)', color: 'var(--fg)', borderColor: 'var(--line)' },
    '.cm-panels input, .cm-panels button': { fontFamily: 'var(--ui)' },
    '.cm-searchMatch': { backgroundColor: 'rgba(230, 180, 80, .25)' },
    '.cm-selectionMatch': { backgroundColor: 'rgba(127, 127, 127, .18)' },
    '&.cm-focused': { outline: 'none' },
  }, { dark: themeName() === 'dark' });
  const hl = C.HighlightStyle.define([
    { tag: [tg.keyword, tg.modifier, tg.controlKeyword, tg.operatorKeyword, tg.definitionKeyword, tg.moduleKeyword], color: t.magenta },
    { tag: [tg.string, tg.special(tg.string), tg.regexp, tg.character], color: t.green },
    { tag: [tg.comment, tg.lineComment, tg.blockComment, tg.docComment, tg.meta], color: t.brightBlack, fontStyle: 'italic' },
    { tag: [tg.number, tg.bool, tg.null, tg.atom, tg.unit], color: t.yellow },
    { tag: [tg.function(tg.variableName), tg.function(tg.propertyName), tg.labelName, tg.macroName], color: t.blue },
    { tag: [tg.typeName, tg.className, tg.namespace, tg.standard(tg.typeName)], color: t.cyan },
    { tag: [tg.propertyName, tg.attributeName], color: t.brightBlue },
    { tag: [tg.tagName, tg.invalid], color: t.red },
    { tag: [tg.heading], color: t.blue, fontWeight: 'bold' },
    { tag: [tg.strong], fontWeight: 'bold' },
    { tag: [tg.emphasis], fontStyle: 'italic' },
    { tag: [tg.link, tg.url], color: t.cyan, textDecoration: 'underline' },
  ]);
  return [theme, C.syntaxHighlighting(hl)];
}

function langFor(file) {
  const C = window.CM;
  const name = baseName(file).toLowerCase();
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
  try {
    if (/^(js|mjs|cjs|jsx)$/.test(ext)) return C.javascript({ jsx: true });
    if (/^(ts|mts|cts)$/.test(ext)) return C.javascript({ typescript: true });
    if (ext === 'tsx') return C.javascript({ typescript: true, jsx: true });
    if (ext === 'json' || ext === 'jsonc') return C.json();
    if (/^(css|scss|less)$/.test(ext)) return C.css();
    if (/^(html|htm|vue|svelte|xml|svg)$/.test(ext)) return C.html();
    if (/^(md|markdown|mdx)$/.test(ext)) return C.markdown();
    if (ext === 'go') return C.go();
    if (ext === 'py') return C.python();
    if (ext === 'yml' || ext === 'yaml') return C.yaml();
    if (/^(sh|bash|zsh)$/.test(ext) || /^\.?(zshrc|zshenv|zprofile|bashrc|bash_profile|profile)$/.test(name)) return C.StreamLanguage.define(C.shell);
  } catch (_) { /* plain text */ }
  return [];
}

// Esc in the editor closes the diff (after its search box, when that is open).
document.addEventListener('keydown', (ev) => {
  if (!gitView() || !$('dialog').hidden || !$('settings').hidden) return;
  const inGit = $('v-git').contains(ev.target);
  if (ev.key === 'F8' && (git.open || inGit)) { ev.preventDefault(); stepFile(ev.shiftKey ? -1 : 1); return; }
  if (ev.key === 'F7' && git.open && !ev.target.closest('.cm-editor')) { ev.preventDefault(); stepChange(ev.shiftKey ? -1 : 1); }
}, true);

// ── a small dialog: a question, or a few fields ──
// fields: { key, label, type: text | textarea | check, value, placeholder, help, mono }.
// careful: Enter cancels. Resolves to the values ({} without fields), or null when cancelled.
let dialogDone = null;
function dialog(opts) {
  if (dialogDone) dialogDone(null);
  closeMenu();
  const back = document.activeElement;
  const body = $('dialog-body');
  const values = {};
  const grid = el('div', { class: 's-grid' });
  for (const f of opts.fields || []) {
    values[f.key] = f.value;
    if (f.type === 'check') {
      grid.append(el('span'), el('div', { class: 's-field' }, check(f.label, f.value, (v) => { values[f.key] = v; }),
        f.help ? el('span', { class: 'help', text: f.help }) : null));
      continue;
    }
    const control = f.type === 'textarea'
      ? el('textarea', { rows: 5, placeholder: f.placeholder || '', spellcheck: 'true', oninput: (ev) => { values[f.key] = ev.target.value; } })
      : input(f.value, (v) => { values[f.key] = v; }, { placeholder: f.placeholder || '', class: f.mono ? 'mono' : '' });
    if (f.type === 'textarea') control.value = f.value || '';
    grid.append(...field(f.label, control, f.help));
  }
  body.replaceChildren(...[
    opts.text ? el('p', { class: 's-intro' + (opts.pre ? ' pre' : ''), text: opts.text }) : null,
    (opts.fields || []).length ? grid : null].filter(Boolean));
  $('dialog-title').textContent = opts.title;
  $('dialog-ok').textContent = opts.ok || 'OK';
  $('dialog-ok').classList.toggle('danger', !!opts.danger);
  $('dialog').hidden = false;
  const first = body.querySelector('input[type="text"], textarea');
  if (first) { first.focus(); if (first.select) first.select(); } else $(opts.careful ? 'dialog-cancel' : 'dialog-ok').focus();
  return new Promise((resolve) => {
    dialogDone = (v) => {
      dialogDone = null;
      $('dialog').hidden = true;
      resolve(v);
      if (back && back.isConnected && back !== document.body) back.focus();
      else if (cur()) cur().term.focus();
    };
    $('dialog').onsubmit = (ev) => { ev.preventDefault(); if (dialogDone) dialogDone(values); };
  });
}
$('dialog').addEventListener('submit', (ev) => ev.preventDefault());
$('dialog-cancel').addEventListener('click', () => { if (dialogDone) dialogDone(null); });
$('dialog').addEventListener('mousedown', (ev) => { if (ev.target === $('dialog') && dialogDone) dialogDone(null); });
$('dialog').addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); if (dialogDone) dialogDone(null); }
  if (ev.key === 'Enter' && ev.target.tagName === 'TEXTAREA' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); if (dialogDone) $('dialog').requestSubmit(); }
});

// ───────────────────────── keyboard shortcuts window ─────────────────────────
// Built from SHORTCUTS (reflecting any user overrides) plus contextual keys.

const EXTRA_KEYS = {
  Tabs: [['Go to tab 1 to 9', ['Alt+1…9'], ['⌘1…9']]],
  'Side panels': [
    ['Go into the open panel', ['Ctrl+Alt+→'], ['⌘⌥→']],
    ['Move in the panel', ['↑ ↓', '← →'], ['↑ ↓', '← →']],
    ['Back to the terminal', ['Esc', 'Ctrl+Alt+←'], ['Esc', '⌘⌥←']],
  ],
  'Git panel': [
    ['Commit (in the message box)', ['Ctrl+Enter'], ['⌘Enter']],
    ['Save the file you edited', ['Ctrl+S'], ['⌘S']],
    ['Next / previous change', ['F7', 'Shift+F7'], ['F7', '⇧F7']],
    ['Next / previous file', ['F8', 'Shift+F8'], ['F8', '⇧F8']],
    ['Find in the file', ['Ctrl+F'], ['⌘F']],
    ['Close the diff', ['Esc'], ['Esc']],
  ],
  App: [['Save the settings', ['Ctrl+S'], ['⌘S']]],
};

const KEY_GROUPS = ['Tools', 'Tabs', 'Panes', 'Side panels', 'Files', 'Git panel', 'Run', 'Terminal', 'App'];

function displayCombos(action) {
  const ks = effectiveCombos(action).map(formatCombo);
  if (!isMac && action === 'copy') ks.push('Ctrl+C on a selection');
  if (!isMac && action === 'paste' && boot && boot.platform === 'windows') ks.push('Ctrl+V');
  return ks;
}

// The first key of an action, for the palette and tooltips.
function keyText(action) {
  const cs = effectiveCombos(action);
  return cs.length ? formatCombo(cs[0]) : '';
}

function renderKeys() {
  const sections = [];
  for (const group of KEY_GROUPS) {
    const rows = [];
    for (const item of SHORTCUTS) {
      if (item.group !== group) continue;
      const ks = displayCombos(item.action);
      if (!ks.length && !isShortcutCustom(item.action)) continue;
      rows.push(el('div', { class: 'keys-row' },
        el('span', { class: 'what', text: item.label }),
        el('span', { class: 'combos' }, ...(ks.length ? ks.map((k) => el('kbd', { text: k })) : [el('span', { class: 's-key-none', text: 'Not set' })]))));
    }
    for (const [label, win, mac] of EXTRA_KEYS[group] || []) {
      const ks = isMac ? mac : win;
      if (!ks.length) continue;
      rows.push(el('div', { class: 'keys-row' },
        el('span', { class: 'what', text: label }),
        el('span', { class: 'combos' }, ...ks.map((k) => el('kbd', { text: k })))));
    }
    if (rows.length) sections.push(el('section', { class: 'keys-group' }, el('h2', { text: group }), ...rows));
  }
  $('keys-body').replaceChildren(...sections);
}
function toggleKeys() { if ($('keys').hidden) openKeys(); else closeKeys(); }
function openKeys() {
  if (!$('palette').hidden) closePalette();
  closeMenu();
  renderKeys();
  $('keys').hidden = false;
  $('keys-body').scrollTop = 0;
  $('keys-body').focus();              // so ↑ ↓ and Page Up / Down scroll it
}
function closeKeys() {
  if ($('keys').hidden) return;
  $('keys').hidden = true;
  if (cur()) cur().term.focus();
}
$('keys-btn').addEventListener('click', () => toggleKeys());
$('keys-edit').addEventListener('click', () => { closeKeys(); openSettings('shortcuts'); });
$('keys-close').addEventListener('click', closeKeys);
$('keys').addEventListener('mousedown', (ev) => { if (ev.target === $('keys')) closeKeys(); });

// ───────────────────────── command palette ─────────────────────────

let paletteItems = [];
let paletteSel = 0;

function paletteSource() {
  const pid = panelProfile();
  const k = known(pid);
  const p0 = cur();
  const here = p0 && p0.cwd ? shortPath(p0.cwd) : '';
  const items = [];
  for (const t of tabs) {
    for (const p of t.panes) {
      if (p === p0) continue;
      const i = paneInfo(p);
      items.push({
        kind: 'open', label: t.panes.length > 1 ? i.name : t.name || i.name, hint: [i.where, sayState(i)].filter(Boolean).join(' · '),
        search: `${t.name || ''} ${i.auto} go to tab switch`, run: () => { activate(t); focusPane(p); },
      });
    }
  }
  for (const l of aiTools()) {
    const prog = progName(l.command || '');
    const keys = prog === 'claude' ? keyText('openClaude') : prog === 'opencode' ? keyText('openOpencode') : '';
    items.push({ kind: 'ai', label: l.name, hint: here ? `in ${here}` : l.command, search: l.command, keys, run: () => launch(l) });
  }
  items.push({ kind: 'run', label: 'Open Visual Studio Code', hint: here ? `in ${here}` : 'code .', search: 'vscode code editor', keys: keyText('openVSCode'), run: () => run('openVSCode') });
  for (const l of cfg.launchers || []) {
    items.push({ kind: 'run', label: l.name, hint: here ? `in ${here}` : l.command, search: l.command, run: () => launch(l) });
  }
  items.push(...runPalette());
  for (const h of k.ssh || []) {
    items.push({ kind: 'ssh', label: h.name, hint: [h.user, h.hostName].filter(Boolean).join('@'), run: () => ssh(pid, h) });
  }
  items.push(
    { kind: 'pane', label: 'Split right', hint: 'a pane beside this one', keys: keyText('splitRight'), run: () => run('splitRight') },
    { kind: 'pane', label: 'Split down', hint: 'a pane below this one', keys: keyText('splitDown'), run: () => run('splitDown') },
    { kind: 'pane', label: 'Maximise pane', hint: 'and back', keys: keyText('zoom'), run: () => run('zoom') },
    { kind: 'pane', label: 'Close pane', keys: keyText('close'), run: () => run('close') },
  );
  for (const p of boot.profiles) {
    items.push({ kind: 'tab', label: `New tab: ${p.name}`, keys: p.id === pid ? keyText('new') : '', run: () => openTab({ profileId: p.id, cwd: p.id === pid && p0 ? p0.cwd : '' }) });
  }
  items.push(
    { kind: 'tab', label: 'Next tab', keys: keyText('next'), run: () => run('next') },
    { kind: 'tab', label: 'Previous tab', keys: keyText('prev'), run: () => run('prev') },
    { kind: 'tab', label: 'Rename tab', hint: 'empty: the automatic name', keys: keyText('renameTab'), run: () => run('renameTab') },
    { kind: 'tab', label: 'Close tab', hint: 'with all its panes', run: () => run('closeTab') },
    { kind: 'panel', label: 'Ports', hint: 'what is listening', keys: keyText('ports'), run: () => showView('ports') },
    { kind: 'panel', label: 'SSH', hint: 'your servers and ~/.ssh/config', keys: keyText('ssh'), run: () => showView('ssh') },
    { kind: 'panel', label: 'Projects', hint: 'your project folders', keys: keyText('projects'), run: () => showView('projects') },
    { kind: 'panel', label: 'Git', hint: 'changes, commit, push, tags, Actions', search: 'source control diff', keys: keyText('git'), run: () => showView('git') },
    { kind: 'panel', label: 'Files', hint: 'the files of this repo', search: 'explorer tree browse', keys: keyText('files'), run: () => showView('files') },
    { kind: 'file', label: 'Open a file', hint: 'by name, in this repo', search: 'go to file quick open', keys: keyText('openFile'), run: () => openPicker('files') },
    { kind: 'file', label: 'Search in files', hint: 'text inside the files of this repo', search: 'grep find', keys: keyText('searchFiles'), run: () => openPicker('grep') },
    ...(aiOn() ? [
      { kind: 'git', label: 'Commit with Claude', hint: 'it writes the message', keys: keyText('claudeCommit'), run: () => claudeCommit() },
      { kind: 'git', label: 'Commit with Claude and push', run: () => claudeCommit({ push: true }) },
    ] : []),
    { kind: 'git', label: 'GitHub Actions', hint: 'the jobs, live', search: 'ci workflow build runs', keys: keyText('actions'), run: () => openCI() },
    ...dockPalette(),
    ...deployPalette(),
    { kind: 'git', label: 'Commit', hint: 'with the message of the Git panel', run: () => { showView('git'); setTimeout(() => $('git-msg').focus(), 50); } },
    { kind: 'git', label: 'Push', run: () => gitFromPalette(() => gitSync('push')) },
    { kind: 'git', label: 'Pull', run: () => gitFromPalette(() => gitSync('pull')) },
    { kind: 'git', label: 'Fetch', run: () => gitFromPalette(() => gitSync('fetch')) },
    { kind: 'git', label: 'New tag', run: () => gitFromPalette(() => tagDialog(null)) },
    { kind: 'git', label: 'New release', hint: 'on GitHub', run: () => gitFromPalette(async () => { const i = await ghInfo(git.pid, gitRoot()); if (i.ready) releaseDialog(i); else toast(i.error || 'gh is not ready'); }) },
    { kind: 'git', label: 'Switch branch', run: () => gitFromPalette(() => branchMenu($('git-branch'))) },
    { kind: 'view', label: 'Find in the terminal', keys: keyText('find'), run: () => openFind() },
    { kind: 'view', label: 'Bigger text', keys: keyText('zoomIn'), run: () => zoomText(1) },
    { kind: 'view', label: 'Smaller text', keys: keyText('zoomOut'), run: () => zoomText(-1) },
    { kind: 'app', label: 'Keyboard shortcuts', hint: 'every key of the app', search: 'keys keybindings help hotkeys', keys: keyText('keys'), run: () => openKeys() },
    { kind: 'app', label: 'Welcome guide', hint: 'the first steps, again', search: 'setup tour help onboarding tutorial start', run: () => openSetup(false) },
    { kind: 'app', label: 'Settings', hint: 'project folders, servers, launchers, look', keys: keyText('config'), run: () => openSettings() },
    { kind: 'app', label: 'AI settings', hint: aiOn() ? 'your AI tools' : 'AI is off', search: 'claude opencode gemini codex cli', run: () => openSettings('ai') },
    { kind: 'app', label: 'Add a server', hint: 'Settings · Servers', search: 'vps ssh host', run: () => openSettings('servers', true) },
    { kind: 'app', label: 'Add a project folder', hint: 'Settings · Projects', search: 'root', run: () => openSettings('projects') },
    { kind: 'app', label: 'Open the config file', hint: boot.configPath, run: () => run('configFile') },
    { kind: 'app', label: 'Reload the config', run: () => reloadConfig() },
    { kind: 'app', label: 'Check for updates', hint: 'you have ' + boot.version, search: 'version upgrade release', run: () => checkUpdate(true) },
  );
  if (aiOn()) items.push(
    { kind: 'app', label: 'Copilot usage', hint: copilot && !copilot.unlimited ? `${Math.round(copilotUsed(copilot))}% used` : 'premium requests used', search: 'github billing quota premium requests', run: () => { if (!copilotOn()) openSettings('ai'); else refreshCopilot(true).then(() => { if (copilot) openCopilotCard(); }); } },
    { kind: 'app', label: 'Claude usage', hint: claude ? `${Math.round(claudeUsed(claude))}% used` : '5-hour and weekly limits', search: 'anthropic quota limits subscription', run: () => { if (!claudeOn()) openSettings('ai'); else refreshClaude('asked').then(() => { if (claude) openClaudeCard(); }); } },
    { kind: 'app', label: 'Open Copilot settings on GitHub', search: 'github billing usage', run: () => api.OpenURL(COPILOT_PAGE).catch(toast) },
  );
  const tools = aiTools();
  for (const p of k.projects || []) {
    const where = { profileId: pid, cwd: p.path };
    items.push({
      kind: 'project', label: p.name, hint: shortPath(p.path), search: p.root,
      run: (alt) => (alt && tools[0] ? launch(tools[0], where) : openProject(where)),
      alt: tools[0] ? tools[0].name : '',
      tools: tools.map((l) => ({ name: l.name, title: `${l.command} in ${p.name}`, run: () => launch(l, where) })),
    });
  }
  for (const p of visiblePorts(k.ports) || []) {
    items.push({
      kind: 'port', label: `localhost:${p.port}`, hint: [p.docker || p.process, p.docker ? 'docker' : p.project].filter(Boolean).join(' · '),
      run: () => api.OpenURL(`http://localhost:${p.port}`).catch(toast),
    });
  }
  return items;
}

// A git command from the palette: opens the panel and waits for the repo first.
async function gitFromPalette(go) {
  if (view !== 'git') showView('git');
  if (!gitRoot() || git.pid !== panelProfile()) await refreshGit();
  if (!gitRoot()) { toast('This folder is not in a git repo.'); return; }
  go();
}

// ───────────────────────── open a file, search in the files ─────────────────────────
// The palette in another mode: the files of the pane's repo by name ("files"), or the
// lines that have some text ("grep"). A pick opens it in the Files panel.
let picker = null;
let grepTimer = 0;
async function openPicker(mode) {
  if (picker && picker.mode === mode && !$('palette').hidden) { closePalette(); return; }
  const p = cur();
  if (!p || !p.cwd) { toast('This pane does not say which folder it is in.'); return; }
  const pid = panelProfile();
  let st;
  try { st = await api.GitStatus(pid, p.cwd); } catch (err) { toast(err); return; }
  if (!st.repo) { toast(`${shortPath(p.cwd)} is not in a git repo.`); return; }
  if (!$('palette').hidden) closePalette();
  picker = { mode, pid, root: st.root, files: null, matches: null, q: '' };
  $('palette').hidden = false;
  $('palette-input').value = '';
  $('palette-input').placeholder = mode === 'files' ? `Open a file in ${baseName(st.root)}…` : `Search in the files of ${baseName(st.root)}…`;
  paletteSel = 0;
  renderPalette();
  $('palette-input').focus();
  if (mode === 'files') {
    const was = picker;
    api.GitFiles(pid, st.root).then((f) => { if (picker === was) { was.files = f; renderPalette(); } }).catch((err) => { if (picker === was) { was.files = []; toast(err); } });
  }
}
function grepSoon() {
  clearTimeout(grepTimer);
  const pk = picker;
  const q = $('palette-input').value;
  if (!q.trim()) { pk.matches = null; renderPalette(); return; }
  grepTimer = setTimeout(async () => {
    let ms;
    try { ms = await api.GitGrep(pk.pid, pk.root, q); } catch (err) { ms = []; toast(err); }
    if (picker !== pk || $('palette-input').value !== q) return;
    pk.matches = ms;
    pk.q = q;
    paletteSel = 0;
    renderPalette();
  }, 250);
}
function pickerSource() {
  const pk = picker;
  const go = (path, line) => () => openInFiles(pk.root, path, line);
  if (pk.mode === 'files') {
    return (pk.files || []).map((path) => {
      const name = baseName(path);
      return { kind: 'file', label: name, hint: path.length > name.length ? path.slice(0, -name.length - 1) : '', search: path, run: go(path) };
    });
  }
  return (pk.matches || []).map((m) => ({ kind: `${baseName(m.path)}:${m.line}`, label: m.text, hint: m.path, run: go(m.path, m.line) }));
}
async function openInFiles(root, path, line) {
  if (!gitView()) showView('files');
  for (let i = 0; i < 40 && !(gitRoot() === root && !git.busy); i++) {
    if (git.busy) await new Promise((res) => setTimeout(res, 50)); else await refreshGit(true);
  }
  if (gitRoot() !== root) { toast('Could not open the repo.'); return; }
  openRepoFile(path, line);
}

function renderPalette() {
  if ($('palette').hidden) return;
  const words = $('palette-input').value.toLowerCase().split(/\s+/).filter(Boolean);
  const all = picker ? pickerSource() : paletteSource();
  paletteItems = !words.length || (picker && picker.mode === 'grep') ? all : all
    .map((it) => {
      const label = it.label.toLowerCase();
      const hay = `${it.kind} ${label} ${(it.hint || '').toLowerCase()} ${(it.search || '').toLowerCase()}`;
      let score = 0;
      for (const w of words) {
        if (!hay.includes(w)) return null;
        score += label.startsWith(w) ? 0 : label.includes(w) ? 10 : 30;
      }
      return { it, score };
    })
    .filter(Boolean)
    .sort((a, b) => a.score - b.score)
    .map((x) => x.it);
  if (picker) paletteItems = paletteItems.slice(0, 200);
  paletteSel = Math.min(paletteSel, Math.max(0, paletteItems.length - 1));
  const list = $('palette-list');
  $('palette').classList.toggle('picker', !!picker);
  if (!paletteItems.length) {
    const none = !picker ? 'nothing matches' : picker.mode === 'files' ? (picker.files ? 'no file matches' : 'looking…')
      : !$('palette-input').value.trim() ? 'type to search inside the files' : picker.matches && picker.q === $('palette-input').value ? 'nothing found' : 'looking…';
    list.replaceChildren(el('li', { class: 'none', text: none }));
  } else {
    list.replaceChildren(...paletteItems.map((it, i) => el('li', {
      class: i === paletteSel ? 'sel' : '', role: 'option', 'aria-selected': String(i === paletteSel),
      onmousemove: () => { if (paletteSel !== i) { paletteSel = i; markPalette(); } },
      onclick: (ev) => pick(i, ev.shiftKey),
    },
    el('span', { class: 'kind', text: it.kind }),
    el('span', { class: 'label', text: it.label }),
    el('span', { class: 'hint', text: it.hint || '' }),
    it.tools && it.tools.length ? el('span', { class: 'tools' }, ...it.tools.slice(0, 9).map((t, n) => el('button', {
      type: 'button', class: 'act', text: t.name, title: `${t.title} · ${isMac ? '⌥' : 'Alt+'}${n + 1}`, tabindex: '-1',
      onclick: (ev) => { ev.stopPropagation(); closePalette(); t.run(); },
    }))) : null,
    el('span', { class: 'keys', text: it.keys || '' }))));
  }
  markPalette();
}
function markPalette() {
  const rows = $('palette-list').children;
  for (let i = 0; i < rows.length; i++) {
    const on = i === paletteSel && paletteItems.length > 0;
    rows[i].classList.toggle('sel', on);
    rows[i].setAttribute('aria-selected', String(on));
    if (on) rows[i].scrollIntoView({ block: 'nearest' });
  }
  const it = paletteItems[paletteSel];
  $('palette-foot').textContent = picker ? (picker.mode === 'grep' && picker.matches && picker.matches.length >= 300 ? 'Showing the first 300 lines · ' : '') + 'Enter: open · Esc: close'
    : it && it.kind === 'project'
    ? 'Enter: open in this pane' + (it.alt ? ` · Shift+Enter: open with ${it.alt}` : ' · Esc: close') + (it.tools && it.tools.length > 1 ? ` · ${isMac ? '⌥' : 'Alt+'}1–${Math.min(9, it.tools.length)}: open with that AI tool` : '')
    : 'Enter: run · Esc: close';
}
function pick(i, alt) {
  const it = paletteItems[i];
  if (!it) return;
  closePalette();
  it.run(alt);
}
function togglePalette() {
  if (!$('palette').hidden) { const was = picker; closePalette(); if (!was) return; }
  $('palette').hidden = false;
  $('palette-input').value = '';
  paletteSel = 0;
  renderPalette();
  $('palette-input').focus();
  const pid = panelProfile();           // fill in what is not known yet
  if (!known(pid).ssh) loadSSH(pid);
  if (!known(pid).projects) loadProjects(pid);
  if (cfg.docker && !dockOf(pid).list) loadDock(pid).then(() => renderPalette());
  api.Ports(pid).then((ports) => { known(pid).ports = ports; renderPalette(); }).catch(() => {});
}
function closePalette() {
  $('palette').hidden = true;
  picker = null;
  clearTimeout(grepTimer);
  $('palette-input').placeholder = 'Run, open, connect…';
  if (cur()) cur().term.focus();
}
$('palette-input').addEventListener('input', () => { paletteSel = 0; if (picker && picker.mode === 'grep') grepSoon(); renderPalette(); });
$('palette-input').addEventListener('keydown', (ev) => {
  const n = paletteItems.length;
  if (ev.key === 'ArrowDown' || (ev.ctrlKey && ev.key === 'n')) { ev.preventDefault(); if (n) { paletteSel = (paletteSel + 1) % n; markPalette(); } }
  else if (ev.key === 'ArrowUp' || (ev.ctrlKey && ev.key === 'p' && !ev.shiftKey)) { ev.preventDefault(); if (n) { paletteSel = (paletteSel - 1 + n) % n; markPalette(); } }
  else if (ev.key === 'Enter') { ev.preventDefault(); pick(paletteSel, ev.shiftKey); }
  else if (ev.altKey && /^Digit[1-9]$/.test(ev.code)) {       // Alt+n: open the project with AI tool n
    const it = paletteItems[paletteSel];
    const t = it && it.tools && it.tools[Number(ev.code.slice(5)) - 1];
    if (t) { ev.preventDefault(); closePalette(); t.run(); }
  }
});
$('palette').addEventListener('mousedown', (ev) => { if (ev.target === $('palette')) closePalette(); });

// ───────────────────────── config ─────────────────────────

// Uses a new Boot (after a reload or a save): the bar, the look, the panels.
function useBoot(b) {
  boot = b;
  cfg = boot.config;
  fontSize = cfg.fontSize;
  cache.clear();
  rebuildShortcuts();
  renderBar();
  applyLook();
  restartGitTimer();
  restartCopilotTimer();
  restartClaudeTimer();
  layoutGit();
  refreshPanel();
  resetDock();
  resetDeploys();
}
async function reloadConfig() {
  useBoot(await api.ReloadConfig());
  if (boot.configError) toast(`config.json: ${boot.configError}\nUsing the defaults.`);
  else toast('Config reloaded', true);
}

// ───────────────────────── settings ─────────────────────────
// A form over config.json: what you change is a draft until Save. Paths are as the
// shell of the pane you are in sees them (a WSL tab: /home/…, ~ for home).

const SECTIONS = [
  ['general', 'General'], ['shortcuts', 'Shortcuts'], ['projects', 'Projects'], ['servers', 'Servers'], ['launchers', 'Launchers'], ['ai', 'AI'], ['ports', 'Ports'], ['git', 'Git'],
];
let draft = null;
let section = 'general';
let recordingAction = null;
let shortcutFilter = '';

const clone = (o) => JSON.parse(JSON.stringify(o));
function field(label, control, help) {
  const id = 's-' + (++seq);
  control.id = control.id || id;
  return [el('label', { for: control.id, text: label }),
    el('div', { class: 's-field' }, control, help ? el('span', { class: 'help', text: help }) : null)];
}
function input(value, oninput, props) {
  return el('input', Object.assign({ type: 'text', value: value ?? '', spellcheck: 'false', autocomplete: 'off',
    oninput: (ev) => oninput(ev.target.value) }, props || {}));
}
function check(label, value, onchange) {
  return el('label', { class: 's-check' },
    el('input', { type: 'checkbox', checked: !!value, onchange: (ev) => onchange(ev.target.checked) }), label);
}
function select(value, options, onchange) {
  const s = el('select', { onchange: (ev) => onchange(ev.target.value) },
    ...options.map(([v, t]) => el('option', { value: v, text: t })));
  s.value = value;
  return s;
}
const xIcon = () => icon('M4 4l8 8M12 4l-8 8');
function removeBtn(label, onclick) {
  return el('button', { type: 'button', class: 'btn icon', title: label, 'aria-label': label, onclick }, xIcon());
}
function moveBtn(up, disabled, onclick) {
  return el('button', { type: 'button', class: 'btn icon move', title: up ? 'Move up' : 'Move down', 'aria-label': up ? 'Move up' : 'Move down', disabled, onclick },
    icon(up ? 'M4 9.5l4-4 4 4' : 'M4 6.5l4 4 4-4'));
}
const pickerProfile = () => profile(setup ? setupProfile() : panelProfile()) || boot.profiles[0];

function renderSettings(focusLast) {
  if (setup) { renderSetup(focusLast); return; }          // its steps use parts of Settings
  recordingAction = null;
  $('settings-nav').replaceChildren(...SECTIONS.map(([id, name]) => el('button', {
    type: 'button', role: 'tab', text: name, 'aria-selected': String(id === section),
    onclick: () => { section = id; renderSettings(); },
  })));
  const body = $('settings-body');
  body.replaceChildren(...{ general: sGeneral, shortcuts: sShortcuts, projects: sProjects, servers: sServers, launchers: sLaunchers, ai: sAI, ports: sPorts, git: sGit }[section]());
  if (focusLast) {
    const inputs = body.querySelectorAll('.s-list input[type="text"]');
    const target = section === 'servers' ? body.querySelector('.s-list .s-card:last-child input') : inputs[inputs.length - 1];
    if (target) target.focus();
  }
}

function setDraftShortcut(action, combo) {
  if (!draft) return;
  const item = SHORTCUT_BY_ACTION.get(action);
  const norm = normalizeCombo(combo);
  const def = item ? (defaultCombos(item)[0] || '') : '';
  if (norm && norm === def) delete draft.shortcuts[action];
  else if (!norm && !def) delete draft.shortcuts[action];
  else draft.shortcuts[action] = norm;
}

function sShortcuts() {
  const filterInput = input(shortcutFilter, (v) => { shortcutFilter = v; renderShortcutsList(); }, {
    placeholder: 'Filter shortcuts by name or key…',
    'aria-label': 'Filter shortcuts',
  });
  const countBadge = el('span', { id: 's-keys-conflicts', class: 's-keys-conflicts', hidden: true });
  const resetAll = el('button', {
    type: 'button', id: 's-keys-reset-all', class: 'btn small', text: 'Reset all',
    onclick: () => { draft.shortcuts = {}; recordingAction = null; renderShortcutsList(); },
  });
  const list = el('div', { id: 's-keys-list', class: 's-keys-list' });
  setTimeout(renderShortcutsList);
  return [
    el('p', { class: 's-intro', text: 'Click any shortcut and press the keys you want. Press Esc to cancel, or Backspace to clear it.' }),
    el('div', { class: 's-keys-bar' }, filterInput, countBadge, resetAll),
    list,
  ];
}

function renderShortcutsList() {
  const box = document.getElementById('s-keys-list');
  if (!box || !draft) return;
  const map = draft.shortcuts || {};
  const warns = shortcutWarnings(map);
  const q = shortcutFilter.trim().toLowerCase();

  let conflictActions = 0;
  for (const ws of warns.values()) if (ws.some((w) => w.kind === 'conflict')) conflictActions++;
  const badge = document.getElementById('s-keys-conflicts');
  if (badge) {
    badge.hidden = conflictActions === 0;
    badge.textContent = conflictActions === 1 ? '1 conflict' : `${conflictActions} conflicts`;
  }
  const resetAll = document.getElementById('s-keys-reset-all');
  if (resetAll) resetAll.disabled = !SHORTCUTS.some((s) => isShortcutCustom(s.action, map));

  const groups = [];
  for (const group of KEY_GROUPS) {
    const items = SHORTCUTS.filter((s) => s.group === group);
    if (!items.length) continue;
    const rows = [];
    for (const item of items) {
      const combos = effectiveCombos(item.action, map);
      const formatted = combos.map(formatCombo);
      if (q) {
        const hay = `${item.label} ${item.group} ${formatted.join(' ')} ${combos.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      const ws = warns.get(item.action) || [];
      const hasConflict = ws.some((w) => w.kind === 'conflict');
      const custom = isShortcutCustom(item.action, map);
      const rec = recordingAction === item.action;

      const keyBtn = el('button', {
        type: 'button',
        class: 's-key-btn' + (rec ? ' recording' : '') + (hasConflict ? ' conflict' : ''),
        title: rec ? 'Press keys… (Esc to cancel, Backspace to clear)' : 'Click to change shortcut',
        onclick: () => {
          recordingAction = rec ? null : item.action;
          renderShortcutsList();
        },
      }, ...(rec
        ? [el('span', { class: 's-key-rec', text: 'Press keys…' })]
        : formatted.length
          ? formatted.map((k) => el('kbd', { text: k }))
          : [el('span', { class: 's-key-none', text: 'Not set' })]));

      const clearBtn = combos.length ? el('button', {
        type: 'button', class: 'btn icon', title: 'Clear shortcut', 'aria-label': `Clear ${item.label}`,
        onclick: () => { setDraftShortcut(item.action, ''); recordingAction = null; renderShortcutsList(); },
      }, xIcon()) : null;

      const resetBtn = custom ? el('button', {
        type: 'button', class: 'btn icon move', title: 'Reset to default', 'aria-label': `Reset ${item.label}`,
        onclick: () => { delete draft.shortcuts[item.action]; recordingAction = null; renderShortcutsList(); },
      }, icon('M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.6h-2.6')) : null;

      const msgs = ws.map((w) => el('div', { class: `s-key-msg ${w.kind}` },
        el('span', { text: w.text }),
        w.kind === 'conflict' ? el('button', {
          type: 'button', class: 'link', text: 'Use here',
          title: 'Clear the other action so only this one uses the shortcut',
          onclick: () => {
            for (const other of w.others) setDraftShortcut(other.action, '');
            recordingAction = null;
            renderShortcutsList();
          },
        }) : null));

      rows.push(el('div', { class: 's-key-row' + (hasConflict ? ' conflict' : '') },
        el('div', { class: 's-key-main' },
          el('span', { class: 's-key-label' }, item.label, custom ? el('span', { class: 's-key-tag', text: 'edited' }) : null),
          el('div', { class: 's-key-controls' }, keyBtn, clearBtn, resetBtn)),
        ...msgs));
    }
    if (rows.length) groups.push(el('section', { class: 's-keys-group' }, el('h3', { text: group }), ...rows));
  }
  box.replaceChildren(...(groups.length ? groups : [el('div', { class: 's-empty', text: 'No matching shortcuts.' })]));
}

function sGeneral() {
  const d = draft;
  return [el('div', { class: 's-grid' },
    ...field('Theme', select(d.theme, [['dark', 'Dark'], ['light', 'Light'], ['system', 'Same as the system']], (v) => { d.theme = v; })),
    ...fontField(d),
    ...field('Font size', el('input', { type: 'number', min: 6, max: 40, value: d.fontSize, oninput: (ev) => { d.fontSize = Number(ev.target.value) || 13; fontPreview(); } })),
    ...field('Line height', el('input', { type: 'number', min: 1, max: 2, step: 0.05, value: d.lineHeight, oninput: (ev) => { d.lineHeight = Number(ev.target.value) || 1.2; fontPreview(); } })),
    ...field('Default shell', select(d.defaultProfile && boot.profiles.some((p) => p.id === d.defaultProfile || p.name === d.defaultProfile) ? (boot.profiles.find((p) => p.id === d.defaultProfile || p.name === d.defaultProfile).id) : '',
      [['', `The first one (${boot.profiles[0] ? boot.profiles[0].name : 'none'})`], ...boot.profiles.map((p) => [p.id, p.name])], (v) => { d.defaultProfile = v; })),
    ...field('Panel at start', select(d.panel || '', [['', 'None'], ['ports', 'Ports'], ['ssh', 'SSH'], ['projects', 'Projects'], ['git', 'Git']], (v) => { d.panel = v; })),
    ...field('Scrollback', el('input', { type: 'number', min: 0, step: 1000, value: d.scrollback, oninput: (ev) => { d.scrollback = Math.max(0, Number(ev.target.value) || 0); } }), 'Lines kept above the screen.'),
    el('span'), el('div', { class: 's-field' }, check('Load my ~/.zshrc', d.loadUserRc, (v) => { d.loadUserRc = v; }),
      el('span', { class: 'help', text: 'Your own lines (PATH, aliases); new tabs only.' })),
    el('span'), el('div', { class: 's-field' }, check('Reopen the tabs of the last time', d.restoreTabs, (v) => { d.restoreTabs = v; }),
      el('span', { class: 'help', text: 'Each tab with its panes, in the same folders, showing what they showed. Launcher programs and ssh start again; other commands wait at the prompt for Enter.' })),
    el('span'), check('Copy on select', d.copyOnSelect, (v) => { d.copyOnSelect = v; }),
    el('span'), check('Blinking cursor', d.cursorBlink, (v) => { d.cursorBlink = v; }),
  )];
}

// Font: the fonts of this computer, monospaced ones first. Picking one writes
// "<font>", then fallbacks that have the Nerd Font icons, then monospace.
let fontList = null;                 // installed families, null until asked
const FONT_FALLBACK = ['JetBrainsMono Nerd Font', 'JetBrainsMono NF', 'Symbols Nerd Font Mono'];
const cssFamilies = (list) => list.split(',').map((f) => f.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
const fontCss = (name) => [name, ...FONT_FALLBACK.filter((f) => f !== name)].map((f) => `"${f.replace(/"/g, '')}"`).join(', ') + ', monospace';

function isMono(name) {
  const c = isMono.ctx || (isMono.ctx = document.createElement('canvas').getContext('2d'));
  c.font = `20px "${name.replace(/"/g, '')}"`;
  return Math.abs(c.measureText('iiiiiiiiii').width - c.measureText('WWWWWWWWWW').width) < 1;
}
// The font the terminal really uses: the first of the list that is installed.
function currentFont(list) {
  const fams = cssFamilies(list);
  if (!fontList) return fams[0] || '';
  const lower = new Map(fontList.map((f) => [f.toLowerCase(), f]));
  for (const f of fams) if (lower.has(f.toLowerCase())) return lower.get(f.toLowerCase());
  return '';
}

function fontPreview() {
  const box = document.getElementById('font-preview');
  if (!box || !draft) return;
  box.style.fontFamily = draft.fontFamily;
  box.style.fontSize = `${draft.fontSize}px`;
  box.style.lineHeight = String(draft.lineHeight);
}

function fontField(d) {
  const custom = input(d.fontFamily, (v) => { d.fontFamily = v; fontPreview(); }, { class: 'mono', 'aria-label': 'Font list (CSS)' });
  const sel = el('select', { 'aria-label': 'Font' });
  const help = el('span', { class: 'help' });
  const preview = el('div', { id: 'font-preview', class: 'font-preview' },
    el('span', { style: 'color: var(--accent)', text: '~/dev/projects' }), ' on ', el('span', { style: 'color: #c792ea', text: 'main' }), '\n',
    el('span', { style: 'color: var(--ok)', text: '❯' }), ' ls -la {}[] => != 0O 1lI |');
  const fill = () => {
    const now = currentFont(d.fontFamily);
    const opts = [];
    if (!fontList) {
      opts.push(el('option', { value: '', text: now ? `${now} (looking for fonts…)` : 'Looking for fonts…' }));
    } else {
      const mono = fontList.filter(isMono);
      const other = fontList.filter((f) => !mono.includes(f));
      if (!now) opts.push(el('option', { value: '', text: 'Not installed: ' + (cssFamilies(d.fontFamily)[0] || '?') }));
      opts.push(el('optgroup', { label: 'Monospaced' }, ...mono.map((f) => el('option', { value: f, text: f }))));
      if (other.length) opts.push(el('optgroup', { label: 'Other fonts' }, ...other.map((f) => el('option', { value: f, text: f }))));
    }
    opts.push(el('option', { value: '\u0000custom', text: 'Custom CSS list…' }));
    sel.replaceChildren(...opts);
    sel.value = fontField.custom ? '\u0000custom' : (fontList ? now : '');
    custom.hidden = !fontField.custom;
    help.textContent = fontField.custom
      ? 'Font names separated by commas: the first one installed is used.'
      : fontList ? `${fontList.filter(isMono).length} monospaced fonts on this computer.` : '';
  };
  sel.addEventListener('change', () => {
    fontField.custom = sel.value === '\u0000custom';
    if (!fontField.custom && sel.value) { d.fontFamily = fontCss(sel.value); custom.value = d.fontFamily; }
    fill();
    fontPreview();
    if (fontField.custom) custom.focus();
  });
  fontField.custom = false;
  fill();
  if (!fontList) {
    api.Fonts().then((list) => { fontList = list && list.length ? list : null; if (!fontList) fontField.custom = true; })
      .catch(() => { fontField.custom = true; })
      .finally(() => { if (sel.isConnected) fill(); });
  }
  setTimeout(fontPreview);
  return field('Font', sel, null).concat([el('span'), el('div', { class: 's-field' }, custom, help, preview)]);
}

function sProjects() {
  const d = draft;
  const pr = pickerProfile();
  const list = el('div', { class: 's-list' }, ...(d.projectRoots.length ? d.projectRoots.map((r, i) => el('div', { class: 's-item' },
    input(r, (v) => { d.projectRoots[i] = v; }, { class: 'mono', placeholder: '~/dev/projects', 'aria-label': 'Folder' }),
    removeBtn('Remove', () => { d.projectRoots.splice(i, 1); renderSettings(); }),
  )) : [el('div', { class: 's-empty', text: 'No folders yet.' })]));
  return [
    el('p', { class: 's-intro' }, 'Each folder is a group in the Projects panel; the folders inside it are your projects. Paths as ',
      el('strong', { text: pr ? pr.name : 'the shell' }), ' sees them; ', el('code', { text: '~' }), ' is your home.'),
    list,
    el('div', { class: 's-actions' },
      el('button', { type: 'button', class: 'btn', text: 'Browse…', onclick: async () => {
        try {
          const path = await api.PickFolder(pr.id);
          if (path && !d.projectRoots.includes(path)) { d.projectRoots.push(path); renderSettings(); }
        } catch (err) { toast(err); }
      } }),
      el('button', { type: 'button', class: 'btn small', text: 'Type a path', onclick: () => { d.projectRoots.push(''); renderSettings(true); } })),
  ];
}

function sServers() {
  const d = draft;
  const pr = pickerProfile();
  // Dokploy goes with its server (deploy.js), also when you change its name here
  const follow = (s) => { if (dokployOn() === s) d.deploys.ssh = s.name.trim() || s.hostName.trim(); };
  const cards = d.servers.map((s, i) => {
    const preview = el('div', { class: 'preview' });
    const upd = (k) => (v) => { s[k] = v; follow(s); preview.textContent = s.hostName ? sshCommand(pr.id, Object.assign({ saved: true }, s)) : 'ssh …'; };
    upd('name')(s.name);
    return el('div', { class: 's-card' },
      input(s.name, upd('name'), { placeholder: 'Name (vps)', 'aria-label': 'Name' }),
      input(s.user, upd('user'), { placeholder: 'User (root)', 'aria-label': 'User' }),
      input(s.port, upd('port'), { placeholder: '22', 'aria-label': 'Port', inputmode: 'numeric' }),
      el('div', { class: 'row-end' },
        input(s.hostName, upd('hostName'), { class: 'mono', placeholder: 'Address: 203.0.113.7 or vps.example.com', 'aria-label': 'Address' }),
        removeBtn('Remove server', () => { if (dokployOn() === s) putDokploy('other', '', ''); d.servers.splice(i, 1); renderSettings(); })),
      el('div', { class: 'row-end' },
        input(s.identity, upd('identity'), { class: 'mono', placeholder: 'Key file (optional): ~/.ssh/id_ed25519', 'aria-label': 'Key file' }),
        el('button', { type: 'button', class: 'btn small', text: 'Browse…', onclick: async () => {
          try { const f = await api.PickFile(pr.id); if (f) { s.identity = f; renderSettings(); } } catch (err) { toast(err); }
        } })),
      preview, dokployPart(s, () => putDokploy(s, s.name.trim() || s.hostName.trim(), pr.id)));
  });
  return [
    el('p', { class: 's-intro' }, 'Servers you reach with SSH: they show first in the SSH panel and the palette, next to the hosts of ',
      el('code', { text: '~/.ssh/config' }), '. A click opens ', el('code', { text: 'ssh' }), ' in a new tab. If one runs ', el('b', { text: 'Dokploy' }), ', connect it to see its projects, deploys and health in the app.'),
    el('div', { class: 's-list' }, ...(cards.length ? cards : [el('div', { class: 's-empty', text: 'No servers yet.' })])),
    el('div', { class: 's-actions' }, el('button', { type: 'button', class: 'btn', text: 'Add a server', onclick: () => {
      d.servers.push({ name: '', hostName: '', user: '', port: '', identity: '' }); renderSettings(true);
    } })),
    ...dokployHosts(),
  ];
}

function sLaunchers() {
  const d = draft;
  const n = d.launchers.length;
  const rows = d.launchers.map((l, i) => el('div', { class: 's-item' },
    input(l.name, (v) => { l.name = v; }, { placeholder: 'Name', 'aria-label': 'Name', style: 'flex: 0 0 140px' }),
    input(l.command, (v) => { l.command = v; }, { class: 'mono', placeholder: 'Command: claude --continue', 'aria-label': 'Command' }),
    moveBtn(true, i === 0, () => { d.launchers.splice(i - 1, 0, d.launchers.splice(i, 1)[0]); renderSettings(); }),
    moveBtn(false, i === n - 1, () => { d.launchers.splice(i + 1, 0, d.launchers.splice(i, 1)[0]); renderSettings(); }),
    removeBtn('Remove', () => { d.launchers.splice(i, 1); renderSettings(); })));
  return [
    el('p', { class: 's-intro' }, 'Programs that open in a new tab, in the folder you are in. With your AI tools, the first three are buttons in the bar; all are in the palette. AI command-line tools go in ',
      el('button', { type: 'button', class: 'link', text: 'AI', onclick: () => { section = 'ai'; renderSettings(); } }), '.'),
    el('div', { class: 's-list' }, ...(rows.length ? rows : [el('div', { class: 's-empty', text: 'No launchers.' })])),
    el('div', { class: 's-actions' }, el('button', { type: 'button', class: 'btn', text: 'Add a launcher', onclick: () => {
      d.launchers.push({ name: '', command: '' }); renderSettings(true);
    } })),
  ];
}

// Known AI command-line tools, to add with one click.
const AI_PRESETS = [
  ['Claude', 'claude'], ['opencode', 'opencode'], ['Gemini', 'gemini'], ['Codex', 'codex'], ['Copilot', 'copilot'],
  ['Aider', 'aider'], ['Cursor', 'cursor-agent'], ['Qwen', 'qwen'], ['Crush', 'crush'], ['Amp', 'amp'],
];

function sAI() {
  const a = draft.ai;
  const n = a.tools.length;
  const rows = a.tools.map((l, i) => el('div', { class: 's-item' },
    input(l.name, (v) => { l.name = v; }, { placeholder: 'Name', 'aria-label': 'Name', style: 'flex: 0 0 140px' }),
    input(l.command, (v) => { l.command = v; }, { class: 'mono', placeholder: 'Command: claude --model opus', 'aria-label': 'Command' }),
    i === 0 ? el('span', { class: 'help', text: 'default' }) : null,
    moveBtn(true, i === 0, () => { a.tools.splice(i - 1, 0, a.tools.splice(i, 1)[0]); renderSettings(); }),
    moveBtn(false, i === n - 1, () => { a.tools.splice(i + 1, 0, a.tools.splice(i, 1)[0]); renderSettings(); }),
    removeBtn('Remove', () => { a.tools.splice(i, 1); renderSettings(); })));
  const missing = AI_PRESETS.filter(([, cmd]) => !a.tools.some((l) => progName(l.command || '') === cmd));
  const rest = el('fieldset', { class: 's-ai', disabled: !a.enabled },
    el('p', { class: 's-intro', text: 'The AI command-line tools you use. Each one opens in a new tab, in the folder you are in: from the bar, the palette and the Projects panel. In the palette, Shift+Enter on a project opens it with the first one.' }),
    el('div', { class: 's-list' }, ...(rows.length ? rows : [el('div', { class: 's-empty', text: 'No AI tools.' })])),
    el('div', { class: 's-actions' },
      el('button', { type: 'button', class: 'btn', text: 'Add a tool', onclick: () => { a.tools.push({ name: '', command: '' }); renderSettings(true); } }),
      ...missing.map(([name, cmd]) => el('button', {
        type: 'button', class: 'btn small', text: '+ ' + name, title: `Add ${cmd}`,
        onclick: () => { a.tools.push({ name, command: cmd }); renderSettings(); },
      }))),
    el('div', { class: 's-grid' },
      el('span'), el('div', { class: 's-field' }, check('Show Copilot usage in the top bar', draft.copilot, (v) => { draft.copilot = v; }),
        el('span', { class: 'help', text: 'How much of your GitHub Copilot premium requests is left. Needs the GitHub CLI (gh), logged in with gh auth login.' })),
      el('span'), el('div', { class: 's-field' }, check('Show Claude usage in the top bar', draft.claude !== false, (v) => { draft.claude = v; }),
        el('span', { class: 'help', text: 'How much of your Claude Pro or Max 5-hour and weekly limits is used. Needs Claude Code, logged in with your Claude account.' }))));
  return [
    el('div', { class: 's-grid' },
      el('span'), el('div', { class: 's-field' }, check('Use AI tools', a.enabled, (v) => { a.enabled = v; renderSettings(); }),
        el('span', { class: 'help', text: 'Off: no AI buttons, palette entries or usage badges anywhere in the app.' }))),
    rest,
  ];
}

function sPorts() {
  const d = draft;
  const listening = known(panelProfile()).ports || [];
  const rows = d.hiddenPorts.map((r, i) => {
    const now = el('span', { class: 'help s-uses' });
    const uses = () => {
      const hit = r.trim() ? listening.filter((p) => portRule(r.trim(), p)) : [];
      now.textContent = hit.length ? 'hiding ' + hit.map((p) => p.port).join(', ') : 'nothing listening now';
    };
    uses();
    return el('div', { class: 's-item' },
      input(r, (v) => { r = d.hiddenPorts[i] = v; uses(); }, { class: 'mono', placeholder: '24419, node or ~/.vscode-server/', 'aria-label': 'Hide rule' }),
      now,
      removeBtn('Show again', () => { d.hiddenPorts.splice(i, 1); renderSettings(); }));
  });
  return [
    el('p', { class: 's-intro' }, 'Ports left out of the Ports panel and the palette. Each line is a port number, a program or container name, or a folder (with a ',
      el('code', { text: '/' }), '): every program whose folder path has it, like ', el('code', { text: '/.vscode-server/' }), '. Remove a line to see its ports again.'),
    el('div', { class: 's-list' }, ...(rows.length ? rows : [el('div', { class: 's-empty', text: 'Nothing hidden.' })])),
    el('div', { class: 's-actions' }, el('button', { type: 'button', class: 'btn', text: 'Add a rule', onclick: () => {
      d.hiddenPorts.push(''); renderSettings(true);
    } })),
  ];
}

function sGit() {
  const g = draft.git;
  const num = (value, min, max, step, set) => el('input', { type: 'number', min, max, step, value, oninput: (ev) => set(Number(ev.target.value)) });
  return [
    el('p', { class: 's-intro' }, 'The project bar, under the terminals, shows the branch, the changes, what is left to push and the GitHub Actions, with a button for the next step. Git shows the repo of the pane you are in: what changed, the diff of each file (you can edit it), commit, push and pull, tags, and from GitHub the Actions runs and releases (with ',
      el('code', { text: 'gh' }), ').'),
    el('div', { class: 's-grid' },
      el('span'), el('div', { class: 's-field' }, check('Show the project bar', g.bar, (v) => { g.bar = v; }),
        el('span', { class: 'help', text: 'Without it, Git and Files have buttons at the top right.' })),
      el('span'), el('div', { class: 's-field' }, check('Show Docker', draft.docker, (v) => { draft.docker = v; }),
        el('span', { class: 'help', text: 'A button at the top right with your containers, and in the project bar those of the project (docker compose).' })),
      ...field('Commits by Claude', select(g.claudeModel, [['haiku', 'Haiku (fast)'], ['sonnet', 'Sonnet'], ['opus', 'Opus'], ['', 'The model Claude Code uses']], (v) => { g.claudeModel = v; }),
        'Who writes the message. It uses your Claude Code login, and counts towards the limits of your plan.'),
      ...field('Open Git', select(g.view, [['window', 'In a window'], ['side', 'In the side panel'], ['overlay', 'All over the terminals']], (v) => { g.view = v; })),
      ...field('Diff', select(g.diffStyle, [['split', 'Side by side'], ['inline', 'One column']], (v) => { g.diffStyle = v; })),
      ...field('Side panel width', num(g.panelWidth, 280, 2000, 20, (v) => { g.panelWidth = v || 520; }), 'In pixels. You can also drag the left edge of the panel.'),
      ...field('Look for changes', num(g.refresh, 0, 3600, 1, (v) => { g.refresh = Math.max(0, v || 0); }), 'Every this many seconds; 0: only when a command ends or you switch panes.'),
      ...field('Look for commits to pull', num(g.fetchEvery, 0, 1440, 1, (v) => { g.fetchEvery = Math.max(0, v || 0); }), 'Every this many minutes (git fetch, which does not change your files); 0: only when you ask.'),
      el('span'), el('div', { class: 's-field' }, check('Commit all when nothing is staged', g.smartCommit, (v) => { g.smartCommit = v; }),
        el('span', { class: 'help', text: 'Like VS Code: Commit stages every change first.' })),
      el('span'), check('Ask before push and sync', g.confirmPush, (v) => { g.confirmPush = v; }),
      el('span'), check('Wrap long lines in the diff', g.wordWrap, (v) => { g.wordWrap = v; }),
      el('span'), el('div', { class: 's-field' }, check('Show only the changes in the diff', g.focusChanges, (v) => { g.focusChanges = v; }),
        el('span', { class: 'help', text: 'Folds the lines that did not change; click a fold to open it. The button in the diff switches at any time.' })),
      el('span'), el('div', { class: 's-field' }, check('Show GitHub Actions and releases', g.github, (v) => { g.github = v; }),
        el('span', { class: 'help', text: 'Needs the GitHub CLI (gh), logged in with gh auth login.' })),
    ),
  ];
}

function newDraft() {
  const d = clone(cfg);
  d.projectRoots = d.projectRoots || [];
  d.servers = d.servers || [];
  d.launchers = d.launchers || [];
  d.ai = { enabled: !!(cfg.ai && cfg.ai.enabled), tools: clone((cfg.ai && cfg.ai.tools) || []) };
  d.hiddenPorts = d.hiddenPorts || [];
  d.git = Object.assign({}, cfg.git || {});
  d.deploys = Object.assign({}, cfg.deploys || {}, { apps: Object.assign({}, (cfg.deploys || {}).apps) });
  d.shortcuts = Object.assign({}, cfg.shortcuts || {});
  return d;
}

function openSettings(to, addServer) {
  if (!$('palette').hidden) closePalette();
  closeMenu();
  draft = newDraft();
  recordingAction = null;
  shortcutFilter = '';
  section = to || section;
  if (addServer) draft.servers.push({ name: '', hostName: '', user: '', port: '', identity: '' });
  $('settings').hidden = false;
  openDeploySettings();
  renderVersion();
  renderSettings(!!addServer);
  if (!addServer) $('settings-nav').querySelector('[aria-selected="true"]').focus();
}
function closeSettings() {
  $('settings').hidden = true;
  draft = null;
  recordingAction = null;
  shortcutFilter = '';
  if (cur()) cur().term.focus();
}
function toggleSettings() { if ($('settings').hidden) openSettings(); else closeSettings(); }
async function saveSettings() {
  if (!draft) return;
  const bad = draft.servers.find((s) => (s.name || s.user || s.port || s.identity) && !s.hostName.trim());
  if (bad) { section = 'servers'; renderSettings(); toast(`The server ${bad.name || ''} needs an address.`); return; }
  const warns = shortcutWarnings(draft.shortcuts || {});
  for (const [action, ws] of warns.entries()) {
    const conflict = ws.find((w) => w.kind === 'conflict');
    if (conflict) {
      const item = SHORTCUT_BY_ACTION.get(action);
      section = 'shortcuts';
      shortcutFilter = '';
      renderSettings();
      toast(`${formatCombo(conflict.combo)} is used by both ${item.label} and ${conflict.others[0].label}.`);
      return;
    }
  }
  try {
    await saveDeployKey();
    useBoot(await api.SaveConfig(draft));
    closeSettings();
    toast('Settings saved', true);
  } catch (err) {
    toast(err);
  }
}
$('settings-btn').addEventListener('click', () => toggleSettings());
$('settings-close').addEventListener('click', closeSettings);
$('settings-cancel').addEventListener('click', closeSettings);
$('settings-save').addEventListener('click', saveSettings);
$('settings-file').addEventListener('click', () => { closeSettings(); run('configFile'); });
$('settings').addEventListener('mousedown', (ev) => {
  if (ev.target === $('settings')) { closeSettings(); return; }
  if (recordingAction && !ev.target.closest('.s-key-btn')) { recordingAction = null; renderShortcutsList(); }
});

// ───────────────────────── welcome guide ─────────────────────────
// A new install opens it before the first tab: what the app is, then the settings worth
// choosing first. Like Settings it works on `draft`, saved by the last step. Skipping it
// keeps the defaults. The palette and Settings open it again.

let setup = null;            // while it is open: { first, step, info, touchedAI, done }

const SETUP_STEPS = [
  ['Welcome to ruben-term', suWelcome],
  ['How it looks', suLook],
  ['Your shell', suShell],
  ['Your projects', suProjects],
  ['AI tools', suAI],
  ['Keys to remember', suKeys],
];

// The shell chosen in the guide: the one whose folders and tools it looks at.
function setupProfile() {
  const p = boot.profiles.find((x) => x.id === draft.defaultProfile || x.name === draft.defaultProfile) || boot.profiles[0];
  return p ? p.id : '';
}

function openSetup(first) {
  closeMenu();
  draft = newDraft();
  setup = { first, step: 0, info: new Map(), touchedAI: !first, done: null };
  for (const e of [...$('bar').children, document.querySelector('main')]) if (e.id !== 'win') e.inert = true;
  $('setup').hidden = false;
  renderSetup();
  loadSetupInfo();
  return new Promise((resolve) => { setup.done = resolve; });
}

async function endSetup(save) {
  const s = setup;
  if (!s || s.saving) return;
  s.saving = true;
  if (save || s.first) {
    try {
      useBoot(await api.SaveConfig(Object.assign(save ? draft : clone(cfg), { setupDone: true })));
    } catch (err) {
      toast(err);
      if (save) { s.saving = false; return; }
    }
  }
  setup = null;
  draft = null;
  $('setup').hidden = true;
  for (const e of [...$('bar').children, document.querySelector('main')]) e.inert = false;
  applyLook();                                  // the theme it was trying out
  if (cur()) cur().term.focus();
  s.done();
}

// Asks once per shell what is installed. A WSL distro may have to start first.
async function loadSetupInfo() {
  const s = setup;
  const pid = setupProfile();
  if (!pid || s.info.has(pid)) return;
  s.info.set(pid, null);
  let info = { tools: [], folders: [] };
  try { info = await api.SetupInfo(pid); } catch (_) { /* nothing to suggest */ }
  s.info.set(pid, info);
  if (setup !== s || setupProfile() !== pid) return;
  useFoundTools();
  fillSetupFolders();
  if (SETUP_STEPS[s.step][1] === suAI) renderSetup();
}

// A new install starts with the AI tools that are installed, until you change them.
function useFoundTools() {
  const info = setup.info.get(setupProfile());
  if (setup.touchedAI || !info) return;
  const found = AI_PRESETS.filter(([, cmd]) => info.tools.includes(cmd));
  draft.ai.tools = found.length ? found.map(([name, command]) => ({ name, command })) : clone(cfg.ai.tools || []);
}

function renderSetup(focusLast) {
  const [title, body] = SETUP_STEPS[setup.step];
  const last = setup.step === SETUP_STEPS.length - 1;
  $('setup-title').textContent = title;
  $('setup-count').textContent = `${setup.step + 1} of ${SETUP_STEPS.length}`;
  $('setup-body').replaceChildren(...body());
  $('setup-back').hidden = setup.step === 0;
  $('setup-next').textContent = last ? (setup.first ? 'Open the terminal' : 'Save') : 'Next';
  $('setup-skip').textContent = setup.first ? 'Skip and use the defaults' : 'Close without saving';
  const inputs = $('setup-body').querySelectorAll('.s-list input');
  if (focusLast && inputs.length) inputs[inputs.length - 1].focus();
  else $('setup-next').focus();
}
function stepSetup(delta) {
  if (setup.step + delta >= SETUP_STEPS.length) { endSetup(true); return; }
  setup.step = Math.max(0, setup.step + delta);
  renderSetup();
  $('setup-body').scrollTop = 0;
}
$('setup').addEventListener('submit', (ev) => { ev.preventDefault(); stepSetup(1); });
$('setup-back').addEventListener('click', () => stepSetup(-1));
$('setup-skip').addEventListener('click', () => endSetup(false));
$('settings-setup').addEventListener('click', () => { closeSettings(); openSetup(false); });

const suIntro = (text) => el('p', { class: 's-intro', text });
// One choice of a list: a radio button or a checkbox, with a note and a green tag.
function suOption(type, name, label, value, onchange, sub, tag) {
  return el('label', null,
    el('input', { type, name, checked: value, onchange: (ev) => onchange(ev.target.checked) }),
    el('span', { text: label }), el('span', { class: 'sub', text: sub || '' }), tag ? el('span', { class: 'tag', text: tag }) : null);
}

function suWelcome() {
  const part = (name, text) => [el('dt', { text: name }), el('dd', { text })];
  return [
    suIntro('A terminal is a window where you type commands. This one also keeps the things you use around it: your projects, git, servers and AI tools.'),
    el('dl', { class: 'su-parts' },
      ...part('Tabs', 'Along the top. Each one is a terminal in its own folder, and they come back when you reopen the app. Double-click one to give it a name.'),
      ...part('Panes', 'Split a tab to see several terminals side by side.'),
      ...part('Commands', 'The search button at the top: type to find any action, project or server.'),
      ...part('Side panels', 'At the top right. Ports shows what is running, SSH your servers, and Projects your folders.'),
      ...part('Project bar', 'At the bottom, when you are in a git project: your branch, what changed, what is left to push and the GitHub Actions. Its button does the next step, like committing with Claude, and the Git button has the rest.'),
      ...part('Tool buttons', 'Start an AI tool or your own programs in the folder you are in.')),
    el('h2', { text: 'Next, a few choices to set it up' }),
    suIntro('It takes about a minute, and you can change everything later in Settings.'),
  ];
}

function suLook() {
  const d = draft;
  const themes = [['dark', 'Dark'], ['light', 'Light'], ['system', 'Same as the system']];
  const show = () => {
    const name = themeName(d.theme);
    document.documentElement.dataset.theme = name;
    document.documentElement.style.setProperty('--bg', (cfg.colors || {}).background || THEMES[name].background);
  };
  return [el('div', { class: 's-grid' },
    ...field('Theme', select(d.theme, themes, (v) => { d.theme = v; show(); })),
    ...field('Font size', el('input', { type: 'number', min: 6, max: 40, value: d.fontSize, oninput: (ev) => { d.fontSize = Number(ev.target.value) || 13; fontPreview(); } })),
    ...fontField(d))];
}

function suShell() {
  const d = draft;
  const about = (p) => (p.distro ? 'Linux inside Windows (WSL)' : p.id === 'powershell' ? 'The usual Windows shell' : p.id === 'cmd' ? 'The classic Windows one' : '');
  const pick = (p) => {
    d.defaultProfile = p.id;
    loadSetupInfo();
    useFoundTools();
    renderSetup();
    $('setup-body').querySelector('input:checked').focus();   // the arrow keys go on
  };
  const now = setupProfile();
  const posix = (profile(now) || {}).kind === 'posix';
  const many = boot.profiles.length > 1;
  return [
    suIntro(many ? 'The shell is the program that runs what you type. New tabs open this one; the arrow next to + opens any other.'
      : `The shell is the program that runs what you type. New tabs open ${boot.profiles[0] ? boot.profiles[0].name : 'your shell'}.`),
    many ? el('div', { class: 'su-options', role: 'radiogroup', 'aria-label': 'Default shell' },
      ...boot.profiles.map((p) => suOption('radio', 'su-shell', p.name, p.id === now, () => pick(p), about(p)))) : null,
    boot.platform === 'windows' && !boot.profiles.some((p) => p.distro)
      ? el('p', { class: 's-intro', style: 'margin-top: 12px' }, 'To use Linux too, run ', el('code', { text: 'wsl --install' }), ' in PowerShell and restart the computer.') : null,
    el('div', { class: 'su-checks' },
      posix ? el('div', { class: 's-field' }, check('Use my own shell settings', d.loadUserRc, (v) => { d.loadUserRc = v; }),
        el('span', { class: 'help', text: 'Reads your ~/.zshrc or ~/.bashrc (PATH, aliases). ruben-term never changes those files.' })) : null,
      check('Reopen my tabs when the app starts', d.restoreTabs, (v) => { d.restoreTabs = v; }),
      check('Copy text as soon as I select it', d.copyOnSelect, (v) => { d.copyOnSelect = v; })),
  ].filter(Boolean);
}

function suProjects() {
  const found = el('div', { id: 'setup-folders' });
  fillSetupFolders(found);
  return [...sProjects(), found];
}
function fillSetupFolders(box = $('setup-folders')) {
  if (!box || !setup) return;
  const info = setup.info.get(setupProfile());
  if (!info) { box.replaceChildren(el('p', { class: 's-empty', text: 'Looking for folders with git repos…' })); return; }
  const list = info.folders.filter((f) => !draft.projectRoots.includes(f.path));
  box.replaceChildren(...(list.length ? [el('h2', { text: 'Found on this computer' }),
    el('div', { class: 's-actions', style: 'flex-wrap: wrap' }, ...list.map((f) => el('button', {
      type: 'button', class: 'btn small', text: `+ ${f.path} (${f.repos} ${f.repos === 1 ? 'repo' : 'repos'})`,
      onclick: () => { draft.projectRoots.push(f.path); renderSetup(); },
    })))] : []));
}

function suAI() {
  const a = draft.ai;
  const info = setup.info.get(setupProfile());
  const has = (cmd) => a.tools.some((l) => progName(l.command || '') === cmd);
  const list = el('fieldset', { disabled: !a.enabled },
    el('div', { class: 'su-options two' }, ...AI_PRESETS.map(([name, command]) => suOption('checkbox', 'su-ai', name, has(command), (on) => {
      setup.touchedAI = true;
      if (on) a.tools.push({ name, command });
      else a.tools = a.tools.filter((l) => progName(l.command || '') !== command);
    }, '', info && info.tools.includes(command) ? 'installed' : ''))),
    el('p', { class: 's-intro', style: 'margin-top: 12px', text: info ? 'ruben-term does not install these tools: one without the “installed” mark has to be installed first.' : 'Looking for the ones you have installed…' }));
  return [
    suIntro('Command-line assistants that work in your project’s folder. The ones you choose get a button at the top and a place in the Commands search.'),
    check('Use AI tools', a.enabled, (v) => { setup.touchedAI = true; a.enabled = v; list.disabled = !v; }),
    list,
  ];
}

function suKeys() {
  const rows = [['palette', 'Find any command, project or server'], ['new', 'New tab'], ['splitRight', 'Split the pane'], ['close', 'Close the pane'],
    ['projects', 'Projects panel'], ['git', 'Git panel'], ['copy', 'Copy'], ['paste', 'Paste'], ['config', 'Settings'], ['keys', 'Every shortcut']];
  return [
    suIntro('If you only remember one, make it the first: everything else can be found from there.'),
    el('div', null, ...rows.filter(([a]) => keyText(a)).map(([a, what]) => el('div', { class: 'keys-row' },
      el('span', { class: 'what', text: what }), el('span', { class: 'combos' }, el('kbd', { text: keyText(a) }))))),
    el('p', { class: 's-intro', style: 'margin: 14px 0 0' }, 'To stop a program that is running, press ', el('kbd', { text: 'Ctrl+C' }),
      '. To see this guide again, search for “Welcome guide” in Commands.'),
  ];
}

// ───────────────────────── updates ─────────────────────────

// A few seconds after it starts, and then every 6 hours, the app asks GitHub for the
// latest release. A newer one shows #update; "Later" stays quiet about that version
// until it is asked for from the palette. On Windows "Update now" downloads and runs
// the installer, which reopens the app with the same tabs; on macOS it opens the page.
let update = null;
let updateState = '';     // '', 'checking' or 'failed': what the last check did
async function checkUpdate(asked) {
  updateState = 'checking';
  renderVersion();
  try {
    update = await api.CheckUpdate();
    updateState = '';
  } catch (err) {
    updateState = 'failed';
    if (asked) toast(err);
    return;
  } finally {
    renderVersion();
  }
  if (!update.newer) {
    if (asked) toast(update.current === 'dev'
      ? 'This is a development build: it does not update itself.'
      : `ruben-term ${update.current} is the latest version.`, true);
    return;
  }
  if (!asked && stored('skipUpdate', '') === update.latest) return;
  $('update-text').textContent = `ruben-term ${update.latest} is available (you have ${update.current}).`;
  $('update-go').textContent = update.canInstall ? 'Update now' : 'Download';
  $('update-go').disabled = false;
  $('update').hidden = false;
}
// The version at the foot of Settings, and what the last check found. A click checks
// again (and shows the update bar when there is a newer one).
function renderVersion() {
  const b = $('settings-version');
  const dev = boot.version === 'dev';
  let status = '';
  if (dev) status = 'development build';
  else if (updateState === 'checking') status = 'checking for updates…';
  else if (updateState === 'failed') status = 'could not check for updates';
  else if (update && update.newer) status = `${update.latest} is available`;
  else if (update && update.latest) status = 'up to date';
  b.textContent = dev ? `ruben-term · ${status}` : `ruben-term ${boot.version}` + (status ? ` · ${status}` : '');
  b.classList.toggle('newer', !!(update && update.newer));
  b.disabled = updateState === 'checking';
  // the bar: ↻ checks, and a newer version shows a button that installs it
  const c = $('check-btn');
  c.classList.toggle('busy', updateState === 'checking');
  c.disabled = updateState === 'checking';
  c.title = 'Check for updates' + (status ? ` (${status})` : '');
  const u = $('update-btn');
  u.hidden = !(update && update.newer);
  if (!u.hidden && !installing) u.textContent = update.canInstall ? `Update to ${update.latest}` : `Download ${update.latest}`;
}
$('settings-version').addEventListener('click', () => checkUpdate(true));

// ───────────────────────── Copilot usage ─────────────────────────

// The pill in the bar: how much of GitHub Copilot's premium requests is left this
// month (gh api /copilot_internal/user). Every 10 minutes, and on focus at most once a minute.
const COPILOT_PAGE = 'https://github.com/settings/copilot/features';
function copilotOn() { return !!cfg.copilot && aiOn(); }
let copilot = null, copilotAt = 0, copilotBusy = false, copilotTimer = 0;
// A pill that could not load as the app starts (WSL or its network still starting, a
// login not renewed yet) tries again after these waits, then goes with its 10-minute timer.
const USAGE_RETRIES = [5000, 15000, 30000, 60000, 120000];
let copilotTries = 0, copilotRetry = 0, claudeTries = 0, claudeRetry = 0;
const fmtNum = (n) => Math.round(n).toLocaleString();

async function refreshCopilot(force) {
  if (!copilotOn() || copilotBusy || (!force && Date.now() - copilotAt < 60000)) return;
  clearTimeout(copilotRetry);
  copilotBusy = true;
  renderCopilot();
  try {
    copilot = await api.CopilotUsage(boot.defaultProfile);
  } catch (err) {
    const wait = copilot ? 0 : USAGE_RETRIES[copilotTries++];
    if (wait) copilotRetry = setTimeout(() => refreshCopilot('retry'), wait);
    if (force && force !== 'retry') toast(`Copilot usage: ${err}`);
    copilot = null;
  }
  copilotAt = Date.now();
  copilotBusy = false;
  renderCopilot();
}
function restartCopilotTimer() {
  clearInterval(copilotTimer);
  clearTimeout(copilotRetry);
  copilotTries = 0;
  if (!copilotOn()) { copilot = null; renderCopilot(); return; }
  copilotTimer = setInterval(() => refreshCopilot(true), 10 * 60000);
  refreshCopilot(false);
}
// used: the share of the month's premium requests already used, 0–100.
const copilotUsed = (u) => (u.unlimited ? 0 : Math.min(100, Math.max(0, 100 - u.percentRemaining)));
const copilotLevel = (used) => (used >= 90 ? 'out' : used >= 75 ? 'low' : 'ok');
const copilotReset = (u) => (u.resetDate ? new Date(u.resetDate + 'T00:00:00') : null);
const daysUntil = (d) => Math.max(0, Math.ceil((d - Date.now()) / 86400000));

const GITHUB_ICON = '<svg class="brand" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';
const CLAUDE_ICON = '<svg class="brand claude" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M4.71 15.96l4.72-2.65.08-.23-.08-.13h-.23l-.79-.05-2.7-.07-2.34-.1-2.27-.12-.57-.12L0 11.79l.05-.35.48-.32.69.06 1.52.1 2.28.16 1.65.1 2.45.25h.39l.05-.16-.13-.1-.1-.1-2.36-1.6-2.55-1.69-1.34-.97-.72-.49-.36-.46-.16-1.01.65-.72.88.06.22.06.89.69 1.91 1.48 2.5 1.84.36.3.15-.1.02-.07-.17-.27-1.36-2.45-1.45-2.5-.65-1.04-.17-.62a2.97 2.97 0 01-.1-.73L6.1.13 6.52 0l1 .13.42.37.62 1.42 1.01 2.24 1.56 3.05.46.9.25.84.09.26h.16v-.15l.13-1.7.24-2.1.23-2.69.08-.76.38-.91.75-.49.58.28.48.69-.07.44-.28 1.86-.56 2.88-.36 1.94h.21l.24-.24.98-1.3 1.64-2.05.72-.81.85-.9.54-.43h1.03l.76 1.13-.34 1.16-1.06 1.34-.88 1.14-1.26 1.7-.79 1.36.07.11.19-.02 2.85-.61 1.54-.28 1.84-.31.83.39.09.39-.33.81-1.97.49-2.31.46-3.44.81-.04.03.05.06 1.55.15.66.04h1.62l3.02.22.79.52.47.64-.08.49-1.21.62-1.64-.39-3.82-.91-1.31-.33h-.18v.11l1.09 1.07 2.01 1.81 2.51 2.33.13.58-.32.45-.34-.05-2.2-1.66-.85-.75-1.92-1.62h-.13v.17l.44.65 2.34 3.51.12 1.08-.17.35-.61.21-.66-.12-1.37-1.92-1.41-2.16-1.14-1.94-.14.08-.67 7.25-.32.37-.73.28-.61-.46-.32-.75.32-1.48.39-1.92.31-1.53.29-1.9.17-.63-.01-.04-.14.02-1.44 1.98-2.19 2.96-1.73 1.85-.42.17-.72-.37.07-.66.4-.59 2.39-3.04 1.44-1.88.93-1.09-.01-.16h-.05L4.05 18.3l-1.13.15-.49-.46.06-.75.23-.24 1.91-1.31z"/></svg>';
const svgEl = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content.firstChild; };

// ring draws a circle that fills up to used% (an SVG, numbers only).
function ring(used, size, stroke) {
  const r = (size - stroke) / 2, c = size / 2;
  return `<svg class="ring" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">` +
    `<circle class="track" cx="${c}" cy="${c}" r="${r}" stroke-width="${stroke}"/>` +
    `<circle class="fill" cx="${c}" cy="${c}" r="${r}" stroke-width="${stroke}" pathLength="100" stroke-dasharray="${used} 100" transform="rotate(-90 ${c} ${c})"/></svg>`;
}

function copilotDetails() {
  const u = copilot;
  if (u.unlimited) return ['Unlimited premium requests'];
  const lines = [
    `${fmtNum(u.entitlement - u.remaining)} of ${fmtNum(u.entitlement)} premium requests used (${copilotUsed(u).toFixed(1)}%)`,
    `${fmtNum(u.remaining)} left`,
  ];
  const reset = copilotReset(u);
  if (reset) lines.push(`Resets on ${reset.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}`);
  return lines;
}
function renderCopilot() {
  const b = $('copilot-btn');
  b.hidden = !copilotOn() || !copilot;
  b.classList.toggle('busy', copilotBusy);
  if (b.hidden) return;
  const used = copilotUsed(copilot);
  b.dataset.level = copilotLevel(used);
  b.innerHTML = GITHUB_ICON + ring(used, 16, 3) + `<span>${copilot.unlimited ? '∞' : Math.round(used) + '% used'}</span>`;
  b.title = ['GitHub Copilot', ...copilotDetails(), '', 'Click for more'].join('\n');
  b.setAttribute('aria-label', copilot.unlimited ? 'Copilot: unlimited' : `Copilot: ${Math.round(used)}% of premium requests used`);
}

// The card that opens from the pill: the ring big, the numbers, and what is left per day.
function openCopilotCard() {
  const u = copilot, anchor = $('copilot-btn'), menu = $('menu');
  if (!u) return;
  const used = copilotUsed(u), reset = copilotReset(u);
  const row = (k, v, cls) => el('div', { class: 'cc-row' + (cls ? ' ' + cls : '') }, el('span', { text: k }), el('b', { text: v }));
  const big = el('div', { class: 'cc-ring' });
  big.innerHTML = ring(used, 76, 8);
  big.append(el('div', { class: 'cc-pct' }, el('b', { text: u.unlimited ? '∞' : Math.round(used) + '%' }), el('span', { text: u.unlimited ? 'unlimited' : 'used' })));
  const rows = [];
  if (!u.unlimited) {
    rows.push(row('Used', `${fmtNum(u.entitlement - u.remaining)} / ${fmtNum(u.entitlement)}`));
    rows.push(row('Left', fmtNum(u.remaining)));
    if (reset) {
      const days = daysUntil(reset);
      rows.push(row('Resets', `${reset.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} · ${days === 1 ? 'in 1 day' : `in ${days} days`}`));
      if (days > 0 && u.remaining > 0) rows.push(row('Per day', `≈ ${fmtNum(u.remaining / days)} to last`));
    }
    if (u.overageCount > 0) rows.push(row('Over the limit', fmtNum(u.overageCount), 'warn'));
    else if (u.remaining <= 0) rows.push(row('Limit reached', u.overagePermitted ? 'extra allowed' : 'no extra', 'warn'));
  }
  const ago = Math.round((Date.now() - copilotAt) / 60000);
  menu.replaceChildren(
    el('div', { class: 'cc-head' }, svgEl(GITHUB_ICON), el('b', { text: 'GitHub Copilot' }), u.plan ? el('span', { class: 'cc-plan', text: u.plan }) : null),
    el('div', { class: 'cc-main' }, big, el('div', { class: 'cc-rows' }, ...rows)),
    el('div', { class: 'cc-foot' },
      el('span', { text: ago < 1 ? 'Updated just now' : `Updated ${ago} min ago` }),
      el('button', { type: 'button', text: 'Refresh', onclick: () => refreshCopilot(true).then(() => { if (!menu.hidden && menu.classList.contains('card')) openCopilotCard(); }) }),
      el('button', { type: 'button', text: 'Open on GitHub', onclick: () => { closeMenu(); api.OpenURL(COPILOT_PAGE).catch(toast); } })),
  );
  menu.classList.add('card');
  menu.dataset.level = copilotLevel(used);
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + 4}px`;
  menu.style.left = `${Math.max(6, Math.min(r.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 6))}px`;
  menu.querySelector('button').focus();
}
$('copilot-btn').dataset.menu = '';
$('copilot-btn').addEventListener('click', () => {
  if (!$('menu').hidden && $('menu').classList.contains('card')) closeMenu();
  else openCopilotCard();
});
window.addEventListener('focus', () => refreshCopilot(false));

// ───────────────────────── Claude usage ─────────────────────────

// The pill for a Claude Pro/Max subscription: the 5-hour and weekly limits of Claude
// Code's /usage, read with Claude Code's own login. The pill shows the fuller one.
const CLAUDE_PAGE = 'https://claude.ai/settings/usage';
function claudeOn() { return cfg.claude !== false && aiOn(); }
let claude = null, claudeAt = 0, claudeBusy = false, claudeTimer = 0;

async function refreshClaude(force) {
  if (!claudeOn() || claudeBusy || (!force && Date.now() - claudeAt < 60000)) return;
  clearTimeout(claudeRetry);
  claudeBusy = true;
  renderClaude();
  try {
    claude = await api.ClaudeUsage(boot.defaultProfile);
  } catch (err) {
    if (force === 'asked') toast(`Claude usage: ${err}`);
    // A login problem hides the pill; anything else (rate limits, network) keeps the last numbers.
    if (/log|refused/i.test(String(err))) claude = null;
    // Asking again soon only makes a rate limit last longer.
    const wait = claude || /limiting/.test(String(err)) ? 0 : USAGE_RETRIES[claudeTries++];
    if (wait) claudeRetry = setTimeout(() => refreshClaude('retry'), wait);
  }
  claudeAt = Date.now();
  claudeBusy = false;
  renderClaude();
}
function restartClaudeTimer() {
  clearInterval(claudeTimer);
  clearTimeout(claudeRetry);
  claudeTries = 0;
  if (!claudeOn()) { claude = null; renderClaude(); return; }
  claudeTimer = setInterval(() => refreshClaude(true), 10 * 60000);
  refreshClaude(false);
}
const claudeLimits = (u) => [['5-hour limit', u.fiveHour], ['Weekly limit', u.sevenDay], ['Weekly Opus', u.sevenDayOpus], ['Weekly Sonnet', u.sevenDaySonnet]].filter(([, l]) => l);
const claudeUsed = (u) => Math.min(100, Math.max(0, ...claudeLimits(u).map(([, l]) => l.used)));
function untilText(iso) {
  if (!iso) return '';
  const d = new Date(iso), mins = Math.max(0, Math.round((d - Date.now()) / 60000));
  if (mins < 60) return `in ${mins} min`;
  if (mins < 24 * 60) return `in ${Math.floor(mins / 60)}h ${mins % 60}m`;
  return d.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}
function renderClaude() {
  const b = $('claude-btn');
  b.hidden = !claudeOn() || !claude;
  b.classList.toggle('busy', claudeBusy);
  if (b.hidden) return;
  const used = claudeUsed(claude);
  b.dataset.level = copilotLevel(used);
  b.innerHTML = CLAUDE_ICON + ring(used, 16, 3) + `<span>${Math.round(used)}% used</span>`;
  b.title = ['Claude', ...claudeLimits(claude).map(([k, l]) => `${k}: ${Math.round(l.used)}% used` + (l.resetsAt ? `, resets ${untilText(l.resetsAt)}` : '')), '', 'Click for more'].join('\n');
  b.setAttribute('aria-label', `Claude: ${Math.round(used)}% of the limit used`);
}

function openClaudeCard() {
  const u = claude, anchor = $('claude-btn'), menu = $('menu');
  if (!u) return;
  const used = claudeUsed(u);
  const limits = claudeLimits(u).map(([k, l]) => el('div', { class: 'cl-limit', 'data-level': copilotLevel(l.used) },
    el('div', { class: 'cc-row' }, el('span', { text: k }), el('b', { text: `${Math.round(l.used)}%` })),
    el('div', { class: 'cl-bar' }, el('i', { style: `width:${Math.min(100, l.used)}%` })),
    l.resetsAt ? el('div', { class: 'cl-reset', text: `Resets ${untilText(l.resetsAt)}` }) : null));
  const ago = Math.round((Date.now() - claudeAt) / 60000);
  menu.replaceChildren(
    el('div', { class: 'cc-head' }, svgEl(CLAUDE_ICON), el('b', { text: 'Claude' }), u.plan ? el('span', { class: 'cc-plan', text: u.plan }) : null),
    el('div', { class: 'cl-limits' }, ...limits),
    el('div', { class: 'cc-foot' },
      el('span', { text: ago < 1 ? 'Updated just now' : `Updated ${ago} min ago` }),
      el('button', { type: 'button', text: 'Refresh', onclick: () => refreshClaude('asked').then(() => { if (!menu.hidden && menu.classList.contains('card')) openClaudeCard(); }) }),
      el('button', { type: 'button', text: 'Open on claude.ai', onclick: () => { closeMenu(); api.OpenURL(CLAUDE_PAGE).catch(toast); } })),
  );
  menu.classList.add('card');
  menu.dataset.level = copilotLevel(used);
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + 4}px`;
  menu.style.left = `${Math.max(6, Math.min(r.right - menu.offsetWidth, window.innerWidth - menu.offsetWidth - 6))}px`;
  menu.querySelector('button').focus();
}
$('claude-btn').dataset.menu = '';
$('claude-btn').addEventListener('click', () => {
  if (!$('menu').hidden && $('menu').classList.contains('card')) closeMenu();
  else openClaudeCard();
});
window.addEventListener('focus', () => refreshClaude(false));
$('check-btn').addEventListener('click', () => checkUpdate(true));
$('update-btn').addEventListener('click', () => installUpdate());

$('update-later').addEventListener('click', () => { store('skipUpdate', update.latest); $('update').hidden = true; });
$('update-notes').addEventListener('click', () => { if (update.page) api.OpenURL(update.page); });
$('update-go').addEventListener('click', () => installUpdate());

// Windows: downloads and runs the installer, which reopens the app with the same tabs.
// Elsewhere: opens the release page.
let installing = false;
async function installUpdate() {
  if (!update || !update.newer || installing) return;
  if (!update.canInstall) { api.OpenURL(update.page); $('update').hidden = true; return; }
  installing = true;
  $('update-go').disabled = $('update-btn').disabled = true;
  $('update-btn').textContent = 'Downloading…';
  $('update-text').textContent = `Downloading ruben-term ${update.latest}… the app will restart.`;
  try { await api.InstallUpdate(); } catch (err) {
    toast(err);
    installing = false;
    $('update-go').disabled = $('update-btn').disabled = false;
    $('update-text').textContent = `ruben-term ${update.latest} is available (you have ${update.current}).`;
    renderVersion();
  }
}

// ───────────────────────── start ─────────────────────────

(async function start() {
  boot = await api.Bootstrap();
  cfg = boot.config;
  fontSize = cfg.fontSize;
  isMac = boot.platform === 'darwin';
  document.body.classList.add(isMac ? 'mac' : boot.platform);
  $('win').hidden = boot.platform !== 'windows';
  if (boot.platform === 'windows') setupGrips();
  rebuildShortcuts();
  renderBar();
  applyLook();
  setupFlow();
  setupDocker();
  setupDeploys();
  restartGitTimer();
  if (boot.configError) toast(`config.json: ${boot.configError}\nUsing the defaults.`);
  await document.fonts.ready.catch(() => {});
  if (!cfg.setupDone && !boot.autorun) await openSetup(true);   // before the first tab, so it uses what you chose
  if (!(cfg.restoreTabs && await restoreSession())) openTab({});
  restoring = false;
  saveSoon();
  if (VIEWS.includes(cfg.panel)) { showView(cfg.panel); if (cur()) cur().term.focus(); }
  autorun(boot.autorun);
  setTimeout(() => checkUpdate(false), 5000);
  restartCopilotTimer();
  restartClaudeTimer();
  setInterval(() => checkUpdate(false), 6 * 3600 * 1000);
})();

// Windows: the window has no frame, so it is resized from #grips. Wails' own edge
// detection (6px, on the page) loses the mouse to the terminal, so it is turned off;
// a grip asks Windows for the same native resize it would have started.
function setupGrips() {
  const grips = $('grips');
  if (window.wails && window.wails.flags) window.wails.flags.borderThickness = 0;
  const update = async () => {
    let big = false;
    try { big = (await rt.WindowIsMaximised()) || (await rt.WindowIsFullscreen()); } catch (_) { /* keep them */ }
    grips.hidden = big;
  };
  grips.addEventListener('mousedown', (ev) => {
    const edge = ev.target.dataset.edge;
    if (!edge || ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    window.WailsInvoke('resize:' + edge + '-resize');
  });
  grips.addEventListener('dblclick', (ev) => { ev.stopPropagation(); });
  window.addEventListener('resize', update);
  update();
}

// RUBEN_TERM_AUTORUN="ports ;; sleep:800 ;; type:ls\r ;; splitRight": steps the window
// runs by itself after it starts, for checking it without hands. A step is an action
// of run(), or sleep:<ms>, type:<text>, launch:<n>, project:<name>, profile:<id>,
// palette:<text>, filter:<text>. Steps are separated by " ;; ".
async function autorun(script) {
  if (!script) return;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  await pause(1500);
  for (const step of script.split(' ;; ')) {
    const [name, ...rest] = step.split(':');
    const arg = rest.join(':');
    const p = cur();
    if (name === 'sleep') await pause(Number(arg));
    else if (name === 'type') { if (p && p.id) api.Write(p.id, arg.replace(/\\r/g, '\r').replace(/\\x03/g, '\x03')); }
    else if (name === 'launch') launch(allLaunchers()[Number(arg)]);
    else if (name === 'project') openTab({ cwd: ((known(panelProfile()).projects || []).find((x) => x.name === arg) || {}).path });
    else if (name === 'profile') openTab({ profileId: arg });
    else if (name === 'palette') { togglePalette(); $('palette-input').value = arg; renderPalette(); }
    else if (name === 'filter') { $('projects-filter').value = arg; renderProjects(); }
    else run(name);
    await pause(250);
  }
}
