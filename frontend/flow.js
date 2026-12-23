// ruben-term · the project bar under the terminals, "Commit with Claude" and the
// Actions window. Loaded before app.js, whose helpers it uses once the app starts.
//
// The bar shows the way your work goes (changes → push → Actions → deploy) for the repo of the
// pane you are in, and one button: the next step.

const flow = {
  ci: new Map(),       // repo (repoKey) → what is known of its Actions, see ciOf()
  seen: new Map(),     // repo → its last status, to notice what changed
  fetch: new Map(),    // repo → when the app last looked for commits to pull, see fetchOf()
  sig: '',             // what the bar shows now: it is drawn again only when this changes
  peekTimer: 0,
  win: { all: false, open: new Map(), sig: '' },   // the Actions window; open: run id → unfolded
};
const REPO_ICON = 'M2.5 4.5v8h11v-6.5h-5.5l-1.5-1.5z';
// one for each step, in the color of how it goes
const STEP_ICON = {
  changes: 'M9 2.5H4v11h8v-8zM9 2.5v3h3M6 9h4M8 7v4',
  remote: 'M4.6 12.5h6.9a2.8 2.8 0 0 0 .3-5.6 4 4 0 0 0-7.7.9 2.4 2.4 0 0 0 .5 4.7z',
  actions: 'M2.5 2.5h4v4h-4zM9.5 9.5h4v4h-4zM4.5 6.5v3a2 2 0 0 0 2 2h3',
  deploy: 'M8.5 10.5l-3-3c1-3.3 3.5-5 8-5 0 4.5-1.7 7-5 8zM5.5 7.5H2.8l1.5-2.5h2.3M8.5 10.5v2.7l2.5-1.5V9.4M2.5 13.5c0-1.8.5-2.8 1.5-2.8s1.3.6 1 1.3-1 1.5-2.5 1.5z',
};
const GIT_ICON = 'M8 1.8L14.2 8 8 14.2 1.8 8zM6.5 5v6M6.5 8.8c0-1.3 3-.8 3-2.6';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

function ciOf(key) {
  // runs: of the branch, newest first · watch: a push whose runs are followed to the end
  if (!flow.ci.has(key)) flow.ci.set(key, { runs: null, all: null, jobs: new Map(), at: 0, busy: false, branch: '', watch: null });
  return flow.ci.get(key);
}

// ───────────────────────── commits to pull ─────────────────────────

function fetchOf(key) {
  // running: the fetch going on now · at: the last try · ok: when it worked · err: why not
  if (!flow.fetch.has(key)) flow.fetch.set(key, { running: null, at: 0, ok: false, err: '' });
  return flow.fetch.get(key);
}

// Fetches now and then while you use the app, so "to pull" is true without asking.
function fetchTick() {
  const st = git.st;
  if (!(cfg.git.fetchEvery > 0) || !document.hasFocus() || !st || !st.repo || !st.branch || !st.upstream || flowStale() || gitDoing()) return;
  const key = repoKey();
  const f = fetchOf(key);
  if (f.running || Date.now() - f.at < cfg.git.fetchEvery * 60000) return;
  f.at = Date.now();
  f.running = api.GitSync(git.pid, st.root, 'autoFetch').then(() => { f.ok = true; f.err = ''; }, (err) => {
    f.ok = false;
    f.err = String(err && err.message ? err.message : err);
  }).then(() => {
    f.running = null;
    f.at = Date.now();
    if (repoKey() === key) refreshGit();
  });
}

// ───────────────────────── the bar ─────────────────────────

// The pane moved to another folder and its status is not here yet.
function flowStale() {
  const p = cur();
  return !!p && (git.pid !== panelProfile() || git.dir !== (p.cwd || ''));
}

// Called with every new status of the repo.
function flowSeen() {
  const st = git.st;
  if (!st || !st.repo) return;
  const key = repoKey();
  const was = flow.seen.get(key);
  const ci = ciOf(key);
  if (was && (was.commit !== st.commit || was.branch !== st.branch)) ci.at = 0;
  if (was && was.branch !== st.branch) ci.runs = null;
  // pushed, from here or by a command in the terminal
  const pushed = was && was.branch === st.branch && was.commit === st.commit && st.upstream && !st.ahead && (was.ahead || !was.upstream);
  if (pushed) { watchPush(git.pid, st); watchDeploy(st); }
  loadMakes(git.pid, st.root);
  loadCompose(git.pid, st.root);
  flow.seen.set(key, { commit: st.commit, branch: st.branch, ahead: st.ahead, upstream: st.upstream });
}

