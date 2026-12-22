// ruben-term · the Run button of the project bar: the make targets of the repo you are
// in, run in the background. Loaded before app.js, whose helpers it uses once the app
// starts.
//
// A job is a target that was started. It has a real terminal, in a tab that is not in
// the tab bar: the drawer shows it, and "Open in a tab" puts it there for good.

const jobs = new Map();    // jobKey → { key, pid, root, target, state, at, ended, seen, stopAsked, moved, tab, pane }
const makes = new Map();   // repo (repoKey) → { list, at, busy }
let drawerJob = null;      // the job the drawer shows; null: it is closed

// The target of the big button: the first of these that the project has.
const MAIN_TARGETS = ['dev', 'start', 'serve', 'up', 'run'];
// These ask first. Their terminal opens too: they are the ones that ask questions.
const RISKY_TARGET = /release|deploy|publish|push|clean|uninstall|destroy|reset|drop|prune|purge|migrat|^db[-_:]/i;

const jobKey = (pid, root, t) => [pid, root, t.file, t.name].join('\n');
// The jobs of docker.js are docker compose commands, not make targets.
const makeLine = (t) => t.compose ? t.name : `make ${t.file ? `-f ${t.file} ` : ''}${t.name}`;
const jobPanes = () => [...jobs.values()].filter((j) => !j.moved).map((j) => j.pane);
const jobsHere = () => [...jobs.values()].filter((j) => j.pid === git.pid && j.root === gitRoot());
const targetsHere = () => (gitRoot() && makes.get(repoKey()) || { list: [] }).list;
const mainTarget = () => MAIN_TARGETS.map((n) => targetsHere().find((t) => t.name === n)).find(Boolean) || null;
const isLive = (j) => j.state === 'run';

