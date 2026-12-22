// ruben-term · the Variables tab of a service (deploy.js): the environment variables that
// Dokploy keeps, as rows or as text. The values are hidden until you ask for them, live
// only while the tab is open, and never go in a message, a log or a file.

let envx = null;   // the tab that is open, see loadEnv()
const ENV_NAME = /^[A-Za-z_][\w.-]*$/;
const ENV_PARTS = [['env', 'When it runs'], ['buildArgs', 'Build arguments'], ['buildSecrets', 'Build secrets']];

// Splits the text in entries: a variable has key and value (as written, with its
// quotes); a comment or an empty line only raw. A line you do not touch stays as it was.
function parseEnv(text) {
  if (!text) return [];
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=[ \t]*(.*?)\s*$/.exec(lines[i]);
    if (!m) { out.push({ raw: lines[i] }); continue; }
    let raw = lines[i];
    let value = m[2];
    const q = value[0];
    if ((q === '"' || q === "'" || q === '`') && !value.slice(1).includes(q)) {     // goes on in the next lines
      const end = lines.findIndex((l, j) => j > i && l.includes(q));
      if (end > 0) {
        raw = lines.slice(i, end + 1).join('\n');
        value = [lines[i].slice(lines[i].indexOf(value)), ...lines.slice(i + 1, end + 1)].join('\n');
        i = end;
      }
    }
    out.push({ key: m[1], value, raw });
  }
  return out;
}
const blankVar = (e) => e.key === '' && e.value === '';
const envText = (list) => list.filter((e) => !blankVar(e)).map((e) => e.raw ?? `${e.key}=${e.value}`).join('\n');

function envChanges(before, after) {
  const map = (list) => new Map(list.filter((e) => e.key).map((e) => [e.key, e.value]));
  const a = map(before);
  const b = map(after);
  return {
    added: [...b.keys()].filter((k) => !a.has(k)),
    changed: [...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k)),
    removed: [...a.keys()].filter((k) => !b.has(k)),
  };
}
// What cannot be saved, or ''.
function envProblem(list) {
  const seen = new Set();
  for (const e of list) {
    if (e.key === undefined || blankVar(e)) continue;
    if (!ENV_NAME.test(e.key)) return e.key ? `${e.key} is not a good name: use letters, numbers and _` : 'A variable has no name';
    if (seen.has(e.key)) return `${e.key} is there twice`;
    seen.add(e.key);
  }
  return '';
}

function loadEnv(s, again) {
  if (envx && envx.id === s.id && !again) return;
  const x = envx = { id: s.id, v: (envx ? envx.v : 0) + 1, part: (again && envx && envx.part) || 'env', parts: null, list: [], text: null, shown: new Set(), files: [], err: '', busy: false };
  const stale = () => envx !== x;
  api.DokployEnv(s.kind, s.id).then((parts) => { if (stale()) return; x.parts = parts; x.list = parseEnv(parts[x.part]); }, (err) => { if (!stale()) x.err = errText(err); })
    .then(() => { if (!stale()) drawEnv(); });
  if (servicesHere().some((h) => h.id === s.id)) {
    api.EnvFiles(git.pid, gitRoot()).then((files) => { if (!stale() && files) { x.files = files; drawEnv(); } }, () => {});
  }
}
function drawEnv() { envx.v++; renderDeploys(); }
const envNow = () => (envx.text !== null ? envx.text : envText(envx.list));
const envList = () => (envx.text !== null ? parseEnv(envx.text) : envx.list);
const envDirty = () => !!(envx && envx.parts && envNow() !== envx.parts[envx.part]);

// Asks before your changes are lost. True: go on.
async function leaveEnv() {
  if (envDirty() && !await dialog({ title: 'Leave without saving?', ok: 'Leave', danger: true, careful: true, text: 'The variables you changed are not saved.' })) return false;
  envx = null;
  return true;
}

