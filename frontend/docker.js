// ruben-term · Docker: the Docker window (every container, by compose project, and one of
// them with its log) and the Docker button of the project bar. Loaded before app.js,
// like flow.js. The docker commands are in docker.go.
//
// "docker compose up" and the like are jobs, as the make targets of run.js: they run in
// the background and the drawer has their output.

const dock = {
  by: new Map(),       // profile → what is known of its docker, see dockOf()
  files: new Map(),    // repo (repoKey) → { name, at, busy }: its compose file
  doing: new Map(),    // container id → start, stop…: what it was asked to do
  logs: new Map(),     // container id → { text, at, busy, err }
  open: new Map(),     // compose project → unfolded, when you chose
  // all: every project, else the one of the pane · id: the container that is open
  win: { all: false, id: '', tab: 'log', sig: '' },
};
const DOCK_ICON = 'M1.5 8h11c.9 0 1.6-.4 2-1.1M1.5 8c0 3 1.9 5 5 5s5.4-1.8 6-5M3 8V5.8h2.4V8M5.4 5.8h2.4V8M5.4 5.8V3.5h2.4v2.3M7.8 5.8h2.4V8';
const RESTART_ICON = 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.6h-2.6';

function dockOf(pid) {
  if (!dock.by.has(pid)) dock.by.set(pid, { list: null, problem: '', err: '', at: 0, busy: false, again: false, use: {}, useAt: 0, useBusy: false });
  return dock.by.get(pid);
}
const dockHere = () => dockOf(panelProfile());
const dockOpen = () => !$('docker').hidden;

function resetDock() {
  for (const m of [dock.by, dock.files, dock.logs]) m.clear();
  dock.win.sig = '';
  if (!cfg.docker) closeDocker();
  renderDocker();
}

// ───────────────────────── what runs ─────────────────────────

async function loadDock(pid) {
  const d = dockOf(pid);
  if (d.busy) { d.again = true; return; }
  d.busy = true;
  d.at = Date.now();
  try {
    const info = await api.Docker(pid);
    d.list = info.containers;
    d.problem = info.problem;
    d.err = '';
  } catch (err) { d.err = errText(err); }
  d.busy = false;
  renderDocker();
  renderFlow();
  if (d.again) { d.again = false; loadDock(pid); }
}

// The compose file of the repo, for the button that starts it the first time.
async function loadCompose(pid, root) {
  const key = repoKey(pid, root);
  if (!dock.files.has(key)) dock.files.set(key, { name: '', at: 0, busy: false });
  const f = dock.files.get(key);
  if (!cfg.docker || f.busy || Date.now() - f.at < 60000) return;
  f.busy = true;
  try { f.name = await api.ComposeFile(pid, root); } catch (_) { /* keep what was known */ }
  f.at = Date.now();
  f.busy = false;
  if (repoKey() === key) { renderFlow(); renderDocker(); }
}

// Often while you look at it, now and then for the bar, and not at all when neither shows.
function dockTick() {
  if (!cfg.docker || !document.hasFocus() || !(cfg.git.bar || dockOpen())) return;
  const pid = panelProfile();
  const d = dockOf(pid);
  const now = Date.now();
  const mine = !flowStale() && gitRoot() && (composeHere() || groupsHere().length);
  const every = dockOpen() ? 4000 : [...jobs.values()].some((j) => j.target.compose && isLive(j)) ? 3000 : d.problem === 'missing' ? 300000 : mine ? 10000 : 60000;
  if (!d.busy && now - d.at > every) loadDock(pid);
  if (!dockOpen()) return;
  if (!d.useBusy && now - d.useAt > 6000 && (d.list || []).some(isUp)) {
    d.useBusy = true;
    api.DockerUse(pid).then((u) => { d.use = u || {}; }, () => { d.use = {}; }).then(() => { d.useBusy = false; d.useAt = Date.now(); renderDocker(); });
  }
  loadDockLog();
}

