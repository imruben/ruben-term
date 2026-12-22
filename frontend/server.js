// ruben-term · the first page of the Server window: the machine, and every project of
// Dokploy with what it uses. The window itself is in deploy.js.

const srv = { data: null, at: 0, busy: false, err: '', health: null, healthAt: 0, healthBusy: false, healthErr: '' };
const DB_NAME = { postgres: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB', mongo: 'MongoDB', redis: 'Redis', libsql: 'libSQL' };
const kindName = (s) => DB_NAME[s.kind] || (s.kind === 'compose' ? 'Compose' : '');

function showServer() {
  envx = null;
  Object.assign(dep.win, { all: true, id: '', tab: 'deploys', sig: '' });
  if (Date.now() - dep.at > 5000) loadServices();
  renderDeploys();
  $('deploys-body').scrollTop = 0;
  serverTick();
}

// While the window shows them: the containers every 15 seconds, and the machine too.
function serverTick() {
  if ($('deploys').hidden || !depOn()) return;
  const now = Date.now();
  const gen = dep.gen;
  if ((dep.win.all || dep.win.tab === 'info') && !srv.busy && now - srv.at > 15000) {
    srv.busy = true;
    srv.at = now;
    api.DokployServer().then((d) => { if (gen === dep.gen) { srv.data = d; srv.err = ''; } }, (err) => { if (gen === dep.gen) srv.err = errText(err); })
      .then(() => { srv.busy = false; renderDeploys(); });
  }
  if (dep.win.all && cfg.deploys.ssh && !srv.healthBusy && now - srv.healthAt > 15000) {
    srv.healthBusy = true;
    srv.healthAt = now;
    api.ServerHealth().then((h) => { if (gen === dep.gen) { srv.health = h; srv.healthErr = ''; } }, (err) => { if (gen === dep.gen) { srv.healthErr = errText(err); srv.healthAt = Date.now() + 30000; } })
      .then(() => { srv.healthBusy = false; renderDeploys(); });
  }
}

// ── what a service uses ──

const isOf = (c, s) => !!s.app && (c.name === s.app || c.name.startsWith(s.app + '.') || c.name.startsWith(s.app + '-'));
const containersOf = (s) => (srv.data ? srv.data.containers.filter((c) => isOf(c, s)) : []);

// run, fail, down (it should be on and nothing runs), off, new (never deployed), ok
function serviceState(s) {
  if (depBuilt(s) && depRunning(s.deploys[0])) return 'run';
  if (s.status === 'error') return 'fail';
  if (depBuilt(s) && !s.deploys.length) return 'new';
  if (s.status === 'idle') return 'off';
  if (srv.data && !s.remote && !containersOf(s).some((c) => c.state === 'running')) return 'down';
  return 'ok';
}
const STATE_TEXT = { run: 'Deploying', fail: 'Last deploy failed', down: 'Not running', off: 'Stopped', new: 'Not deployed', ok: 'Running' };
const STATE_ORDER = ['down', 'fail', 'run', 'ok', 'off', 'new'];

function bytes(n) {
  if (!(n > 0)) return '0 MB';
  const gb = n / 2 ** 30;
  return gb >= 1 ? `${gb.toFixed(gb < 10 ? 1 : 0)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`;
}
const cpuText = (n) => (n < 0.1 ? '0%' : `${n.toFixed(n < 10 ? 1 : 0)}%`);
function usage(s) {
  const list = containersOf(s).filter((c) => c.measured);
  return list.length ? { cpu: list.reduce((a, c) => a + c.cpu, 0), mem: list.reduce((a, c) => a + c.mem, 0) } : null;
}

// ── drawing ──

const serverSig = () => JSON.stringify(['all', dep.list, dep.err, srv.data, srv.err, srv.health, srv.healthErr, cfg.deploys.ssh]);

// value out of 100 · warn, bad: from where it is a problem, said with words too
function tile(label, value, sub, pct, warn, bad, says) {
  const level = pct === null ? '' : pct >= bad ? 'bad' : pct >= warn ? 'warn' : '';
  return el('div', { class: 'sv-tile ' + level },
    el('span', { class: 'sv-label', text: label }),
    el('span', { class: 'sv-value', text: value }),
    pct === null ? null : el('span', { class: 'sv-meter', role: 'meter', 'aria-label': label, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(pct) },
      el('i', { style: `width:${Math.min(100, Math.max(1, pct))}%` })),
    el('span', { class: 'sv-sub', text: level ? `⚠ ${says} · ${sub}` : sub }));
}

function healthRows() {
  const h = srv.health;
  const note = (text, label, run) => el('div', { class: 'sv-note' }, el('span', { text }), label ? el('button', { type: 'button', class: 'btn small', text: label, onclick: run }) : null);
  if (!cfg.deploys.ssh) return [note('To see the CPU, memory and disk here, say in which of your ssh servers Dokploy runs.', 'Choose it', async () => { await closeDeploys(); openSettings('servers'); })];
  if (!h) return [note(srv.healthErr ? `Could not look at the server: ${srv.healthErr}` : 'Looking at the server…')];
  const days = Math.floor(h.uptime / 86400);
  const mem = (h.memUsed / h.memTotal) * 100;
  const disk = (h.diskUsed / h.diskTotal) * 100;
  const rows = [el('div', { class: 'sv-tiles' },
    tile('CPU', `${Math.round(h.cpu)}%`, `${plural(h.cores, 'core')}, load ${h.load}`, h.cpu, 85, 95, 'Busy'),
    tile('Memory', `${Math.round(mem)}%`, `${bytes(h.memUsed)} of ${bytes(h.memTotal)}`, mem, 85, 95, 'Almost full'),
    tile('Disk', `${Math.round(disk)}%`, `${bytes(h.diskTotal - h.diskUsed)} free of ${bytes(h.diskTotal)}`, disk, 80, 90, 'Filling up'),
    tile('On for', days ? plural(days, 'day') : `${Math.floor(h.uptime / 3600)} h`, h.os, null, 0, 0, ''))];
  if (srv.healthErr) rows.push(note(`Could not look again: ${srv.healthErr}`));
  if (h.reboot) rows.push(note('The server has an update that waits for a restart.'));
  return rows;
}

function serverRows() {
  const rows = healthRows();
  if (dep.err || srv.err) rows.push(el('div', { class: 'dep-err', text: `Could not look for news: ${dep.err || srv.err}` }));
  const rank = (s) => STATE_ORDER.indexOf(serviceState(s));
  const groups = new Map();
  for (const s of [...dep.list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))) {
    const name = s.env && s.env !== 'production' ? `${s.project} · ${s.env}` : s.project || 'Services';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(s);
  }
  for (const [name, list] of groups) {
    rows.push(el('section', { class: 'sv-group' }, el('h2', {}, el('span', { text: name }), el('span', { class: 'sv-cols', 'aria-hidden': 'true' }, el('span', { text: 'CPU' }), el('span', { text: 'Memory' }), el('span', { text: 'Last deploy' }))), ...list.map(serviceRow)));
  }
  if (!dep.list.length) rows.push(el('div', { class: 'ci-empty', text: 'Dokploy has no services yet.' }));
  const disk = srv.data ? srv.data.disk.filter((d) => d.sizeBytes > 2 ** 26) : [];
  if (disk.length) {
    rows.push(el('div', { class: 'sv-foot', text: `Docker uses ${bytes(disk.reduce((a, d) => a + d.sizeBytes, 0))} of the disk: ${disk.map((d) => `${d.type.toLowerCase()} ${bytes(d.sizeBytes)}`).join(', ')}` }));
  }
  return rows;
}