const onDefaultBranch = (st, info) => (info && info.branch ? st.branch === info.branch : /^(main|master|trunk)$/.test(st.branch));

// What the bar shows, as plain values.
function flowModel() {
  const st = git.st;
  const p = cur();
  if (!st || !st.repo) return { repo: false, dir: shortPath((p && p.cwd) || ''), looking: !st && !git.err };
  const info = cfg.git.github ? ghKnown() : null;
  const conflicts = st.files.filter((f) => f.kind === 'conflict').length;
  const m = {
    repo: true, name: baseName(st.root), root: st.root, branch: st.branch || `detached at ${st.commit}`,
    off: !!st.branch && !onDefaultBranch(st, info), doing: gitDoing(),
    files: st.files.length, conflicts, staged: st.files.filter(isStaged).length,
    add: st.files.reduce((n, f) => n + f.add, 0), del: st.files.reduce((n, f) => n + f.del, 0),
    github: !!(info && info.ready), remote: st.hasRemote, upstream: st.upstream, ahead: st.ahead, behind: st.behind, detached: !st.branch,
    fetched: fetchOf(repoKey()).ok, fetchErr: fetchOf(repoKey()).err,
    ci: ciModel(st, info), dep: deployModel(st), ai: aiOn(), run: runModel(), dock: dockModel(),
  };
  m.next = nextStep(m);
  return m;
}

function ciModel(st, info) {
  if (!info || info.problem === 'repo') return null;
  if (!info.ready) return { state: 'off', text: info.problem === 'missing' ? 'Install gh for Actions' : 'Log in for Actions' };
  const ci = ciOf(repoKey());
  const group = ciGroup(ci);
  if (ci.watch && !group.length) return { state: 'run', text: 'Waiting for Actions', pct: 0 };
  if (!ci.runs) return { state: 'idle', text: 'Actions' };
  if (!group.length) return { state: 'idle', text: 'No Actions yet' };
  const state = groupState(group);
  const bad = group.find((r) => runState(r) === 'fail');
  const here = !!st.commit && (group[0].headSha || '').startsWith(st.commit);
  const text = state === 'run' ? group.find(runActive).workflowName : state === 'fail' ? `${bad.workflowName} failed` : state === 'ok' ? 'Actions passed' : 'Actions skipped';
  return { state, text, pct: state === 'run' ? groupProgress(ci, group) : 0, here, bad: bad ? bad.databaseId : 0 };
}

// The one thing to do now.
function nextStep(m) {
  if (m.doing) return { id: 'busy', label: `${GIT_LABEL[m.doing]}…` };
  if (m.conflicts) return m.ai ? { id: 'conflicts', label: 'Fix conflicts with Claude' } : { id: 'changes', label: 'See the conflicts' };
  if (m.files) {
    return m.ai ? { id: 'claude', label: m.staged ? `Commit ${m.staged} staged with Claude` : 'Commit with Claude' } : { id: 'changes', label: 'Commit…' };
  }
  if (m.detached || !m.remote) return null;
  if (!m.upstream) return { id: 'push', label: 'Publish branch' };
  if (m.ahead && m.behind) return { id: 'sync', label: 'Pull and push' };
  if (m.ahead) return { id: 'push', label: `Push ${plural(m.ahead, 'commit')}` };
  if (m.behind) return { id: 'pull', label: `Pull ${plural(m.behind, 'commit')}` };
  if (m.ci && m.ci.state === 'fail' && m.ci.here && m.ai) return { id: 'ci', label: 'Fix it with Claude' };
  if (m.dep && m.dep.state === 'fail' && m.dep.here && m.ai) return { id: 'deploy', label: 'Fix the deploy with Claude' };
  return null;
}
const NEXT_TITLE = {
  pull: 'Bring the new commits of the remote to your branch (git pull)',
  claude: 'Claude writes the message and commits. You can undo it.',
  conflicts: 'Opens Claude in a new tab, asked to solve the conflicts',
  ci: 'Opens Claude in a new tab, asked to read the log and fix it',
  deploy: 'Opens Claude in a new tab, asked to read the build log and fix it',
};
function takeNext(id) {
  if (id === 'claude') claudeCommit();
  else if (id === 'conflicts') askClaudeTab('This repo has merge conflicts. Look at both sides of each one, solve them and tell me what you chose. Do not commit.');
  else if (id === 'ci') fixRun(ciModel(git.st, ghKnown()).bad);
  else if (id === 'deploy') fixDeployHere();
  else if (id === 'changes') showView('git');
  else gitSync(id);
}