const isUp = (c) => c.state === 'running' || c.state === 'restarting';
// run: on its way · bad: it crashed, or does not answer · ok · off
// A program that was told to stop ends with 130, 137 or 143.
function boxState(c) {
  if (dock.doing.has(c.id) || c.health === 'starting') return 'run';
  if (c.health === 'unhealthy' && isUp(c)) return 'bad';
  if (c.state === 'restarting' || c.state === 'dead') return 'bad';
  if (c.state === 'exited' && ![0, 130, 137, 143].includes(c.exit)) return 'bad';
  return c.state === 'running' ? 'ok' : 'off';
}
const DOING_TEXT = { start: 'Starting…', stop: 'Stopping…', restart: 'Restarting…', unpause: 'Starting…', rm: 'Removing…' };
const boxText = (c) => DOING_TEXT[dock.doing.get(c.id)] || c.status || c.state;
const boxDot = (c) => {
  const dot = runDot({ run: { status: 'in_progress' }, ok: { status: 'completed', conclusion: 'success' }, bad: { status: 'completed', conclusion: 'failure' } }[boxState(c)] || { status: 'completed', conclusion: 'skipped' });
  dot.title = boxText(c);
  return dot;
};

// The folders of Windows come with either slash and any case.
const samePath = (p) => (/^[A-Za-z]:/.test(p) ? p.replace(/\\/g, '/').toLowerCase() : p).replace(/\/+$/, '');
const isIn = (dir, root) => !!dir && !!root && (samePath(dir) + '/').startsWith(samePath(root) + '/');

// The compose projects, each with its containers; the rest go in one without a name.
function dockGroups(list) {
  const groups = new Map();
  for (const c of list || []) {
    const key = c.project ? `${c.project}\n${c.dir}` : '';
    if (!groups.has(key)) groups.set(key, { key, name: c.project, dir: c.dir, files: c.files, envFile: c.envFile, list: [] });
    groups.get(key).list.push(c);
  }
  for (const g of groups.values()) g.list.sort((a, b) => boxName(a, g).localeCompare(boxName(b, g)));
  return [...groups.values()];
}
const boxName = (c, g) => (c.service && g.list.filter((x) => x.service === c.service).length === 1 ? c.service : c.name);
// Those of the repo you are in, the one of its top folder first.
function groupsHere() {
  const root = gitRoot();
  if (!root) return [];
  const top = (g) => (samePath(g.dir) === samePath(root) ? 0 : 1);
  return dockGroups(dockOf(git.pid).list).filter((g) => g.name && isIn(g.dir, root)).sort((a, b) => top(a) - top(b));
}
// Those of a folder above it, that several repos may share. Not your home folder.
function groupsAbove() {
  const root = gitRoot();
  return !root ? [] : dockGroups(dockOf(git.pid).list).filter((g) => g.name && isIn(root, g.dir) && !isIn(g.dir, root) && shortPath(g.dir) !== '~' && samePath(g.dir) !== '');
}
const composeHere = () => (dock.files.get(repoKey()) || { name: '' }).name;
// What the button of the bar starts: the containers there are, else the compose file.
const mainGroup = () => groupsHere()[0] || (composeHere() ? { key: '', name: '', dir: gitRoot(), files: [], envFile: [], list: [] } : null);

// ───────────────────────── doing things ─────────────────────────

async function boxAction(c, op) {
  const pid = panelProfile();
  if (dock.doing.has(c.id)) return;
  if (op === 'rm' && !await dialog({ title: `Remove ${c.name}?`, ok: 'Remove it', danger: true, careful: true, text: 'What the program wrote inside the container is lost. Its volumes and its image stay.' })) return;
  dock.doing.set(c.id, op);
  renderDocker();
  try {
    await api.DockerAction(pid, c.id, op);
    if (op === 'rm' && dock.win.id === c.id) dock.win.id = '';
  } catch (err) { toast(err); }
  dock.doing.delete(c.id);
  dock.logs.delete(c.id);
  loadDock(pid);
}

const COMPOSE_NAME = { up: 'up', build: 'up --build', start: 'start', stop: 'stop', restart: 'restart', down: 'down' };
const composeJobs = (pid, dir) => [...jobs.values()].filter((j) => j.target.compose && j.pid === pid && samePath(j.root) === samePath(dir)).sort((a, b) => b.at - a.at);

