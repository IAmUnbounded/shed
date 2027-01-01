import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Opt in on a Mac: this opens and closes one disposable Terminal window; it never types into existing sessions.
test('Terminal read, type and close work around non-terminal windows', {
  skip:process.platform !== 'darwin' || process.env.SHED_TEST_TERMINAL !== '1',
}, async () => {
  const before = process.env.SHED_TERMINAL_WORKER;
  process.env.SHED_TERMINAL_WORKER = '0';
  const terminal = await import('../server/terminal.js?integration');
  if (before === undefined) delete process.env.SHED_TERMINAL_WORKER; else process.env.SHED_TERMINAL_WORKER = before;
  const { terminalCall, stopTerminalWorker } = await import('../server/terminal-worker.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-terminal-'));
  let tty;
  try {
    const absent = '/dev/ttys99999';
    assert.equal(terminal.readTerminal(absent), null);
    assert.equal(await terminal.readTerminalAsync(absent), null);
    assert.throws(() => terminal.typeIntoTerminal(absent, ''), /no longer open/);
    await assert.rejects(terminal.typeIntoTerminalAsync(absent, ''), /no longer open/);
    assert.equal(await terminalCall('read', { tty:absent }), null);

    const fixture = path.join(dir, 'fixture.cjs'), received = path.join(dir, 'received');
    fs.writeFileSync(fixture, `
const fs = require('node:fs');
const rl = require('node:readline').createInterface({ input:process.stdin });
const lines = [];
rl.on('line', line => {
  lines.push(line);
  if (lines.length === 2) {
    fs.writeFileSync(${JSON.stringify(received)}, JSON.stringify(lines));
    process.exit(0);
  }
});
console.log('SHED_FIXTURE_READY');
setTimeout(() => process.exit(1), 20000);
`);
    tty = await terminal.openTerminalAsync(dir, [process.execPath, fixture]);
    let ready = false;
    for (let i = 0; i < 30; i++) {
      if ((await terminal.readTerminalAsync(tty))?.includes('SHED_FIXTURE_READY')) { ready = true; break; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, 'fixture is ready for input');
    assert.match(await terminalCall('read', { tty }), /SHED_FIXTURE_READY/);
    terminal.typeIntoTerminal(tty, 'sync-approval');
    await terminal.typeIntoTerminalAsync(tty, 'async-approval');
    for (let i = 0; i < 30 && !fs.existsSync(received); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.deepEqual(JSON.parse(fs.readFileSync(received, 'utf8')), ['sync-approval', 'async-approval']);
    for (let i = 0; i < 30 && !terminal.onlyShellsOnTty(tty); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal((await terminal.closeTerminalTab(tty)).closed, true);
    tty = null;
  } finally {
    stopTerminalWorker();
    if (tty && terminal.onlyShellsOnTty(tty)) await terminal.closeTerminalTab(tty);
    fs.rmSync(dir, { recursive:true, force:true });
  }
});