function renderFlow() {
  const box = $('flow');
  box.hidden = !cfg.git.bar;
  document.body.classList.toggle('has-flow', !!cfg.git.bar);
  if (box.hidden) return;
  box.classList.toggle('stale', flowStale());
  const m = flowModel();
  const sig = JSON.stringify(m);
  if (sig === flow.sig) return;
  const old = flow.model;
  flow.sig = sig;
  flow.model = m;
  const focused = box.contains(document.activeElement) ? document.activeElement.dataset.k : '';
  if (!m.repo) {
    box.replaceChildren(
      el('span', { class: 'fl-note', text: m.looking ? '' : m.dir ? `${m.dir} is not a git project` : 'This pane is not in a project' }),
      el('span', { class: 'grow' }),
      el('button', { type: 'button', class: 'fl-btn', 'data-k': 'projects', text: 'Open a project', onclick: () => showView('projects') }));
  } else {
    box.replaceChildren(...drawFlow(m));
    // the number moves when files change while you look somewhere else
    if (old && old.root === m.root && (old.files !== m.files || old.add !== m.add || old.del !== m.del) && m.files) {
      box.querySelector('[data-k="changes"]').classList.add('bump');
    }
    if (old && old.root === m.root && old.ci && m.ci && old.ci.state === 'run' && m.ci.state !== 'run') box.querySelector('[data-k="actions"]').classList.add('bump');
    if (old && old.root === m.root && old.dep && m.dep && old.dep.state === 'run' && m.dep.state !== 'run') box.querySelector('[data-k="deploy"]').classList.add('bump');
  }
  fitFlow();
  if (focused) {
    const again = [...box.querySelectorAll('[data-k]')].find((e) => e.dataset.k === focused);
    if (again) again.focus();
  }
  if (!m.repo || !m.files) hidePeek();
  else if ($('peek') && !$('peek').hidden) showPeek();
}

// Shortens the bar, a step at a time, until the way of your work fits.
function fitFlow() {
  const box = $('flow');
  const path = box.querySelector('.fl-path');
  delete box.dataset.fit;
  if (!path) return;
  for (let n = 1; n <= 3 && path.lastChild.getBoundingClientRect().right - path.firstChild.getBoundingClientRect().left > path.clientWidth; n++) box.dataset.fit = n;
}

function station(k, state, title, onclick, ...content) {
  return el('button', { type: 'button', class: 'fl-stop ' + state, 'data-k': k, title, onclick },
    k === 'github' ? svgEl(GITHUB_ICON) : icon(STEP_ICON[k]), ...content);
}