// Runs docker compose for a group, in the background.
async function compose(g, op, pid = panelProfile()) {
  const live = composeJobs(pid, g.dir).find(isLive);
  if (live) { closeDocker(); showJob(live); return; }     // one at a time
  if (op === 'down' && !await dialog({
    title: `Remove the containers of ${g.name || baseName(g.dir)}?`, ok: 'Remove them', danger: true, careful: true,
    text: 'It stops them and deletes them with their network (docker compose down). The volumes, where databases keep their data, stay.',
  })) return;
  // from a folder this shell cannot open: only what does not need its files
  if (op === 'up' && profile(pid).kind === 'posix' && !g.dir.startsWith('/')) op = 'start';
  const name = COMPOSE_NAME[op];
  startJob(pid, g.dir, { name: `docker compose ${name}`, help: '', file: g.name, compose: { op, dir: g.dir, project: g.name, files: g.files, envFile: g.envFile } });
  loadDock(pid);
  renderDocker();
}
// From jobEnded in run.js.
function composeEnded(job) {
  loadDock(job.pid);
  const f = dock.files.get(repoKey(job.pid, job.root));
  if (f) f.at = 0;
}

function boxShell(c) {
  const pid = panelProfile();
  closeDocker();
  openTab({ profileId: pid, cwd: (cur() || {}).cwd, run: `docker exec -it ${c.name} sh -c "command -v bash >/dev/null && exec bash || exec sh"`, label: c.name });
}
function boxFollow(c) {
  const pid = panelProfile();
  closeDocker();
  openTab({ profileId: pid, cwd: (cur() || {}).cwd, run: `docker logs -f --tail 200 ${c.name}`, label: `${c.name} log` });
}
const openPort = (port) => api.OpenURL(`http://localhost:${port}`).catch(toast);

async function startDocker() {
  try { await api.DockerStart(); } catch (err) { toast(err); return; }
  toast('Starting Docker. It can take a minute.', true);
}
const canStartDocker = () => boot.platform === 'windows' || boot.platform === 'darwin';

// ───────────────────────── the project bar ─────────────────────────

// What the bar shows of it, as plain values. Nothing when the project has no compose.
function dockModel() {
  if (!cfg.docker) return null;
  const d = dockOf(git.pid);
  const g = mainGroup();
  if (!g) return null;
  const job = composeJobs(git.pid, g.dir)[0];
  if (job && isLive(job)) return { state: 'run', text: { stop: 'Stopping…', down: 'Stopping…', restart: 'Restarting…' }[job.target.compose.op] || 'Starting…', job: job.key };
  if (job && job.state === 'fail' && !job.seen) return { state: 'bad', text: 'Docker failed', title: `${job.target.name} failed. See the output.`, job: job.key, act: 'up' };
  if (d.problem) return composeHere() ? { state: 'off', text: 'Docker is off', title: 'Docker is not running, or not installed', act: canStartDocker() ? 'engine' : '' } : null;
  if (!d.list) return null;
  const all = groupsHere().flatMap((x) => x.list);
  const up = all.filter(isUp);
  if (!up.length) return { state: 'off', text: 'Docker', title: all.length ? `${plural(all.length, 'container')}, none running` : `${composeHere()}: not started yet`, act: 'up' };
  const bad = all.find((c) => boxState(c) === 'bad');
  // one that did its work and ended is not missing
  const want = all.filter((c) => isUp(c) || boxState(c) === 'bad' || c.state === 'created' || c.exit !== 0);
  const count = want.length > up.length ? `${up.length} of ${want.length}` : String(up.length);
  const title = all.map((c) => `${c.service || c.name}: ${c.status || c.state}`).join('\n');
  if (bad) return { state: 'bad', text: `${bad.service || bad.name} ${isUp(bad) ? 'is not well' : 'crashed'}`, title, act: 'stop' };
  return { state: all.some((c) => boxState(c) === 'run') ? 'run' : 'ok', text: `${count} running`, title, act: 'stop' };
}