function serviceRow(s) {
  const state = serviceState(s);
  const use = usage(s);
  const d = s.deploys[0];
  const dot = { run: { status: 'in_progress' }, ok: { status: 'completed', conclusion: 'success' }, fail: { status: 'completed', conclusion: 'failure' }, down: { status: 'completed', conclusion: 'failure' } }[state] || { status: 'completed', conclusion: 'skipped' };
  const mark = runDot(dot);
  mark.title = STATE_TEXT[state];
  return el('div', { class: 'sv-row ' + state },
    el('button', { type: 'button', class: 'sv-main', 'data-k': 'sv:' + s.id, title: `${STATE_TEXT[state]}\nOpen ${s.name}`, onclick: () => showService(s.id) },
      mark,
      el('span', { class: 'sv-name' }, el('b', { text: s.name }), el('span', { class: 'ci-sub', text: [state === 'ok' ? '' : STATE_TEXT[state], kindName(s)].filter(Boolean).join(' · ') })),
      el('span', { class: 'sv-num', text: use ? cpuText(use.cpu) : '' }),
      el('span', { class: 'sv-num', text: use ? bytes(use.mem) : '' }),
      el('span', { class: 'sv-when', title: d ? d.title : false, text: d ? ago(d.createdAt) : '' })),
    s.urls[0] ? gitAct(ICON.open, `Open ${s.urls[0]}`, () => api.OpenURL(s.urls[0]).catch(toast)) : el('span', { class: 'sv-gap' }));
}

// ── the Info tab ──

function infoRows(s) {
  const rows = [];
  const add = (label, ...value) => { if (value.some(Boolean)) rows.push(el('dt', { text: label }), el('dd', {}, ...value.filter(Boolean))); };
  add('State', STATE_TEXT[serviceState(s)]);
  add('Address', ...s.urls.map((u) => el('button', { type: 'button', class: 'link', text: u, onclick: () => api.OpenURL(u).catch(toast) })));
  add('Repo', s.repo && `${s.repo}, branch ${s.branch}`);
  if (s.repo) add('Deploys by itself', s.auto ? (s.filtered ? 'On a push that changes some files' : 'On every push') : 'No');
  add('Built with', s.build);
  add('Image', s.image);
  if (!depBuilt(s)) {
    add('From the internet', s.port ? `Open on port ${s.port}` : 'Closed: only the other services reach it');
    add('Backups', s.backups ? plural(s.backups, 'planned backup') : '⚠ None planned in Dokploy');
  }
  add('Name in Docker', s.app && el('code', { text: s.app }));
  add('Created', s.created && new Date(s.created).toLocaleDateString());
  const list = containersOf(s);
  add('Containers', ...(s.remote ? ['On another server'] : !srv.data ? [srv.err || 'Looking…'] : !list.length ? ['None'] : list.map((c) => el('div', { class: 'sv-box' },
    el('span', { text: c.status || c.state }), el('span', { class: 'ci-sub', text: c.measured ? `CPU ${cpuText(c.cpu)} · ${bytes(c.mem)}` : '' }), el('span', { class: 'ci-sub', title: c.image, text: c.name })))));
  return [el('dl', { class: 'sv-info' }, ...rows)];
}