function drawFlow(m) {
  const menuBtn = (run) => (ev) => { if (!$('menu').hidden) closeMenu(); else run(ev.currentTarget); };
  const where = el('div', { class: 'fl-where' },
    el('button', { type: 'button', class: 'fl-name', 'data-k': 'name', title: `${shortPath(m.root)}\nOpen another project`, onclick: () => run('projects') },
      icon(REPO_ICON), el('span', { text: m.name })),
    el('button', {
      type: 'button', class: 'fl-branch' + (m.off ? ' off' : ''), 'data-k': 'branch', 'data-menu': true,
      title: m.off ? `You are on ${m.branch}, not on the main branch. Click to switch.` : 'Switch branch', onclick: menuBtn(branchMenu),
    }, icon(ICON.branch), el('span', { text: m.branch })));

  const changes = station('changes', m.conflicts ? 'fail' : m.files ? 'todo' : 'done', '', () => { hidePeek(); showView(view === 'git' ? '' : 'git'); },
    el('span', { text: m.conflicts ? plural(m.conflicts, 'conflict') : m.files ? plural(m.files, 'change') : 'No changes' }),
    m.add ? el('span', { class: 'fl-add', text: '+' + m.add }) : null,
    m.del ? el('span', { class: 'fl-del', text: '−' + m.del }) : null);
  changes.setAttribute('aria-label', m.files ? `${plural(m.files, 'changed file')}, ${m.add} lines added, ${m.del} deleted. Open them.` : 'No changes. Open the Git window.');
  changes.addEventListener('pointerenter', () => { if (m.files && !windowed()) peekSoon(true); });
  changes.addEventListener('pointerleave', () => peekSoon(false));

  const path = el('div', { class: 'fl-path' }, changes);
  const add = (stop) => path.append(el('i', { class: 'fl-line' }), stop);
  if (m.remote && !m.detached) {
    const both = [m.behind ? `${m.behind} to pull` : '', m.ahead ? `${m.ahead} to push` : ''].filter(Boolean).join(' · ');
    const stop = station(m.github ? 'github' : 'remote', !m.upstream || both ? 'todo' : 'done', '', menuBtn(pushMenu),
      el('span', { text: !m.upstream ? 'Not published' : both || (m.fetched ? 'Up to date' : 'Pushed') }));
    stop.dataset.menu = '';
    const says = () => { stop.title = syncTitle(m); };   // it has a time: written when you look
    says();
    stop.addEventListener('pointerenter', says);
    add(stop);
  }
  if (m.ci) {
    const s = { ok: 'done', off: 'idle', skip: 'idle' }[m.ci.state] || m.ci.state;
    const stop = station('actions', s, `GitHub Actions: ${m.ci.text}\nSee the jobs live`, () => openCI(), el('span', { text: m.ci.text }));
    if (s === 'run') stop.append(el('span', { class: 'fl-pct', text: m.ci.pct + '%' }));
    add(stop);
  }
  if (m.dep) add(deployStation(m.dep));

  const next = el('div', { class: 'fl-next' });
  // behind, but something else is the next step: pulling stays one click away
  if (m.behind && !m.conflicts && !m.doing && !(m.next && (m.next.id === 'pull' || m.next.id === 'sync'))) {
    next.append(el('button', { type: 'button', class: 'btn fl-pull', 'data-k': 'pull', title: `${plural(m.behind, 'new commit')} on ${m.upstream}\n${NEXT_TITLE.pull}`, onclick: () => gitSync('pull') },
      icon(ICON.down), el('span', { text: `Pull ${m.behind}` })));
  }
  if (m.next) {
    const b = el('button', { type: 'button', class: 'btn primary', 'data-k': 'next', title: NEXT_TITLE[m.next.id] || '', disabled: m.next.id === 'busy', onclick: () => takeNext(m.next.id) });
    if (m.next.id === 'busy') b.append(el('span', { class: 'run-st run' }));
    b.append(el('span', { text: m.next.label }));
    next.append(b);
  }
  next.append(el('button', { type: 'button', class: 'btn fl-git', 'data-k': 'more', 'data-menu': true, title: 'Commit, push, pull, branches, tags, GitHub…', onclick: menuBtn(flowMenu) }, icon(GIT_ICON), el('span', { text: 'Git' }), icon(ICON.next)));
  return [where, m.run ? drawRun(m.run) : null, m.dock ? drawDock(m.dock) : null, path, next].filter(Boolean);
}

function syncTitle(m) {
  if (!m.upstream) return 'This branch is only on this computer';
  const f = fetchOf(repoKey());
  const when = ago(new Date(f.at).toISOString());
  const looked = f.err ? `Could not look for new commits: ${f.err}` : f.ok ? `Looked for new commits ${when === 'now' ? 'just now' : when}` : 'As of the last fetch';
  return `${m.github ? 'GitHub: ' : ''}${m.branch} → ${m.upstream}\n${looked}`;
}

function pushMenu(anchor) {
  const page = ghPage('');
  openMenu(anchor, [...syncItems(), ...(page ? [{ line: true }, { label: 'Open on GitHub', run: () => api.OpenURL(page).catch(toast) }] : [])]);
}
function syncItems() {
  const st = git.st;
  return [
    { label: st.upstream ? (st.ahead ? `Push ${plural(st.ahead, 'commit')}` : 'Push') : 'Publish branch', run: () => gitSync('push') },
    { label: st.behind ? `Pull ${plural(st.behind, 'commit')}` : 'Pull', run: () => gitSync('pull') },
    { label: 'Look for new commits (fetch)', run: () => gitSync('fetch') },
  ];
}

// The Git button: what you can do with the repo, and with its page on GitHub.
function flowMenu(anchor) {
  const st = git.st;
  const info = cfg.git.github ? ghKnown() : null;
  const items = [];
  if (st.files.length) {
    if (aiOn()) items.push({ label: 'Commit with Claude', run: () => claudeCommit() }, { label: 'Commit with Claude and push', run: () => claudeCommit({ push: true }) });
    items.push({ label: 'Write the commit message myself', run: () => { showView('git'); setTimeout(() => $('git-msg').focus(), 50); } }, { line: true });
  }
  if (st.hasRemote && st.branch) items.push(...syncItems(), { line: true });
  items.push(
    { label: 'Switch branch, or create one…', run: () => branchMenu($('flow').querySelector('[data-k="more"]') || anchor) },
    { label: 'New tag…', run: () => tagDialog(null) },
    { label: 'Changes and history', run: () => showView('git') },
    { label: 'Files of the project', run: () => showView('files') },
    { line: true });
  if (info && info.ready) {
    items.push({ label: 'Open on GitHub', run: () => api.OpenURL(info.url).catch(toast) }, { label: 'See the GitHub Actions', run: () => openCI() });
    if (st.branch && st.upstream && !onDefaultBranch(st, info)) {
      items.push({ label: 'Open a pull request', run: () => api.OpenURL(`${info.url}/compare/${ghPath(ghBranch(st))}?expand=1`).catch(toast) });
    }
    items.push({ label: 'New release…', run: () => releaseDialog(info) }, { line: true });
  }
  items.push({ label: 'Git settings', run: () => openSettings('git') });
  openMenu(anchor, items);
}
const ghBranch = (st) => st.upstream.slice(st.upstream.indexOf('/') + 1);