function drawDock(m) {
  const act = { up: [ICON.play, 'Start the containers (docker compose up)'], stop: [ICON.stop, 'Stop the containers (docker compose stop)'], engine: [ICON.play, 'Start Docker Desktop'] }[m.act];
  const job = m.job && jobs.get(m.job);
  const small = (k, path, title, onclick) => el('button', { type: 'button', class: 'fl-act', 'data-k': k, title, 'aria-label': title, onclick }, icon(path));
  const more = small('dockmenu', ICON.next, 'More of Docker', (ev) => { if (!$('menu').hidden) closeMenu(); else dockMenu(ev.currentTarget); });
  more.dataset.menu = '';
  const k = keyText('docker');
  return el('div', { class: 'fl-run fl-dock ' + m.state },
    el('button', { type: 'button', class: 'fl-job', 'data-k': 'dock', title: `${m.title || 'See the output'}${k && !job ? `\nOpen Docker (${k})` : ''}`, onclick: () => { if (job) showJob(job); else openDocker(); } },
      icon(DOCK_ICON), m.state === 'off' ? null : el('span', { class: 'job-dot ' + { ok: 'ok', bad: 'fail', run: 'run' }[m.state] }), el('span', { text: m.text })),
    act ? small('dockact', act[0], act[1], () => { if (m.act === 'engine') startDocker(); else compose(mainGroup(), m.act, git.pid); }) : null,
    more);
}

function dockMenu(anchor) {
  const g = mainGroup();
  const pid = git.pid;
  const items = [];
  if (g && !dockOf(pid).problem) {
    const up = g.list.some(isUp);
    const go = (label, op, hint) => items.push({ label, hint, run: () => compose(g, op, pid) });
    items.push({ title: g.name || composeHere() });
    go(up ? 'Start what is missing' : 'Start', 'up', 'docker compose up -d');
    go('Build and start', 'build', 'docker compose up -d --build');
    if (up) { go('Restart', 'restart', 'docker compose restart'); go('Stop', 'stop', 'docker compose stop'); }
    if (g.list.length) go('Remove the containers…', 'down', 'docker compose down');
  }
  const open = groupsHere().flatMap((x) => x.list.filter(isUp).flatMap((c) => c.ports.map((port) => ({ label: `Open localhost:${port}`, hint: boxName(c, x), run: () => openPort(port) }))));
  if (open.length) items.push({ title: 'Open ports' }, ...open.slice(0, 8));
  items.push({ title: 'Docker' }, { label: 'Containers of this project', run: () => openDocker() }, { label: 'All the containers', run: () => openDocker('', true) });
  openMenu(anchor, items);
}

// ───────────────────────── the window ─────────────────────────

// id: a container; all: every project. Without them, the project of the pane.
function openDocker(id, all) {
  if (!cfg.docker) { toast('Docker is off in Settings.', true, { label: 'Settings', run: () => openSettings('git') }); return; }
  hidePeek();
  closeMenu();
  closeCI();
  const here = !flowStale() && gitRoot() && (groupsHere().length || groupsAbove().length || composeHere());
  Object.assign(dock.win, { all: !!all || !here, id: id || '', tab: 'log', sig: '' });
  $('docker').hidden = false;
  loadDock(panelProfile());
  renderDocker();
  dockTick();
  $('docker-close').focus();
}
function closeDocker() {
  if (!dockOpen()) return;
  $('docker').hidden = true;
  dock.logs.clear();
  if (cur()) cur().term.focus();
}
function openBox(id) {
  Object.assign(dock.win, { id, tab: 'log', sig: '' });
  renderDocker();
  loadDockLog();
  $('docker-body').scrollTop = 0;
}

function loadDockLog() {
  const { id, tab } = dock.win;
  if (!dockOpen() || !id || tab !== 'log') return;
  if (!dock.logs.has(id)) dock.logs.set(id, { text: null, at: 0, busy: false, err: '' });
  const l = dock.logs.get(id);
  if (l.busy || Date.now() - l.at < 2500) return;
  l.busy = true;
  api.DockerLog(panelProfile(), id).then((t) => { l.text = t; l.err = ''; }, (err) => { l.err = errText(err); })
    .then(() => { l.busy = false; l.at = Date.now(); fillDockLog(); });
}
// Written in place, so your scroll and selection stay.
function fillDockLog() {
  const pre = $('docker-body').querySelector('[data-log]');
  const l = pre && dock.logs.get(pre.dataset.log);
  if (!pre) return;
  const text = !l || (l.text === null && !l.err) ? 'Looking…' : l.text === null ? l.err : l.text.trimEnd() || 'It has not printed anything.';
  if (pre.textContent === text) return;
  const end = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 30;
  pre.textContent = text;
  if (end) pre.scrollTop = pre.scrollHeight;
}

