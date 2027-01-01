import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const load = name => import(`../server/terminal-worker.js?${name}`);

// Exercise the actual JXA lookup functions with a changing Terminal window collection, without touching the desktop.
function lookup(windows) {
  const source = fs.readFileSync(new URL('../server/terminal-worker.js', import.meta.url), 'utf8');
  const functions = source.match(/function locate\(tty\) \{[\s\S]*?(?=\nfunction handle\(req\))/)[0];
  return vm.runInNewContext(`${functions}\nfindTab`, { T:{ windows }, where:new Map() });
}
const missing = () => { throw Object.assign(new Error("Can't get object."), { errorNumber:-1728 }); };
function windowWith(props) {
  const tabs = props.map(p => ({ properties:() => typeof p === 'function' ? p() : p }));
  tabs.tty = () => props.map(p => typeof p === 'function' ? '/dev/ttys001' : p.tty);
  return { tabs };
}

test('Terminal lookup skips missing ids, closed windows/tabs and finished tabs', () => {
  const tty = '/dev/ttys001', live = { tty, processes:['agent'], history:'approval' };
  const find = lookup({
    id:() => [null, 10, 20, 30, 40],
    byId(id) {
      assert.notEqual(id, null);
      if (id === 10) return missing();
      if (id === 20) return windowWith([missing, { tty, processes:[] }]);
      // A tab changed between reading its tty and its properties.
      if (id === 30) return windowWith([() => ({ tty:'/dev/ttys002', processes:['agent'] })]);
      return windowWith([live]);
    },
  });
  assert.equal(find(tty).props, live);
  assert.equal(find('/dev/ttys99999'), null);
});

test('Terminal lookup recovers when its cached window closes and window order changes', () => {
  const tty = '/dev/ttys001';
  let current = 1, scans = 0;
  const find = lookup({
    id:() => { scans++; return [null, current]; },
    byId(id) { return id === current ? windowWith([{ tty, processes:['agent'], history:String(id) }]) : missing(); },
  });
  assert.equal(find(tty).props.history, '1');
  assert.equal(find(tty).props.history, '1');
  assert.equal(scans, 1, 'repeat reads use the cached tab');
  current = 2;
  assert.equal(find(tty).props.history, '2');
  assert.equal(scans, 2);
});

test('Terminal lookup preserves automation permission errors', () => {
  const denied = Object.assign(new Error('Not authorized'), { errorNumber:-1743 });
  const find = lookup({ id:() => [1], byId:() => { throw denied; } });
  assert.throws(() => find('/dev/ttys001'), error => error === denied);
});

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