// ── the files that changed, while the mouse is on "changes" ──

function peekSoon(show) {
  clearTimeout(flow.peekTimer);
  flow.peekTimer = setTimeout(() => { if (show) showPeek(); else hidePeek(); }, show ? 220 : 180);
}
function hidePeek() { clearTimeout(flow.peekTimer); $('peek').hidden = true; }
function showPeek() {
  const anchor = $('flow').querySelector('[data-k="changes"]');
  const order = gitOrder();
  if (!anchor || !order.length || !$('menu').hidden) { hidePeek(); return; }
  const top = Math.max(1, ...order.map(({ f }) => f.add + f.del));
  const rows = order.slice(0, 9).map(({ f, staged }) => {
    const letter = f.kind === 'conflict' ? '!' : f.kind === 'untracked' ? 'U' : staged ? f.x : f.y;
    const size = Math.max(6, Math.round(((f.add + f.del) / top) * 48));
    const bar = el('span', { class: 'pk-bar' });
    if (f.add + f.del) {
      bar.append(el('i', { class: 'a', style: `width:${Math.round((size * f.add) / (f.add + f.del))}px` }), el('i', { class: 'd', style: `width:${Math.round((size * f.del) / (f.add + f.del))}px` }));
    }
    return el('button', { type: 'button', title: f.path, onclick: () => { hidePeek(); showView('git', { file: f, staged }); } },
      el('span', { class: 'st st-' + (letter === '!' ? 'C' : letter), text: letter }),
      el('span', { class: 'name', text: baseName(f.path) }),
      f.kind === 'untracked' ? el('span', { class: 'pk-n', text: 'new' }) : el('span', { class: 'pk-n', text: `+${f.add} −${f.del}` }), bar);
  });
  if (order.length > 9) rows.push(el('button', { type: 'button', class: 'pk-more', text: `and ${order.length - 9} more`, onclick: () => { hidePeek(); showView('git'); } }));
  const box = $('peek');
  box.replaceChildren(...rows);
  box.hidden = false;
  const r = anchor.getBoundingClientRect();
  box.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - box.offsetWidth - 8))}px`;
}

// ───────────────────────── Claude ─────────────────────────

// Opens Claude in a new tab of the repo with something to do. The text goes in double
// quotes, which every shell takes: keep it free of quotes, $, ` and !.
function askClaudeTab(text, where) {
  const w = where || { pid: git.pid, root: gitRoot() };
  openTab({ profileId: w.pid, cwd: w.root, run: `${toolCommand('claude').command} "${text}"`, label: 'Claude' });
}
function fixRun(id) {
  if (!id) return;
  closeCI();
  askClaudeTab(`The GitHub Actions run ${id} of this repo failed. See why with: gh run view ${id} --log-failed. Find the cause, fix it and tell me what was wrong. Do not commit or push.`);
}

// Claude writes the message and commits: what is staged, or everything when nothing is.
// opts.write: only the message, into the box of the Git window. opts.push: push it too.
async function claudeCommit(opts) {
  opts = opts || {};
  if (flowStale() || !git.st) await refreshGit();
  const st = git.st;
  if (!st || !st.repo) { toast('This folder is not in a git repo.'); return; }
  const where = { pid: git.pid, root: st.root };
  const key = repoKey();
  if (git.doing.has(key)) return;
  if (st.files.some((f) => f.kind === 'conflict')) { toast('Solve the conflicts first.'); return; }
  if (!st.files.length) { toast('Nothing to commit.', true); return; }
  if (!await saveDiff(true)) return;
  setDoing(key, 'claude');
  let res;
  try {
    res = await api.ClaudeCommit(where.pid, where.root, !opts.write, false);
    if (res.secrets.length) {
      const ok = await dialog({
        title: 'Commit these files?', ok: 'Commit them', danger: true, careful: true,
        text: `They may hold passwords or keys, and anyone who can see the repo would see them:\n\n${res.secrets.join('\n')}\n\nTo leave them out for good, add them to .gitignore. Claude does not read them.`,
      });
      if (!ok) return;
      res = await api.ClaudeCommit(where.pid, where.root, !opts.write, true);
    }
  } catch (err) {
    toast(err, false, /not installed/.test(String(err)) ? null : { label: 'Write it myself', run: () => { showView('git'); setTimeout(() => $('git-msg').focus(), 50); } });
    return;
  } finally {
    setDoing(key, '');
    refreshGit(true);
  }
  if (opts.write) {
    git.msgs.set(where.root, res.message);
    if (repoKey() === key) { $('git-msg').value = res.message; fitMessage(); $('git-msg').focus(); }
    return;
  }
  toast(res.message, true, opts.push ? null : {
    label: 'Undo', run: async () => {
      try { await api.GitUndoCommit(where.pid, where.root, res.commit, !res.all); toast('Commit undone. Your changes are still here.', true); } catch (err) { toast(err); }
      refreshGit(true);
    },
  });
  if (opts.push) gitSync('push', { where, asked: true });
}