function renderDocker() {
  if (!dockOpen()) return;
  const win = dock.win;
  const d = dockHere();
  const all = dockGroups(d.list);
  const g = win.id && all.find((x) => x.list.some((c) => c.id === win.id));
  const c = g && g.list.find((x) => x.id === win.id);
  if (win.id && d.list && !c) win.id = '';                 // it was removed
  const near = !flowStale() && !!gitRoot();
  if (!near) win.all = true;
  const groups = win.all ? all : [...groupsHere(), ...groupsAbove()];
  const busy = [...jobs.values()].filter((j) => j.target.compose && isLive(j)).map((j) => j.key);
  const sig = JSON.stringify([win.all, win.id, win.tab, near && repoKey(), composeHere(), d.problem, d.err, !!d.list, c ? c : groups, c ? d.use[c.id] : d.use, [...dock.doing], [...dock.open], busy]);
  if (sig === win.sig) return;
  win.sig = sig;

  $('docker-title').textContent = c ? boxName(c, g) : 'Docker';
  $('docker-back').hidden = !c;
  const seg = (on, text, onclick) => el('button', { type: 'button', 'aria-pressed': String(on), text, onclick });
  $('docker-scope').hidden = !c && !near;
  $('docker-scope').replaceChildren(...(c
    ? [['log', 'Log'], ['info', 'Info']].map(([t, text]) => seg(win.tab === t, text, () => { win.tab = t; renderDocker(); loadDockLog(); }))
    : near ? [[false, baseName(gitRoot())], [true, 'All']].map(([v, text]) => seg(win.all === v, text, () => { win.all = v; renderDocker(); })) : []));

  const body = $('docker-body');
  const focused = body.contains(document.activeElement) ? document.activeElement.dataset.k : '';
  const old = body.querySelector('[data-log]');
  const y = old && old.scrollHeight - old.scrollTop - old.clientHeight >= 30 ? old.scrollTop : -1;
  const top = body.scrollTop;
  body.replaceChildren(...(c ? boxRows(c, g, d) : dockRows(d, groups)));
  fillDockLog();
  const pre = body.querySelector('[data-log]');
  if (pre) pre.scrollTop = y < 0 || old.dataset.log !== pre.dataset.log ? pre.scrollHeight : y;
  body.scrollTop = top;
  if (focused) (([...body.querySelectorAll('[data-k]')].find((e) => e.dataset.k === focused)) || $('docker-close')).focus();
}

const dkBtn = (text, onclick, cls) => el('button', { type: 'button', class: 'btn small' + (cls ? ' ' + cls : ''), 'data-k': text, text, onclick });
const dkEmpty = (text, ...acts) => el('div', { class: 'ci-empty col' }, el('span', { text }), acts.length ? el('div', { class: 'ci-acts' }, ...acts) : null);

function dockRows(d, groups) {
  const again = dkBtn('Try again', () => { d.at = 0; dockTick(); });
  if (d.problem) {
    const wsl = panelProfile().startsWith('wsl:');
    const text = d.problem === 'missing' && !wsl ? 'The docker command is not installed here.' : d.problem === 'missing' ? 'Docker is not running, or it is not installed (or not turned on for this WSL distro in Docker Desktop).' : 'Docker is not running.';
    return [dkEmpty(text, canStartDocker() ? dkBtn('Start Docker Desktop', startDocker, 'primary') : null, again)];
  }
  if (!d.list) return [d.err ? dkEmpty(d.err, again) : el('div', { class: 'ci-empty' }, el('span', { class: 'run-st run' }), el('span', { text: 'Asking Docker…' }))];
  const rows = d.err ? [el('div', { class: 'dep-err', text: `Could not look again: ${d.err}` })] : [];
  const mine = groupsHere().map((g) => g.key);
  if (!dock.win.all && !mine.length && composeHere()) {
    rows.push(el('div', { class: 'sv-note' }, el('span', { text: `This project has a ${composeHere()} that is not started.` }), el('span', { class: 'grow' }), dkBtn('Start it', () => compose(mainGroup(), 'up'))));
  }
  // yours first, then what runs; the containers without a project go last
  const rank = (g) => (mine.includes(g.key) ? 0 : !g.name ? 3 : g.list.some(isUp) ? 1 : 2);
  const sorted = [...groups].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  if (!sorted.length && !rows.length) rows.push(dkEmpty(dock.win.all ? 'There are no containers yet.' : 'This project has no containers and no compose file.'));
  return [...rows, ...sorted.map((g) => groupCard(g, d, mine))];
}

