import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { claudePermissions, codexPermissions } from '../server/sessions.js';
import { footerMode, antigravityFooterMode } from '../server/live.js';

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function waitFor(url) {
  for (let i = 0; i < 80; i++) {
    try { const response = await fetch(url); if (response.status === 401) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Fixture server did not start.');
}

test("Claude's last recorded permission mode wins", () => {
  assert.equal(claudePermissions('{"permissionMode":"default"}\n{"permissionMode":"bypassPermissions"}'), 'skip');
  assert.equal(claudePermissions('{"permissionMode":"bypassPermissions"}\n{"permissionMode":"auto"}'), 'auto');
  assert.equal(claudePermissions('{"permissionMode":"acceptEdits"}'), 'edits');
  assert.equal(claudePermissions('{"type":"user"}'), '');
});

test('Codex skips permissions only with no approvals and full access', () => {
  assert.equal(codexPermissions('{"approval_policy":"never","sandbox_policy":{"type":"danger-full-access"}}'), 'skip');
  assert.equal(codexPermissions('{"approval_policy":"on-request","sandbox_policy":{"type":"workspace-write"}}'), 'ask');
  assert.equal(codexPermissions('{"approval_policy":"never","sandbox_policy":{"type":"workspace-write"}}'), 'ask');
  assert.equal(codexPermissions('{"model":"x"}'), '');
});

test("Claude's footer gives the live mode; a question hiding it gives nothing", () => {
  const box = footer => `⏺ Done.\n────────────────────\n❯ \n────────────────────\n  ${footer}`;
  assert.equal(footerMode(box('⏵⏵ bypass permissions on (shift+tab to cycle)')), 'skip');
  assert.equal(footerMode(box('⏵⏵ auto mode on (shift+tab to cycle) · ← for agents')), 'auto');
  assert.equal(footerMode(box('⏸ plan mode on (shift+tab to cycle)')), 'plan');
  assert.equal(footerMode(box('? for shortcuts')), 'ask');
  assert.equal(footerMode('Do you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel'), '');
});

test('Antigravity footer parses plan, accept-edits, and auto modes', () => {
  assert.equal(antigravityFooterMode('plan · ? for shortcuts'), 'plan');
  assert.equal(antigravityFooterMode('accept-edits · ? for shortcuts'), 'edits');
  assert.equal(antigravityFooterMode('auto · ? for shortcuts'), 'auto');
  assert.equal(antigravityFooterMode('? for shortcuts'), '');
});

test('defaultSkip setting persists and passes --dangerously-skip-permissions to agy automatically', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-default-skip-'));
  const home = path.join(dir, 'home'), bin = path.join(dir, 'bin'), project = path.join(dir, 'project');
  fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(bin); fs.mkdirSync(project);
  const argsFile = path.join(dir, 'agy.args');
  const agy = path.join(bin, 'agy');
  fs.writeFileSync(agy, `#!/bin/sh
if [ "$1" = "--version" ]; then echo 'agy 1.5.7 fixture'; exit 0; fi
if [ "$1" = "models" ]; then printf 'gemini-4-neon-high Gemini 4 Neon (High)\\n'; exit 0; fi
printf '%s\\n' "$@" > "$JEV_FAKE_AGY_ARGS"
echo '{"event":"result","result":{"conversation_id":"aaaa1111-2222-3333-4444-555566667777","status":"SUCCESS","response":"ok"}}'
`);
  fs.chmodSync(agy, 0o755);

  const port = await freePort(), token = 'perms-secret';
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      PORT: String(port),
      LAYA_TOKEN: token,
      LAYA_DATA_DIR: path.join(dir, 'data'),
      LAYA_HEADLESS_ANTIGRAVITY: '1',
      LAYA_NO_TUNNEL: '1',
      JEV_FAKE_AGY_ARGS: argsFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const base = `http://127.0.0.1:${port}`;
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const waitTask = async (taskId) => {
    for (let i = 0; i < 80; i++) {
      const r = await fetch(`${base}/api/tasks`, { headers: auth });
      const { tasks } = await r.json();
      const t = tasks.find(x => x.id === taskId);
      if (t && ['completed', 'failed'].includes(t.status)) return t;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Task did not finish');
  };

  try {
    await waitFor(`${base}/api/me`);
    // Wait until the initial harness-health probe finishes so agy is ready even under parallel test CPU load.
    for (let i = 0; i < 60; i++) {
      const h = await (await fetch(`${base}/api/harness-health`, { headers: auth })).json();
      if (h.harnesses?.antigravity?.state === 'ready') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    // Initially all false
    let res = await fetch(`${base}/api/default-skip`, { headers: auth });
    assert.equal(res.status, 200);
    let data = await res.json();
    assert.deepEqual(data.prefs, { antigravity: false, claude: false, codex: false, gemini: false, opencode: false });

    // Enable antigravity default skip
    res = await fetch(`${base}/api/default-skip`, { method: 'POST', headers: auth, body: JSON.stringify({ antigravity: true }) });
    assert.equal(res.status, 200);
    data = await res.json();
    assert.deepEqual(data.prefs, { antigravity: true, claude: false, codex: false, gemini: false, opencode: false });

    // Exposed in /api/me
    const me = await (await fetch(`${base}/api/me`, { headers: auth })).json();
    assert.equal(me.defaultSkip.antigravity, true);

    // Task omitting skipPermissions gets --dangerously-skip-permissions automatically
    res = await fetch(`${base}/api/tasks`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ prompt: 'check repo', harness: 'antigravity', model: 'gemini-4-neon-high', newWorkspace: 'skip-test', newSession: true }),
    });
    assert.equal(res.status, 201, await res.clone().text());
    let created = await res.json();
    await waitTask(created.task.id);
    let args = fs.readFileSync(argsFile, 'utf8').trim().split('\n');
    assert.ok(args.includes('--dangerously-skip-permissions'), `expected --dangerously-skip-permissions in ${JSON.stringify(args)}`);

    // Explicit skipPermissions: false still overrides the default for a one-off task
    fs.unlinkSync(argsFile);
    res = await fetch(`${base}/api/tasks`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ prompt: 'ask before acting', harness: 'antigravity', model: 'gemini-4-neon-high', newWorkspace: 'skip-test', newSession: true, skipPermissions: false }),
    });
    assert.equal(res.status, 201, await res.clone().text());
    created = await res.json();
    await waitTask(created.task.id);
    args = fs.readFileSync(argsFile, 'utf8').trim().split('\n');
    assert.ok(!args.includes('--dangerously-skip-permissions'), `did not expect --dangerously-skip-permissions in ${JSON.stringify(args)}`);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('UI exposes Antigravity permission picker, handoff skip toggle, and default-skip settings', () => {
  const html = fs.readFileSync('public/index.html', 'utf8');
  const app = fs.readFileSync('public/app.js', 'utf8');
  assert.ok(html.includes('id="default-skip-settings"'));
  assert.ok(html.includes('id="default-skip-list"'));
  assert.ok(app.includes("['claude', 'antigravity'].includes(session.harness) && session.tty"));
  assert.ok(app.includes('function syncFollowupSkip('));
});