// ───────────────────────── GitHub Actions ─────────────────────────

// The runs of the last push: the watched one, else the newest.
function ciGroup(ci) {
  const runs = ci.runs || [];
  if (ci.watch) return runs.filter((r) => (r.headSha || '').startsWith(ci.watch.sha));
  return runs.length ? runs.filter((r) => r.headSha === runs[0].headSha) : [];
}
function groupState(group) {
  if (group.some(runActive)) return 'run';
  const all = group.map(runState);
  return all.includes('fail') ? 'fail' : all.includes('ok') ? 'ok' : 'skip';
}
const jobProgress = (j) => {
  if (j.status === 'completed') return 1;
  const steps = j.steps || [];
  return steps.length ? steps.filter((s) => s.status === 'completed').length / steps.length : 0;
};
function groupProgress(ci, group) {
  const parts = group.flatMap((r) => {
    if (!runActive(r)) return [1];
    const jobs = ci.jobs.get(r.databaseId);
    return jobs && jobs.length ? jobs.map(jobProgress) : [0];
  });
  return Math.min(99, Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100));
}

// Follows the runs of a push until they end, even when you go to another project.
function watchPush(pid, st) {
  if (!cfg.git.github || !st.commit || !st.branch) return;
  const ci = ciOf(repoKey(pid, st.root));
  if (ci.watch && ci.watch.sha === st.commit) return;
  ci.watch = { pid, root: st.root, branch: st.branch, sha: st.commit, since: Date.now() };
  ci.at = 0;
  renderFlow();
}

async function pollCI(pid, root, branch) {
  const key = repoKey(pid, root);
  const ci = ciOf(key);
  if (ci.busy) return;
  ci.busy = true;
  ci.at = Date.now();
  const here = () => repoKey() === key;
  try {
    const info = await ghInfo(pid, root, true);
    if (!info.ready) { ci.watch = null; return; }
    const wantAll = !$('ci').hidden && flow.win.all && here();
    const [runs, all] = await Promise.all([api.GhRuns(pid, root, branch), wantAll ? api.GhRuns(pid, root, '') : null]);
    if (here() && !ci.watch && git.st.branch !== branch) { ci.at = 0; return; }   // you switched meanwhile
    if (all) ci.all = all;
    ci.runs = runs || [];
    const group = ciGroup(ci);
    const shown = $('ci').hidden || !here() ? [] : winRuns(ci).filter(isUnfolded);
    const need = [...new Set([...group, ...shown])].filter((r) => {
      const had = ci.jobs.get(r.databaseId);
      return runActive(r) || !had || had.some((j) => j.status !== 'completed');
    });
    await Promise.allSettled(need.map((r) => api.GhJobs(pid, root, r.databaseId).then((j) => ci.jobs.set(r.databaseId, j))));
    const w = ci.watch;
    if (w && group.length && !group.some(runActive)) {
      ci.watch = null;
      const s = groupState(group);
      const name = baseName(root);
      if (s === 'ok') toast(`Actions passed in ${name}`, true);
      if (s === 'fail') toast(`Actions failed in ${name}`, false, here() && $('ci').hidden ? { label: 'See why', run: () => openCI() } : null);
    } else if (w && !group.length && Date.now() - w.since > 60000) ci.watch = null;   // no workflow for this push
  } catch (err) {
    if (!ci.runs) ci.runs = [];
    if (!$('ci').hidden && here()) toast(err);
  } finally {
    ci.busy = false;
    if (here()) { renderFlow(); renderCI(); }
  }
}

