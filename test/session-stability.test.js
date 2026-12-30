import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { discoverAntigravitySessions } from '../server/sessions.js';
import { parseOpenFilesByPid, mergeOpenFilesSnapshot } from '../server/procs.js';
import { createMesh } from '../server/mesh-api.js';
import { meshStore } from '../server/mesh.js';

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shed-stab-')));

test('parseOpenFilesByPid preserves per-PID paths even when multiple PIDs open the same file', () => {
  const raw = [
    'p101',
    'n/Users/a/.gemini/antigravity-cli/conversation_summaries.db',
    'n/Users/a/.gemini/antigravity-cli/presence/conv-a.lock',
    'p202',
    'n/Users/a/.gemini/antigravity-cli/conversation_summaries.db',
    'n/Users/a/.gemini/antigravity-cli/presence/conv-b.lock',
  ].join('\n');
  const byPid = parseOpenFilesByPid(raw);
  assert.deepEqual(byPid.get(101), [
    '/Users/a/.gemini/antigravity-cli/conversation_summaries.db',
    '/Users/a/.gemini/antigravity-cli/presence/conv-a.lock',
  ]);
  assert.deepEqual(byPid.get(202), [
    '/Users/a/.gemini/antigravity-cli/conversation_summaries.db',
    '/Users/a/.gemini/antigravity-cli/presence/conv-b.lock',
  ]);
});

test('mergeOpenFilesSnapshot retains still-alive PIDs when lsof times out or returns partial output', () => {
  const prev = {
    filesByPid: new Map([
      [101, ['/a/presence/conv-a.lock']],
      [202, ['/a/presence/conv-b.lock']],
      [303, ['/a/presence/dead.lock']],
    ]),
  };
  // Killed/timed-out lsof with truncated stdout must NOT overwrite PID 202 with empty!
  const timedOut = mergeOpenFilesSnapshot(prev, [101, 202], { ok:false, killed:true, stdout:'p101\nn/a/presence/conv-a.lock\n' });
  assert.deepEqual(timedOut.filesByPid.get(101), ['/a/presence/conv-a.lock']);
  assert.deepEqual(timedOut.filesByPid.get(202), ['/a/presence/conv-b.lock']);
  assert.equal(timedOut.filesByPid.has(303), false, 'dead PIDs are pruned');

  // Non-zero partial lsof (e.g. another PID exited mid-scan) merges new PID 101 while keeping still-alive PID 202.
  const partial = mergeOpenFilesSnapshot(prev, [101, 202], { ok:false, killed:false, stdout:'p101\nn/a/presence/conv-a2.lock\n' });
  assert.deepEqual(partial.filesByPid.get(101), ['/a/presence/conv-a2.lock']);
  assert.deepEqual(partial.filesByPid.get(202), ['/a/presence/conv-b.lock']);
});

test('discoverAntigravitySessions retains last good DB rows instead of poisoning cache on SQLite error', () => {
  const dir = temp();
  const cliDir = path.join(dir, 'antigravity-cli');
  fs.mkdirSync(cliDir, { recursive:true });
  const dbFile = path.join(cliDir, 'conversation_summaries.db');
  const db = new DatabaseSync(dbFile);
  db.exec(`CREATE TABLE conversation_summaries (
    conversation_id TEXT, title TEXT, preview TEXT, step_count INTEGER,
    last_modified_time INTEGER, workspace_uris TEXT, status TEXT,
    parent_conversation_id TEXT, nesting_depth INTEGER
  )`);
  db.prepare(`INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    'aaaaaaaa-1111-2222-3333-444444444444', 'Test Session', 'hello', 3, Date.now(), '["/tmp/proj"]', 'DONE', '', 0
  );
  db.close();

  try {
    const first = discoverAntigravitySessions([cliDir]);
    assert.equal(first.length, 1);
    assert.equal(first[0].title, 'Test Session');

    // Simulate a transiently corrupted/unreadable DB replacement at a new mtime/size: cache must fall back to last good rows.
    const backup = fs.readFileSync(dbFile);
    fs.writeFileSync(dbFile, 'not-a-sqlite-db-mid-write');
    const duringFailure = discoverAntigravitySessions([cliDir]);
    assert.equal(duringFailure.length, 1, 'must keep previous good rows instead of dropping all sessions');
    assert.equal(duringFailure[0].title, 'Test Session');

    // Restore valid DB with a second row and confirm cache recovers cleanly (was not poisoned).
    fs.writeFileSync(dbFile, backup);
    const db2 = new DatabaseSync(dbFile);
    db2.prepare(`INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      'bbbbbbbb-1111-2222-3333-444444444444', 'Second Session', 'world', 2, Date.now() + 1000, '["/tmp/proj2"]', 'DONE', '', 0
    );
    db2.close();
    const recovered = discoverAntigravitySessions([cliDir]);
    assert.equal(recovered.length, 2);
  } finally {
    fs.rmSync(dir, { recursive:true, force:true });
  }
});

test('mesh-api localSessions avoids forcing rescan and exposes up to 120 history sessions', () => {
  const dir = temp();
  const forceCalls = [];
  const fakeSessions = Array.from({ length: 130 }, (_, i) => ({
    id: `claude:00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
    harness: 'claude',
    title: `Session ${i}`,
    cwd: dir,
    liveState: i < 2 ? 'open' : 'history',
    updatedAt: new Date(Date.now() - i * 1000).toISOString(),
  }));
  const mesh = createMesh({
    store: meshStore(dir),
    label: { claude:'Claude' },
    shedCli: 'shed',
    talkers: ['claude'],
    sessions: (force = false) => { forceCalls.push(force); return fakeSessions; },
    publicSession: s => ({ ...s }),
    sessionMessages: () => [],
    readyHarnesses: () => ['claude'],
  });
  const meshApiJs = fs.readFileSync(new URL('../server/mesh-api.js', import.meta.url), 'utf8');
  assert.match(meshApiJs, /function localSessions\(\) \{\s*const all = ctx\.sessions\(\)\.filter/);
  assert.match(meshApiJs, /\.slice\(0, 120\)/);
  assert.ok(mesh);
  assert.deepEqual(forceCalls, []);
  fs.rmSync(dir, { recursive:true, force:true });
});