async function saveEnv(s, deploy) {
  const x = envx;
  if (x.busy) return;
  const list = envList();
  const odd = (l) => l.filter((e) => e.key === undefined && e.raw.trim() && !e.raw.trim().startsWith('#')).length;
  const bad = envProblem(list) || (odd(list) > odd(parseEnv(x.parts[x.part])) ? 'A line is not like NAME=value. To write a comment, start it with #' : '');
  if (bad) { toast(bad); return; }
  const c = envChanges(parseEnv(x.parts[x.part]), list);
  const line = (label, names) => (names.length ? `${label}: ${names.join(', ')}` : '');
  const what = [line('New', c.added), line('Changed', c.changed), line('Removed', c.removed)].filter(Boolean).join('\n') || 'Only comments, or the order.';
  const then = deploy ? (depBuilt(s) ? 'Then it is deployed again, to use them.' : 'Then the database restarts, to use them.') : 'What is running keeps the old ones until its next deploy.';
  if (!await dialog({ title: `Save the variables of ${s.name}?`, ok: deploy ? 'Save and deploy' : 'Save', danger: c.removed.length > 0, careful: c.removed.length > 0, text: `${what}\n\n${then}` })) return;
  if (envx !== x) return;
  const text = envNow();
  x.busy = true;
  envFoot(s);
  let saved = false;
  try {
    await api.DokploySaveEnv(s.kind, s.id, x.part, x.parts[x.part], text);
    saved = true;
    x.parts[x.part] = text;
    x.list = parseEnv(text);
    if (deploy) {
      await api.DokployAction(s.kind, s.id, 'deploy');
      if (depBuilt(s)) awaitDeploy(s, '');
      setTimeout(() => loadService(s.id), 1500);
    }
    toast(deploy ? 'Saved. Deploying' : 'Saved', true);
  } catch (err) { toast(saved ? `The variables are saved, but the deploy did not start: ${errText(err)}` : err); }
  x.busy = false;
  if (envx === x) drawEnv();
}

// ── drawing ──

function envRows(s) {
  const x = envx;
  if (x.err) return [el('div', { class: 'ci-empty col' }, el('span', { text: x.err }), el('button', { type: 'button', class: 'btn small', text: 'Try again', onclick: () => { loadEnv(s, true); renderDeploys(); } }))];
  if (!x.parts) return [el('div', { class: 'ci-empty' }, el('span', { class: 'run-st run' }), el('span', { text: 'Asking Dokploy…' }))];
  const edit = cfg.deploys.actions;
  const parts = s.kind === 'application' ? ENV_PARTS : ENV_PARTS.slice(0, 1);
  const vars = x.list.filter((e) => e.key !== undefined);
  const allShown = vars.length > 0 && vars.every((e) => x.shown.has(e));
  const bar = el('div', { class: 'env-bar' },
    parts.length > 1 ? el('span', { class: 'seg', role: 'group', 'aria-label': 'Which variables' }, ...parts.map(([part, text]) => el('button', {
      type: 'button', 'aria-pressed': String(x.part === part), text, onclick: async () => {
        if (part === x.part) return;
        if (envDirty() && !await dialog({ title: 'Leave without saving?', ok: 'Leave', danger: true, careful: true, text: 'The variables you changed are not saved.' })) return;
        Object.assign(x, { part, list: parseEnv(x.parts[part]), text: null, shown: new Set() });
        drawEnv();
      },
    }))) : null,
    el('span', { class: 'grow' }),
    x.text === null && vars.length ? el('button', { type: 'button', class: 'btn small', text: allShown ? 'Hide the values' : 'Show the values', onclick: () => { x.shown = new Set(allShown ? [] : vars); drawEnv(); } }) : null,
    el('button', { type: 'button', class: 'btn small', text: x.text === null ? (edit ? 'Edit as text' : 'See as text') : 'See as a list', title: x.text === null ? 'All of them, with the values in sight' : false, onclick: () => {
      if (x.text === null) x.text = envText(x.list); else { x.list = parseEnv(x.text); x.text = null; x.shown = new Set(); }
      drawEnv();
    } }));
  const rows = [bar];
  if (x.text !== null) {
    const area = el('textarea', { class: 'env-text', spellcheck: 'false', autocomplete: 'off', readonly: !edit, 'aria-label': 'The variables, one NAME=value per line', oninput: (ev) => { x.text = ev.target.value; envFoot(s); } });
    area.value = x.text;
    rows.push(area);
  } else {
    rows.push(...missingRows(edit), el('div', { class: 'env-list' }, ...vars.map((e) => envRow(s, e, edit))));
    if (!vars.length) rows.push(el('div', { class: 'ci-empty short', text: 'No variables here.' }));
    if (edit) rows.push(el('div', { class: 'env-add' }, el('button', { type: 'button', class: 'btn small', text: 'Add a variable', onclick: () => addVar('') }), el('span', { class: 'ci-sub', text: 'Values are kept as you write them: put quotes around one with spaces.' })));
  }
  if (edit) { rows.push(el('div', { class: 'env-foot', id: 'env-foot' })); setTimeout(() => envFoot(s)); }
  return rows;
}