// Every 5 seconds while something runs, every minute otherwise.
function flowTick() {
  if (!cfg.git.github) return;
  const now = Date.now();
  const key = repoKey();
  for (const [k, ci] of flow.ci) {
    const w = ci.watch;
    if (w && k !== key && now - ci.at > 10000) pollCI(w.pid, w.root, w.branch);
  }
  const st = git.st;
  if (!st || !st.repo || !(cfg.git.bar || !$('ci').hidden)) return;
  const ci = ciOf(key);
  const live = ci.watch || (ci.runs || []).some(runActive) || (!$('ci').hidden && flow.win.all && (ci.all || []).some(runActive));
  if (!ci.watch && !document.hasFocus()) return;
  if (now - ci.at > (live ? 5000 : 60000)) pollCI(git.pid, st.root, ci.watch ? ci.watch.branch : st.branch);
}

// ── the Actions window ──

const winRuns = (ci) => (flow.win.all ? ci.all : ci.runs) || [];
// Unfolded: what you chose, else the runs of the last push.
function isUnfolded(r) {
  const chosen = flow.win.open.get(r.databaseId);
  if (chosen !== undefined) return chosen;
  const ci = ciOf(repoKey());
  return flow.win.all ? runActive(r) || r === winRuns(ci)[0] : ciGroup(ci).includes(r);
}

function openCI() {
  if (!gitRoot()) { toast('This folder is not in a git repo.'); return; }
  hidePeek();
  closeMenu();
  flow.win.sig = '';
  $('ci').hidden = false;
  renderCI();
  reloadCI();
  $('ci-close').focus();
}
function closeCI() {
  if ($('ci').hidden) return;
  $('ci').hidden = true;
  if (cur()) cur().term.focus();
}
function reloadCI() {
  const ci = ciOf(repoKey());
  ci.at = 0;
  if (gitRoot()) pollCI(git.pid, gitRoot(), ci.watch ? ci.watch.branch : git.st.branch);
}
async function ciAction(r, op) {
  try {
    await api.GhRunAction(git.pid, gitRoot(), r.databaseId, op);
    toast(op === 'cancel' ? 'Cancelling the run' : 'Started again', true);
  } catch (err) { toast(err); return; }
  setTimeout(reloadCI, 1500);
}

function renderCI() {
  if ($('ci').hidden) return;
  if (!gitRoot()) { closeCI(); return; }
  const ci = ciOf(repoKey());
  const info = ghKnown();
  const runs = winRuns(ci).slice(0, 12);
  const loaded = flow.win.all ? ci.all : ci.runs;
  const sig = JSON.stringify([repoKey(), git.st.branch, flow.win.all, !!loaded, info, !!ci.watch, aiOn(), runs.map((r) => [r, isUnfolded(r), ci.jobs.get(r.databaseId)])]);
  if (sig === flow.win.sig) return;
  flow.win.sig = sig;
  $('ci-title').textContent = `Actions · ${baseName(gitRoot())}`;
  $('ci-scope').replaceChildren(...[[false, git.st.branch || 'This commit'], [true, 'All branches']].map(([all, text]) => el('button', {
    type: 'button', 'aria-pressed': String(flow.win.all === all), text, onclick: () => { flow.win.all = all; renderCI(); reloadCI(); },
  })));
  $('ci-github').hidden = !(info && info.ready);
  const body = $('ci-body');
  if (info && !info.ready) { body.replaceChildren(ghNote(info)); return; }
  if (!loaded || (ci.watch && !flow.win.all && !ciGroup(ci).length)) {
    body.replaceChildren(el('div', { class: 'ci-empty' }, el('span', { class: 'run-st run' }), el('span', { text: ci.watch ? 'Pushed. Waiting for GitHub to start the Actions…' : 'Looking…' })));
    return;
  }
  if (!runs.length) {
    body.replaceChildren(el('div', { class: 'ci-empty' }, el('span', { text: flow.win.all ? 'This repo has no Actions runs yet.' : `No Actions runs on ${git.st.branch || 'this commit'} yet.` })));
    return;
  }
  const focused = body.contains(document.activeElement) ? document.activeElement.closest('[data-k]')?.dataset.k : '';
  body.replaceChildren(...runs.map((r) => runCard(r, ci.jobs.get(r.databaseId))));
  if (focused) { const again = [...body.querySelectorAll('[data-k]')].find((e) => e.dataset.k === focused); if (again) again.focus(); }
  tickCI();
}

