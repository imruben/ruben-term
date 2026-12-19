// Run with node --test tests/restore.test.js. Use the shipped xterm parser
// and fake only the desktop bridge and startup timers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { Terminal } = require('../frontend/vendor/xterm.js');
const app = readFileSync(require.resolve('../frontend/app.js'), 'utf8');
const startup = app.slice(app.indexOf('const startGates'), app.indexOf('function setFocused'));

function setup() {
  const timers = new Map(), calls = [], closed = [];
  const ctx = {
    boot: { platform: 'windows' }, profile: () => ({ name: 'Ubuntu' }),
    bySession: new Map(), early: new Map(), exited: new Map(),
    api: {
      NewSession(...args) { calls.push(args); return 's' + calls.length; },
      CloseSession(id) { closed.push(id); }, Resize() {},
    },
    el: (_, props) => ({ ...props, remove() {} }),
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  };
  vm.runInNewContext(startup, ctx);
  const term = new Terminal({ rows: 5, cols: 80 });
  const pane = { term, profileId: 'wsl:Ubuntu', restored: true, plan: { cwd: '/work' }, el: { append() {} } };
  function fire(ms) {
    const matches = [...timers.keys()].filter(fn => timers.get(fn) === ms);
    assert.equal(matches.length, 1);
    timers.delete(matches[0]);
    matches[0]();
  }
  return { ...ctx, fire, pane, calls, closed, flush: () => new Promise(resolve => term.write('', resolve)) };
}

test('each queued WSL pane gets a separate timeout, even during a slow boot', async () => {
  const { startTurn, fire } = setup();
  const turns = [1, 2, 3].map(() => startTurn('wsl:Ubuntu'));
  await turns[0];
  fire(10000);
  await turns[1];
  fire(10000);
  (await turns[2])();
});

test('early console controls preserve scrollback and cannot signal a prompt', async () => {
  const { pane, early, startShell, feed, flush } = setup();
  pane.term.write('old output\r\nrestored\r\n');
  early.set('s1', [Buffer.from('\x1b[2J\x1b[H\x1b[?25l\x1b]0;WSL\x07')]);
  await startShell(pane, pane.plan);
  await flush();
  assert.equal(pane.heard, false);
  feed(pane, Buffer.from('$ '));
  await flush();
  assert.equal(pane.heard, true);
  const buf = pane.term.buffer.active;
  assert.equal(buf.getLine(0).translateToString(true), 'old output');
  assert.equal(buf.getLine(buf.baseY).translateToString(true), '$ ');
});

test('a silent restored shell retries once in its folder', async () => {
  const { pane, startShell, calls, closed, fire } = setup();
  await startShell(pane, pane.plan);
  fire(20000);
  await new Promise(setImmediate);
  assert.deepEqual(closed, ['s1']);
  assert.deepEqual(calls[1], ['wsl:Ubuntu', '/work', '', '', 80, 5]);
  fire(20000);
  assert.ok(pane.retryButton);
  assert.equal(calls.length, 2);
});

test('no automatic restart after user input or a launcher', async () => {
  for (const run of ['', 'ssh server']) {
    const { pane, startShell, closed, fire } = setup();
    pane.plan.run = run;
    await startShell(pane, pane.plan);
    pane.sentInput = !run;
    fire(20000);
    assert.ok(pane.retryButton);
    assert.deepEqual(closed, []);
  }
});