function groupCard(g, d, mine) {
  const up = g.list.filter(isUp).length;
  const chosen = dock.open.get(g.key);
  const open = chosen !== undefined ? chosen : !dock.win.all || up > 0 || mine.includes(g.key) || !g.name;
  const job = g.name && composeJobs(panelProfile(), g.dir).find(isLive);
  const act = (path, title, op, cls) => { const b = gitAct(path, title, () => compose(g, op), cls); b.dataset.k = `${op}:${g.key}`; return b; };
  const shared = !dock.win.all && !mine.includes(g.key) ? 'shared, from a folder above' : '';
  return el('section', { class: 'sv-group dk-group' },
    el('div', { class: 'dk-head' },
      el('button', { type: 'button', class: 'dk-fold', 'data-k': 'g:' + g.key, 'aria-expanded': String(open), title: g.dir ? shortPath(g.dir) : false, onclick: () => { dock.open.set(g.key, !open); renderDocker(); } },
        icon(open ? ICON.next : 'M6.5 4l4 4-4 4'), el('b', { text: g.name || 'Other containers' }),
        el('span', { class: 'ci-sub', text: [up ? `${up} of ${g.list.length} running` : `${plural(g.list.length, 'container')}, stopped`, shared].filter(Boolean).join(' · ') })),
      !g.name ? null : job ? dkBtn('See the output', () => { closeDocker(); showJob(job); })
        : el('div', { class: 'ci-acts' },
          up < g.list.length ? act(ICON.play, 'Start them (docker compose up)', 'up') : null,
          up ? act(RESTART_ICON, 'Restart them', 'restart') : null,
          up ? act(ICON.stop, 'Stop them', 'stop', 'danger') : null,
          act(ICON.trash, 'Remove the containers (docker compose down)', 'down', 'danger'))),
    ...(open ? g.list.map((c) => boxRow(c, g, d)) : []));
}

function boxRow(c, g, d) {
  const state = boxState(c);
  const use = isUp(c) && d.use[c.id];
  const act = (path, title, op, cls) => { const b = gitAct(path, title, () => boxAction(c, op), cls); b.dataset.k = `${op}:${c.id}`; b.disabled = dock.doing.has(c.id); return b; };
  return el('div', { class: 'sv-row dk-row' + (state === 'bad' ? ' fail' : '') },
    el('button', { type: 'button', class: 'sv-main', 'data-k': 'c:' + c.id, title: `${c.name}\n${c.image}\n${boxText(c)}`, onclick: () => openBox(c.id) },
      boxDot(c),
      el('span', { class: 'sv-name' }, el('b', { text: boxName(c, g) }), el('span', { class: 'ci-sub', text: boxText(c) })),
      el('span', { class: 'sv-num', title: 'CPU', text: use ? cpuText(use.cpu) : '' }),
      el('span', { class: 'sv-num', title: 'Memory', text: use ? bytes(use.mem) : '' })),
    el('span', { class: 'dk-ports' }, ...(isUp(c) ? c.ports.slice(0, 2) : []).map((p) => el('button', { type: 'button', class: 'dk-port', 'data-k': `p:${c.id}:${p}`, title: `Open http://localhost:${p}`, text: ':' + p, onclick: () => openPort(p) }))),
    el('div', { class: 'dk-acts' },
      isUp(c) ? act(RESTART_ICON, `Restart ${c.name}`, 'restart') : null,
      isUp(c) ? act(ICON.stop, `Stop ${c.name}`, 'stop', 'danger') : act(ICON.play, `Start ${c.name}`, c.state === 'paused' ? 'unpause' : 'start')));
}