function addVar(name) {
  const e = { key: name, value: '' };
  envx.list.push(e);
  envx.shown.add(e);
  drawEnv();
  const last = [...$('deploys-body').querySelectorAll('.env-row')].pop();
  if (last) { last.querySelector(name ? '.env-value' : '.env-key').focus(); last.scrollIntoView({ block: 'nearest' }); }
}

function envRow(s, e, edit) {
  const x = envx;
  const shown = x.shown.has(e);
  const long = e.value.includes('\n');
  const touch = () => { e.raw = undefined; envFoot(s); };
  const key = el('input', { type: 'text', class: 'env-key', value: e.key, readonly: !edit, spellcheck: 'false', autocomplete: 'off', placeholder: 'NAME', 'aria-label': 'Name', oninput: (ev) => { e.key = ev.target.value.trim(); touch(); } });
  let value;
  if (long && shown) {
    value = el('textarea', { class: 'env-value', rows: Math.min(8, e.value.split('\n').length), readonly: !edit, spellcheck: 'false', 'aria-label': 'Value of ' + e.key, oninput: (ev) => { e.value = ev.target.value; touch(); } });
    value.value = e.value;
  } else {
    value = el('input', { type: shown || long ? 'text' : 'password', class: 'env-value', value: long ? '•••••••• (several lines)' : e.value, readonly: !edit || long, spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Value of ' + (e.key || 'the new variable'), oninput: (ev) => { e.value = ev.target.value; touch(); } });
  }
  const act = (text, title, run) => el('button', { type: 'button', class: 'btn small', text, title, 'aria-label': `${title} (${e.key})`, onclick: run });
  return el('div', { class: 'env-row' }, key, value,
    act(shown ? 'Hide' : 'Show', shown ? 'Hide the value' : 'Show the value', () => { if (shown) x.shown.delete(e); else x.shown.add(e); drawEnv(); }),
    act('Copy', 'Copy the value, without its quotes', () => {
      const m = /^(["'`])([\s\S]*)\1$/.exec(e.value);
      rt.ClipboardSetText(m ? m[2] : e.value);
      toast(`Copied the value of ${e.key}`, true);
    }),
    edit ? removeBtn(`Remove ${e.key || 'it'}`, () => { x.list = x.list.filter((o) => o !== e); drawEnv(); }) : null);
}

// The names of the .env files of the repo that the server does not have.
function missingRows(edit) {
  const x = envx;
  if (x.part !== 'env') return [];
  const have = new Set([...x.list, ...parseEnv(x.parts.buildArgs), ...parseEnv(x.parts.buildSecrets)].map((e) => e.key));
  return x.files.map((f) => [f.file, f.names.filter((n) => !have.has(n))]).filter(([, names]) => names.length).map(([file, names]) => el('div', { class: 'env-miss' },
    el('span', { text: `In your ${file}, not on the server:` }),
    ...names.map((n) => (edit ? el('button', { type: 'button', class: 'btn small', text: '+ ' + n, title: `Add ${n}, to write its value`, onclick: () => addVar(n) }) : el('code', { text: n })))));
}

// Its own part, so writing in a field does not draw the rest again.
function envFoot(s) {
  const box = document.getElementById('env-foot');
  if (!box || !envx || !envx.parts) return;
  const dirty = envDirty();
  const c = dirty ? envChanges(parseEnv(envx.parts[envx.part]), envList()) : null;
  const n = c ? c.added.length + c.changed.length + c.removed.length : 0;
  box.hidden = !dirty;
  box.replaceChildren(
    el('span', { class: 'ci-sub', text: envx.busy ? 'Saving…' : n ? plural(n, 'change') + ' not saved' : 'Not saved' }), el('span', { class: 'grow' }),
    el('button', { type: 'button', class: 'btn small', text: 'Undo the changes', disabled: envx.busy, onclick: () => { Object.assign(envx, { list: parseEnv(envx.parts[envx.part]), text: null, shown: new Set() }); drawEnv(); } }),
    el('button', { type: 'button', class: 'btn small', text: 'Save', disabled: envx.busy, onclick: () => saveEnv(s, false) }),
    el('button', { type: 'button', class: 'btn small primary', text: 'Save and deploy', disabled: envx.busy, onclick: () => saveEnv(s, true) }));
}