function runCard(r, jobs) {
  const id = r.databaseId;
  const state = runState(r);
  const open = isUnfolded(r);
  const acts = [];
  const latest = flow.win.all || ciGroup(ciOf(repoKey())).includes(r);
  if (state === 'fail' && latest && aiOn()) acts.push(el('button', { type: 'button', class: 'btn small primary', text: 'Fix it with Claude', title: NEXT_TITLE.ci, onclick: () => fixRun(id) }));
  if (runActive(r)) acts.push(el('button', { type: 'button', class: 'btn small', text: 'Cancel', onclick: (ev) => armed2(ev, () => ciAction(r, 'cancel')) }));
  else acts.push(el('button', { type: 'button', class: 'btn small', text: state === 'fail' ? 'Run failed jobs again' : 'Run again', onclick: () => ciAction(r, state === 'fail' ? 'rerunFailed' : 'rerun') }));
  acts.push(gitAct(ICON.open, 'Open on GitHub', () => api.OpenURL(r.url).catch(toast)));
  return el('section', { class: 'ci-run ' + state },
    el('div', { class: 'ci-head' },
      el('button', {
        type: 'button', class: 'ci-main', 'data-k': 'run:' + id, 'aria-expanded': String(open),
        onclick: () => { flow.win.open.set(id, !open); renderCI(); if (!open && !jobs) reloadCI(); },
      }, runDot(r), el('span', { class: 'ci-name', text: r.displayTitle }), el('span', { class: 'ci-sub', text: `${r.workflowName} · ${r.headBranch} · ${ago(r.createdAt)}` })),
      el('div', { class: 'ci-acts' }, ...acts)),
    open ? el('div', { class: 'ci-jobs' }, ...(!jobs ? [el('div', { class: 'ci-sub', text: 'Looking…' })] : jobs.map(jobRow))) : null);
}

function jobRow(j) {
  const s = runState(j);
  const steps = j.steps || [];
  const now = steps.find((x) => x.status === 'in_progress');
  const bad = steps.find((x) => x.status === 'completed' && runState(x) === 'fail');
  const says = bad ? `Failed at: ${bad.name}` : now ? now.name : s === 'wait' ? 'Waiting for a machine' : '';
  const time = el('span', { class: 'ci-time', text: jobTime(j) });
  if (s === 'run' && j.startedAt) time.dataset.since = j.startedAt;
  return el('button', { type: 'button', class: 'ci-job ' + s, 'data-k': 'job:' + j.url, title: `${j.name}\nOpen the log on GitHub`, onclick: () => api.OpenURL(j.url).catch(toast) },
    runDot(j), el('span', { class: 'ci-name', text: j.name }), el('span', { class: 'ci-step', text: says }), time,
    // one piece per step, so you see how far it is
    el('span', { class: 'ci-track' }, ...(steps.length ? steps : [j]).map((x) => el('i', { class: runState(x), title: x.name }))));
}

// The clocks of the jobs that run, without drawing the window again.
function tickCI() {
  if ($('ci').hidden) return;
  for (const t of $('ci-body').querySelectorAll('[data-since]')) t.textContent = jobTime({ startedAt: t.dataset.since });
}

// Why there are no Actions, and what to do about it.
function ghNote(info) {
  const again = el('button', { type: 'button', class: 'btn small', text: 'Check again', onclick: async () => { await ghInfo(git.pid, gitRoot(), 'now'); reloadCI(); renderCI(); renderFlow(); } });
  const line = (text, label, run) => el('div', { class: 'ci-empty col' }, el('span', { text }),
    el('div', { class: 'ci-acts' }, label ? el('button', { type: 'button', class: 'btn small primary', text: label, onclick: run }) : null, again));
  if (info.problem === 'missing') return line('The Actions come from the GitHub CLI (gh), which is not installed here.', 'How to install it', () => api.OpenURL('https://cli.github.com').catch(toast));
  if (info.problem === 'auth') return line('Log in to GitHub once to see the Actions here.', 'Log in', () => { closeCI(); openTab({ profileId: git.pid, cwd: gitRoot(), run: 'gh auth login' }); });
  return line('This repo is not on GitHub, or gh cannot reach it.');
}

function setupFlow() {
  $('peek').addEventListener('pointerenter', () => clearTimeout(flow.peekTimer));
  $('peek').addEventListener('pointerleave', () => peekSoon(false));
  $('ci-close').addEventListener('click', closeCI);
  $('ci-github').addEventListener('click', () => { const i = ghKnown(); if (i && i.ready) api.OpenURL(i.url + '/actions').catch(toast); });
  $('ci').addEventListener('mousedown', (ev) => { if (ev.target === $('ci')) closeCI(); });
  window.addEventListener('resize', fitFlow);
  setInterval(flowTick, 1500);
  setInterval(fetchTick, 1500);
  setInterval(tickCI, 1000);
  renderFlow();
}
