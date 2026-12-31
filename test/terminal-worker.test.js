import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const load = name => import(`../server/terminal-worker.js?${name}`);

// An unknown request is answered by the helper itself, so this never touches Terminal.
test('the Terminal helper starts and answers many requests from one process', { skip:process.platform !== 'darwin' }, async () => {
  const { terminalCall, stopTerminalWorker } = await load('real');
  try {
    for (let i = 0; i < 3; i++) await assert.rejects(terminalCall('nope', { text:'héllo ✔' }), /Unknown request/);
    const together = await Promise.allSettled(Array.from({ length:20 }, () => terminalCall('nope', { text:'x'.repeat(500) })));
    assert.ok(together.every(r => /Unknown request/.test(r.reason?.message)));
  } finally { stopTerminalWorker(); }
});

test('a Terminal helper that keeps crashing is not started again for every read', { skip:process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-worker-'));
  const count = path.join(dir, 'starts'), fake = path.join(dir, 'osascript');
  fs.writeFileSync(fake, `#!/bin/sh\necho start >> "${count}"\nexit 1\n`, { mode:0o755 });
  const before = process.env.SHED_OSASCRIPT;
  process.env.SHED_OSASCRIPT = fake;
  try {
    const { terminalCall } = await load('crashing');
    for (let i = 0; i < 10; i++) await assert.rejects(terminalCall('read', { tty:'x' }));
    assert.equal(fs.readFileSync(count, 'utf8').trim().split('\n').length, 3);
  } finally {
    if (before === undefined) delete process.env.SHED_OSASCRIPT; else process.env.SHED_OSASCRIPT = before;
    fs.rmSync(dir, { recursive:true, force:true });
  }
});