// One container.
function boxRows(c, g, d) {
  const busy = dock.doing.has(c.id);
  const btn = (text, op) => { const b = dkBtn(text, () => boxAction(c, op)); b.disabled = busy; return b; };
  const rows = [el('div', { class: 'dep-info' },
    boxDot(c), el('span', { class: 'ci-sub', text: boxText(c) }), el('span', { class: 'grow' }),
    el('div', { class: 'ci-acts' },
      ...(isUp(c) ? c.ports.slice(0, 2).map((p) => dkBtn(`Open :${p}`, () => openPort(p))) : []),
      isUp(c) ? dkBtn('Open a shell', () => boxShell(c)) : null,
      isUp(c) ? btn('Restart', 'restart') : btn('Start', c.state === 'paused' ? 'unpause' : 'start'),
      isUp(c) ? btn('Stop', 'stop') : c.state === 'paused' ? null : btn('Remove', 'rm')))];
  if (dock.win.tab === 'log') {
    return [...rows, el('pre', { class: 'dep-log tall', 'data-log': c.id, tabindex: 0, 'aria-label': 'What it prints' }),
      el('div', { class: 'sv-note dk-foot' }, el('span', { text: 'The last 500 lines.' }), el('button', { type: 'button', class: 'link', 'data-k': 'follow', text: 'Follow it in a tab', onclick: () => boxFollow(c) }))];
  }
  const info = [];
  const add = (label, ...value) => { if (value.some(Boolean)) info.push(el('dt', { text: label }), el('dd', {}, ...value.filter(Boolean))); };
  const use = isUp(c) && d.use[c.id];
  add('Name', el('code', { text: c.name }));
  add('State', boxText(c));
  add('Image', el('code', { text: c.image }));
  add('Uses', use && `CPU ${cpuText(use.cpu)} · ${bytes(use.mem)} of memory`);
  add('Ports', c.portsText);
  add('Compose project', c.project && `${c.project}, service ${c.service}`);
  add('Folder', c.dir && shortPath(c.dir));
  add('Compose files', ...c.files.map((f) => el('span', { text: shortPath(f) })));
  add('Created', c.created && new Date(c.created.slice(0, 19).replace(' ', 'T')).toLocaleString());
  add('Id', el('code', { text: c.id }));
  return [...rows, el('dl', { class: 'sv-info' }, ...info)];
}

function dockPalette() {
  if (!cfg.docker) return [];
  const pid = panelProfile();
  const items = [{ kind: 'panel', label: 'Docker', hint: 'your containers, their logs and compose', search: 'containers compose', keys: keyText('docker'), run: () => openDocker() }];
  const g = !flowStale() && gitRoot() && !dockOf(pid).problem ? mainGroup() : null;
  if (g) {
    const where = `in ${baseName(g.dir)}`;
    const up = g.list.some(isUp);
    items.push({ kind: 'docker', label: 'docker compose up', hint: where, search: 'start containers', run: () => compose(g, 'up', pid) },
      { kind: 'docker', label: 'docker compose up --build', hint: where, search: 'start containers', run: () => compose(g, 'build', pid) });
    if (up) {
      items.push({ kind: 'docker', label: 'docker compose stop', hint: where, search: 'containers', run: () => compose(g, 'stop', pid) },
        { kind: 'docker', label: 'docker compose restart', hint: where, search: 'containers', run: () => compose(g, 'restart', pid) });
    }
  }
  for (const c of dockOf(pid).list || []) {
    items.push({ kind: 'docker', label: c.name, hint: c.status, search: `docker container log ${c.project} ${c.image}`, run: () => openDocker(c.id) });
    if (isUp(c)) items.push({ kind: 'docker', label: `Shell in ${c.name}`, hint: 'docker exec', search: 'container bash sh', run: () => boxShell(c) });
  }
  return items;
}

function setupDocker() {
  $('docker-close').addEventListener('click', closeDocker);
  $('docker-back').addEventListener('click', () => { const id = dock.win.id; dock.win.id = ''; renderDocker(); const row = [...$('docker-body').querySelectorAll('[data-k]')].find((e) => e.dataset.k === 'c:' + id); if (row) row.focus(); });
  $('docker').addEventListener('mousedown', (ev) => { if (ev.target === $('docker')) closeDocker(); });
  setInterval(dockTick, 1000);
}