function tookText(j) {
  const s = Math.round((j.ended - j.at) / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

// Reads the makefiles again when what is known is old.
async function loadMakes(pid, root) {
  const key = repoKey(pid, root);
  if (!makes.has(key)) makes.set(key, { list: [], at: 0, busy: false });
  const m = makes.get(key);
  if (m.busy || Date.now() - m.at < 20000) return;
  m.busy = true;
  try { m.list = (await api.MakeTargets(pid, root)) || []; } catch (_) { /* keep what was known */ }
  m.at = Date.now();
  m.busy = false;
  if (repoKey() === key) renderFlow();
}

// ───────────────────────── jobs ─────────────────────────

function startJob(pid, root, target, show) {
  const key = jobKey(pid, root, target);
  const old = jobs.get(key);
  if (old && isLive(old)) { showJob(old); return; }
  const reopen = show || (old && drawerJob === old);
  if (old) dropJob(old);
  const command = makeLine(target);
  const tab = makeTab({});
  const pane = makePane(tab, { profileId: pid, cwd: root, label: command });
  const job = { key, pid, root, target, state: 'run', at: Date.now(), ended: 0, seen: false, stopAsked: 0, moved: false, tab, pane };
  pane.job = job;
  jobs.set(key, job);
  tab.view.append(pane.el);
  tab.focused = pane;
  $('runs').append(tab.view);        // laid out also while the drawer is closed: it has a size
  startPane(pane, { cwd: root, run: command });
  if (reopen) showJob(job);
  renderFlow();
}

// Asks first when the name of the target says it can break something.
async function runTarget(pid, root, target) {
  const old = jobs.get(jobKey(pid, root, target));
  if (old && isLive(old)) { showJob(old); return; }
  const risky = RISKY_TARGET.test(target.name);
  if (risky) {
    const ok = await dialog({
      title: `Run ${makeLine(target)}?`, ok: 'Run it', careful: true,
      text: `In ${shortPath(root)}${target.help ? `\n${target.help}` : ''}`,
    });
    if (!ok) return;
  }
  startJob(pid, root, target, risky);
}

// Ctrl+C, like in a terminal. When that is not enough, a second time closes its terminal.
function stopJob(job) {
  if (!isLive(job)) return;
  const id = job.pane.id;
  if (!id) { dropJob(job); renderFlow(); return; }        // it had not started yet
  if (job.stopAsked && Date.now() - job.stopAsked > 1500) { job.stopAsked = Date.now(); api.CloseSession(id); return; }
  if (job.stopAsked) return;
  job.stopAsked = Date.now();
  api.Write(id, '\x03');
  setTimeout(() => {
    if (!isLive(job) || job.pane.id !== id) return;
    toast(`${makeLine(job.target)} is still running`, false, { label: 'Force stop', run: () => stopJob(job) });
  }, 5000);
  renderFlow();
  renderDrawer();
}

// Its terminal ended (sessionEnded), or could not start.
function jobEnded(pane, code) {
  const job = pane.job;
  if (!isLive(job)) return;
  job.ended = Date.now();
  // Ctrl+C typed in its terminal counts as stopping it too
  job.state = job.stopAsked && job.ended - job.stopAsked < 15000 ? 'stopped' : code === 0 ? 'ok' : 'fail';
  const said = { ok: 'finished', fail: `failed (code ${code})`, stopped: 'stopped' }[job.state];
  pane.term.write(`\r\n\x1b[2m── ${said} · ${tookText(job)}${job.moved ? ' · press a key to close' : ''} ──\x1b[0m\r\n`);
  if (job.moved) { pane.dead = true; pane.running = ''; }
  if (drawerJob === job || (job.moved && job.tab === activeTab)) job.seen = true;
  else if (job.state !== 'stopped') {
    toast(`${makeLine(job.target)} ${job.state === 'ok' ? 'finished' : 'failed'} in ${baseName(job.root)} · ${tookText(job)}`, job.state === 'ok', { label: 'See the output', run: () => showJob(job) });
  }
  renderFlow();
  renderDrawer();
  gitSoon(true);
  if (job.target.compose) composeEnded(job);
}

// Its pane closed with its tab.
function forgetJob(job) {
  if (jobs.get(job.key) === job) jobs.delete(job.key);
  job.pane.job = null;
  renderFlow();
}

function dropJob(job) {
  if (drawerJob === job) closeDrawer();
  forgetJob(job);
  if (job.moved) return;             // the tab is yours now
  const p = job.pane;
  p.gone = true;
  if (p.id) { bySession.delete(p.id); api.CloseSession(p.id); }
  resizes.unobserve(p.el);
  p.term.dispose();
  job.tab.view.remove();
}

// ───────────────────────── the drawer ─────────────────────────

function showJob(job) {
  if (jobs.get(job.key) !== job) return;    // from an old message
  job.seen = true;
  if (job.moved) { activate(job.tab); renderFlow(); return; }
  closeMenu();
  drawerJob = job;
  for (const j of jobs.values()) if (!j.moved) j.tab.view.classList.toggle('active', j === job);
  $('drawer').classList.add('open');
  renderDrawer();
  renderFlow();
  job.pane.term.focus();
}

function closeDrawer() {
  if (!drawerJob) return;
  drawerJob = null;
  $('drawer').classList.remove('open');
  if (cur()) cur().term.focus();
}

function moveToTab(job) {
  closeDrawer();
  job.moved = true;
  if (!isLive(job)) {
    job.pane.dead = true;
    job.pane.running = '';
    job.pane.term.write('\x1b[2mpress a key to close\x1b[0m');
  }
  job.tab.view.classList.remove('active');
  addTab(job.tab);
  activate(job.tab);
}

const JOB_DOT = { run: 'run', ok: 'ok', fail: 'fail', stopped: 'skip' };
function renderDrawer() {
  const job = drawerJob;
  if (!job) return;
  const live = isLive(job);
  const text = live ? (job.stopAsked ? 'stopping…' : 'running') : `${{ ok: 'finished', fail: 'failed', stopped: 'stopped' }[job.state]} · ${tookText(job)}`;
  $('drawer-head').replaceChildren(
    el('span', { class: 'job-dot ' + JOB_DOT[job.state] }),
    el('span', { class: 'name', text: makeLine(job.target) }),
    el('span', { class: 'sub', text: `${baseName(job.root)} · ${text}` }),
    el('span', { class: 'grow' }),
    live ? el('button', { type: 'button', class: 'btn small', text: job.stopAsked ? 'Force stop' : 'Stop', onclick: () => { stopJob(job); if (drawerJob) job.pane.term.focus(); } })
      : el('button', { type: 'button', class: 'btn small', text: 'Run again', onclick: () => runTarget(job.pid, job.root, job.target) }),
    el('button', { type: 'button', class: 'btn small', text: 'Open in a tab', onclick: () => moveToTab(job) }),
    el('button', { type: 'button', class: 'icon-btn', title: 'Hide (Esc). It keeps running.', 'aria-label': 'Hide the output', onclick: closeDrawer }, icon(ICON.x)));
}

// Keys in the terminal of the drawer. True: it was for the drawer or the app.
function drawerKey(p, ev) {
  if (ev.key === 'Escape' && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && !ev.metaKey && p.term.buffer.active.type !== 'alternate') {
    closeDrawer();                   // a full-screen program keeps its Esc
    return true;
  }
  const action = shortcut(ev);
  if (!action) return false;
  if (action === 'copy') copySelection(p);
  else if (action === 'paste') paste(p);
  else if (action === 'close') closeDrawer();
  else {
    // the others are about the panes below
    if (!/^(zoom(In|Out|Reset)|runMain|runOutput)$/.test(action)) closeDrawer();
    run(action);
  }
  return true;
}

// ───────────────────────── the button ─────────────────────────

// What the bar shows of it, as plain values.
function runModel() {
  const mine = jobsHere().filter((j) => !j.target.compose).sort((a, b) => b.at - a.at);
  const live = mine.filter(isLive);
  const main = mainTarget();
  if (live.length) return { state: 'run', key: live[0].key, name: live[0].target.name, more: live.length - 1, stopping: !!live[0].stopAsked };
  if (mine[0] && mine[0].state === 'fail' && !mine[0].seen) return { state: 'fail', key: mine[0].key, name: mine[0].target.name };
  return targetsHere().length ? { state: 'idle', name: main ? main.name : '' } : null;
}

function drawRun(m) {
  const job = jobs.get(m.key);
  const openList = (ev) => { if (!$('menu').hidden) closeMenu(); else runMenu(ev.currentTarget); };
  const small = (k, path, title, onclick) => el('button', { type: 'button', class: 'fl-act', 'data-k': k, title, 'aria-label': title, onclick }, icon(path));
  const tip = (text, action) => { const k = keyText(action); return k ? `${text} (${k})` : text; };
  const box = el('div', { class: 'fl-run ' + m.state });
  if (m.state === 'run') {
    box.append(
      el('button', { type: 'button', class: 'fl-job', 'data-k': 'run', title: tip('See the output', 'runOutput'), onclick: () => (drawerJob === job ? closeDrawer() : showJob(job)) },
        el('span', { class: 'job-dot run' }), el('span', { text: m.stopping ? `Stopping ${m.name}…` : m.name }), m.more ? el('span', { class: 'fl-pct', text: '+' + m.more }) : null),
      small('runact', ICON.stop, m.stopping ? `Force ${m.name} to stop` : `Stop ${m.name}`, () => stopJob(job)));
  } else if (m.state === 'fail') {
    box.append(
      el('button', { type: 'button', class: 'fl-job', 'data-k': 'run', title: 'See the output', onclick: () => showJob(job) }, el('span', { class: 'job-dot fail' }), el('span', { text: `${m.name} failed` })),
      small('runact', 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v2.6h-2.6', `Run ${m.name} again`, () => runTarget(job.pid, job.root, job.target)));
  } else if (m.name) {
    box.append(el('button', { type: 'button', class: 'fl-job', 'data-k': 'run', title: tip(`make ${m.name}, in the background`, 'runMain'), onclick: () => runMain() }, icon(ICON.play), el('span', { text: m.name })));
  } else {
    box.append(el('button', { type: 'button', class: 'fl-job', 'data-k': 'run', 'data-menu': true, title: 'What make can do here', onclick: openList }, icon(ICON.play), el('span', { text: 'make' })));
  }
  const more = small('runmenu', ICON.next, 'Every make target', openList);
  more.dataset.menu = '';
  box.append(more);
  return box;
}

function runMenu(anchor) {
  const pid = git.pid;
  const root = gitRoot();
  const items = jobsHere().filter(isLive).map((j) => ({ label: `Stop ${j.target.name}`, run: () => stopJob(j) }));
  let file = '';
  for (const t of targetsHere()) {
    if (t.file !== file || (!file && t === targetsHere()[0] && items.length)) items.push({ title: t.file || 'Makefile' });
    file = t.file;
    const j = jobs.get(jobKey(pid, root, t));
    items.push({ label: t.name, hint: t.help, dot: j ? JOB_DOT[j.state] : 'none', run: () => runTarget(pid, root, t) });
    if (j && !isLive(j)) items.push({ label: `Last output of ${t.name}`, dot: 'none', faint: true, run: () => showJob(j) });
  }
  const others = [...jobs.values()].filter((j) => isLive(j) && !jobsHere().includes(j));
  if (others.length) items.push({ title: 'Running in other projects' });
  for (const j of others) items.push({ label: j.target.name, hint: baseName(j.root), dot: 'run', run: () => showJob(j) });
  if (items.length) openMenu(anchor, items);
}

// The shortcut and the big button: starts the main target, or stops it.
function runMain() {
  const t = flowStale() ? null : mainTarget();
  if (!t) { toast('No make target called ' + MAIN_TARGETS.join(', ') + ' in this project.'); return; }
  const j = jobs.get(jobKey(git.pid, gitRoot(), t));
  if (j && isLive(j)) stopJob(j); else runTarget(git.pid, gitRoot(), t);
}

// The output of what runs here, or of the last thing that ran.
function toggleOutput() {
  if (drawerJob) { closeDrawer(); return; }
  const last = (list) => list.sort((a, b) => isLive(b) - isLive(a) || b.at - a.at)[0];
  const j = last(jobsHere()) || last([...jobs.values()]);
  if (j) showJob(j); else toast('Nothing has run yet.', true);
}

function runPalette() {
  const items = [];
  for (const j of jobs.values()) {
    if (!isLive(j)) continue;
    const where = baseName(j.root);
    items.push({ kind: 'running', label: `Stop ${makeLine(j.target)}`, hint: where, run: () => stopJob(j) },
      { kind: 'running', label: `Output of ${makeLine(j.target)}`, hint: where, run: () => showJob(j) });
  }
  if (flowStale() || !gitRoot()) return items;
  const pid = git.pid;
  const root = gitRoot();
  const main = mainTarget();
  for (const t of targetsHere()) {
    const j = jobs.get(jobKey(pid, root, t));
    if (j && isLive(j)) continue;
    items.push({ kind: 'make', label: makeLine(t), hint: t.help || `in ${baseName(root)}`, search: 'run target makefile', keys: t === main ? keyText('runMain') : '', run: () => runTarget(pid, root, t) });
  }
  return items;
}
