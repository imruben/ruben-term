// Run with node --test tests/shortcuts.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const app = readFileSync(require.resolve('../frontend/app.js'), 'utf8');
const start = app.indexOf('const SHORTCUTS = [');
const end = app.indexOf('function run(action)');
const keysCode = app.slice(start, end);

function setup({ isMac = false, shortcuts = {}, aiTools = [] } = {}) {
  const written = [];
  const launched = [];
  let focused = false;
  const ctx = {
    isMac,
    cfg: { shortcuts, ai: { enabled: true, tools: aiTools } },
    pane: { id: 'p1', dead: false, gone: false, running: '', term: { focus() { focused = true; } } },
    cur() { return ctx.pane; },
    api: { Write(id, data) { written.push([id, data]); } },
    launch(l) { launched.push({ name: l.name, command: l.command }); },
    progName(cmd) { return String(cmd).trim().split(/\s+/)[0].replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase(); },
  };
  vm.runInNewContext(keysCode, ctx);
  ctx.rebuildShortcuts();
  return { ...ctx, written, launched, isFocused: () => focused };
}

test('default shortcuts have no conflicts on Windows/Linux or macOS', () => {
  for (const isMac of [false, true]) {
    const { shortcutWarnings } = setup({ isMac });
    const warns = shortcutWarnings({});
    for (const [action, ws] of warns.entries()) {
      const conflicts = ws.filter((w) => w.kind === 'conflict');
      assert.equal(conflicts.length, 0, `unexpected conflict on ${isMac ? 'mac' : 'win'} for ${action}`);
    }
  }
});

test('three new tool shortcuts match defaults on Windows/Linux and macOS', () => {
  const win = setup({ isMac: false });
  assert.equal(win.shortcut({ ctrlKey: true, shiftKey: true, key: 'L', code: 'KeyL' }), 'openClaude');
  assert.equal(win.shortcut({ ctrlKey: true, shiftKey: true, key: 'K', code: 'KeyK' }), 'openOpencode');
  assert.equal(win.shortcut({ ctrlKey: true, shiftKey: true, key: 'S', code: 'KeyS' }), 'openVSCode');

  const mac = setup({ isMac: true });
  assert.equal(mac.shortcut({ metaKey: true, shiftKey: true, key: 'L', code: 'KeyL' }), 'openClaude');
  assert.equal(mac.shortcut({ metaKey: true, shiftKey: true, key: 'K', code: 'KeyK' }), 'openOpencode');
  assert.equal(mac.shortcut({ metaKey: true, shiftKey: true, key: 'S', code: 'KeyS' }), 'openVSCode');
});

test('custom shortcuts override defaults and empty string unbinds', () => {
  const ctx = setup({
    isMac: false,
    shortcuts: { openClaude: 'ctrl+shift+a', openVSCode: '' },
  });
  assert.equal(ctx.shortcut({ ctrlKey: true, shiftKey: true, key: 'L', code: 'KeyL' }), null);
  assert.equal(ctx.shortcut({ ctrlKey: true, shiftKey: true, key: 'A', code: 'KeyA' }), 'openClaude');
  assert.equal(ctx.shortcut({ ctrlKey: true, shiftKey: true, key: 'S', code: 'KeyS' }), null);
});

test('normalizeCombo and formatCombo handle aliases and platform symbols', () => {
  const win = setup({ isMac: false });
  assert.equal(win.normalizeCombo('ctrl+shift+→'), 'Ctrl+Shift+ArrowRight');
  assert.equal(win.normalizeCombo('⌘⇧L'), 'Shift+Meta+L');
  assert.equal(win.formatCombo('Ctrl+Shift+ArrowRight'), 'Ctrl+Shift+→');

  const mac = setup({ isMac: true });
  assert.equal(mac.formatCombo('Shift+Meta+L'), '⌘⇧L');
  assert.equal(mac.formatCombo('Ctrl+Alt+ArrowLeft'), '⌃⌥←');
});

test('shortcutWarnings detects duplicate conflicts, shell keys, AltGr and tab overrides', () => {
  const ctx = setup({ isMac: false });
  const warns = ctx.shortcutWarnings({
    openClaude: 'Ctrl+Shift+D',   // conflicts with splitRight
    openOpencode: 'Ctrl+C',       // shell interrupt warning
    openVSCode: 'Alt+1',          // overrides Go to tab 1..9
    new: 'Ctrl+Alt+T',            // AltGr warning
  });
  assert.ok(warns.get('openClaude').some((w) => w.kind === 'conflict' && w.others.some((o) => o.action === 'splitRight')));
  assert.ok(warns.get('splitRight').some((w) => w.kind === 'conflict' && w.others.some((o) => o.action === 'openClaude')));
  assert.ok(warns.get('openOpencode').some((w) => w.kind === 'warn' && /shell/i.test(w.text)));
  assert.ok(warns.get('openVSCode').some((w) => w.kind === 'warn' && /tab 1 to 9/i.test(w.text)));
  assert.ok(warns.get('new').some((w) => w.kind === 'warn' && /AltGr/i.test(w.text)));
});

test('runInPane writes to the focused pane when idle and falls back to launch when busy', () => {
  const ctx = setup({ aiTools: [{ name: 'Claude', command: 'claude --model opus' }] });
  const t = ctx.toolCommand('claude');
  ctx.runInPane(t.command, t.name);
  assert.deepEqual(ctx.written, [['p1', 'claude --model opus\r']]);
  assert.equal(ctx.launched.length, 0);
  assert.equal(ctx.isFocused(), true);

  ctx.pane.running = 'vim';
  ctx.runInPane('code .', 'VS Code');
  assert.equal(ctx.written.length, 1);
  assert.deepEqual(ctx.launched, [{ name: 'VS Code', command: 'code .' }]);
});
