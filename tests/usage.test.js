// Run with node --test tests/usage.test.js. The usage pills try again when they could
// not load as the app starts.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const app = readFileSync(require.resolve('../frontend/app.js'), 'utf8');
const cut = (a, b) => app.slice(app.indexOf(a), app.indexOf(b, app.indexOf(a)));
const code = cut('let copilot = null', 'const copilotUsed') + cut('let claude = null', 'const claudeLimits');

function setup(answer) {
  const waits = [], toasts = [];
  let next = null;
  const ctx = {
    boot: { defaultProfile: 'wsl:Ubuntu' }, copilotOn: () => true, claudeOn: () => true,
    renderCopilot() {}, renderClaude() {}, toast: (t) => toasts.push(t),
    api: { ClaudeUsage: answer, CopilotUsage: answer },
    setTimeout(fn, ms) { waits.push(ms); next = fn; return 1; },
    clearTimeout() { next = null; }, setInterval() {}, clearInterval() {},
  };
  vm.runInNewContext(code, ctx);
  return { ctx, waits, toasts, fire: () => { const fn = next; next = null; return fn && fn(); }, pending: () => !!next };
}

for (const name of ['Claude', 'Copilot']) {
  test(`${name}: retries quietly until it loads`, async () => {
    let calls = 0;
    const s = setup(async () => { if (++calls < 3) throw new Error('not logged in'); return {}; });
    await s.ctx['refresh' + name](false);
    await s.fire();
    await s.fire();
    assert.equal(calls, 3);
    assert.deepEqual(s.waits, [5000, 15000]);
    assert.equal(s.pending(), false);
    assert.deepEqual(s.toasts, []);
  });
  test(`${name}: gives up after the last wait`, async () => {
    const s = setup(async () => { throw new Error('not logged in'); });
    await s.ctx['refresh' + name](false);
    while (s.pending()) await s.fire();
    assert.equal(s.waits.length, 5);
  });
}

test('Claude: a rate limit is not retried early', async () => {
  const s = setup(async () => { throw new Error('Claude is limiting requests right now'); });
  await s.ctx.refreshClaude(false);
  assert.deepEqual(s.waits, []);
});
