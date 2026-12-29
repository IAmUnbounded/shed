import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import {
  factoryStore,
  normalizeBlueprint,
  safeStorageRel,
  resolveStoragePath,
  findFactoryAgent,
  buildOrchestratorPrompt,
  buildWorkerPrompt,
} from '../server/factories.js';

async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function waitFor(fn, timeoutMs = 12000) {
  const until = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < until) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    await new Promise(r => setTimeout(r, 120));
  }
  throw lastErr || new Error('Timed out waiting for condition.');
}

test('normalizeBlueprint validates inputs, enforces single orchestrator, and filters invalid edges', () => {
  assert.throws(() => normalizeBlueprint({ name: '', nodes: [{ role: 'Lead' }] }), /name/i);
  assert.throws(() => normalizeBlueprint({ name: 'Empty', nodes: [] }), /at least one agent/i);

  const bp = normalizeBlueprint({
    name: '  Ship Squad  ',
    description: 'Builds and reviews features.',
    nodes: [
      { id: 'a1', name: 'Lead', role: 'Orchestrator', harness: 'claude', isOrchestrator: true, x: -20, y: 30 },
      { id: 'a2', name: 'Coder', role: 'Backend', harness: 'codex', isOrchestrator: true, x: 400, y: 200 },
      { id: 'a3', name: 'Weird', role: 'QA', harness: 'nonexistent-cli', x: 9999, y: 220 },
    ],
    edges: [
      { from: 'a1', to: 'a2', label: 'build' },
      { from: 'a1', to: 'a2', label: 'duplicate' },
      { from: 'a1', to: 'a1', label: 'self-loop' },
      { from: 'a1', to: 'missing', label: 'bad' },
    ],
  });
  assert.equal(bp.name, 'Ship Squad');
  assert.equal(bp.nodes.filter(n => n.isOrchestrator).length, 1);
  assert.equal(bp.nodes[0].isOrchestrator, true);
  assert.equal(bp.nodes[1].isOrchestrator, false);
  assert.equal(bp.nodes[0].x, 0);
  assert.equal(bp.nodes[2].harness, 'auto');
  assert.equal(bp.nodes[2].x, 2400);
  assert.equal(bp.edges.length, 1);
  assert.equal(bp.edges[0].label, 'build');
});

test('storage path validation blocks traversal, hidden files, and symlink escapes', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shed-fac-sec-')));
  const outside = path.join(dir, 'secret.txt');
  const root = path.join(dir, 'storage');
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(outside, 'top-secret');
  fs.symlinkSync(outside, path.join(root, 'escape.txt'));
  try {
    assert.equal(safeStorageRel('../secret.txt'), null);
    assert.equal(safeStorageRel('.env'), null);
    assert.equal(safeStorageRel('notes/.hidden.md'), null);
    assert.equal(safeStorageRel('notes/spec.md'), 'notes/spec.md');

    assert.equal(resolveStoragePath(root, '../secret.txt'), null);
    assert.equal(resolveStoragePath(root, 'escape.txt', { mustExist: true }), null);
    const ok = resolveStoragePath(root, 'docs/spec.md', { mustExist: false });
    assert.ok(ok && ok.rel === 'docs/spec.md');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('factoryStore persists blueprints, duplicates common storage, and syncs live run states', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-fac-store-'));
  const dataDir = path.join(dir, 'data');
  const facDir = path.join(dir, 'factories');
  try {
    const store = factoryStore(dataDir, facDir);
    const created = store.create({
      name: 'Backend Factory',
      description: 'API + Reviewer',
      nodes: [
        { id: 'orch', name: 'Lead', role: 'Orchestrator', harness: 'claude', isOrchestrator: true, x: 300, y: 40 },
        { id: 'api', name: 'API Dev', role: 'Backend', harness: 'codex', x: 120, y: 200 },
      ],
      edges: [{ from: 'orch', to: 'api', label: 'implement' }],
    });
    // Shared storage seeded with PLAYBOOK.md
    const initialFiles = store.listStorage(created.id).files;
    assert.ok(initialFiles.some(f => f.path === 'PLAYBOOK.md'));

    store.writeStorageFile(created.id, 'standards/API.md', '# API Rules\nUse JSON.');
    const copy = store.duplicate(created.id);
    assert.ok(copy && copy.id !== created.id);
    const copiedFile = store.readStorageFile(copy.id, 'standards/API.md');
    assert.equal(copiedFile?.content, '# API Rules\nUse JSON.');

    // Prompt builders & agent matching
    const run = {
      id: 'run-1234',
      factoryId: created.id,
      factoryName: created.name,
      title: 'Build payments',
      prompt: 'Build Stripe webhooks',
      cwd: '/tmp/app',
      storageDir: store.sharedDir(created.id),
      runStorageDir: store.runDir(created.id, 'run-1234'),
      status: 'running',
      orchestratorNodeId: 'orch',
      orchestratorSessionId: null,
      orchestratorTaskId: 't-orch',
      nodes: created.nodes,
      edges: created.edges,
      agents: {
        orch: { nodeId: 'orch', name: 'Lead', role: 'Orchestrator', harness: 'claude', isOrchestrator: true, status: 'running', liveState: 'working', taskId: 't-orch', sessionId: null },
        api: { nodeId: 'api', name: 'API Dev', role: 'Backend', harness: 'codex', isOrchestrator: false, status: 'running', liveState: 'working', taskId: 't-api', sessionId: null },
      },
      delegations: [{ id: 'del-1', fromNodeId: 'orch', toNodeId: 'api', fromName: 'Lead', toName: 'API Dev', message: 'Add webhook route', taskId: 't-api', status: 'running', reply: '', createdAt: new Date().toISOString() }],
      logs: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.addRun(run);
    assert.equal(findFactoryAgent(run, 'backend')?.id, 'api');
    assert.equal(findFactoryAgent(run, 'API Dev')?.id, 'api');

    const orchPrompt = buildOrchestratorPrompt({ factory: created, run, shedCli: '/bin/shed' });
    assert.match(orchPrompt, /shed factory delegate run-1234/);
    assert.match(orchPrompt, /Build Stripe webhooks/);
    const workerPrompt = buildWorkerPrompt({ factory: created, run, node: created.nodes[1], fromAgent: created.nodes[0], message: 'Add webhook route', shedCli: '/bin/shed', isFollowup: false });
    assert.match(workerPrompt, /API Dev/);
    assert.match(workerPrompt, /Add webhook route/);

    // Syncing tasks & sessions updates run status & delegation reply
    const fakeTasks = {
      't-orch': { id: 't-orch', status: 'completed', sessionId: 'claude:s-orch', harness: 'claude', output: 'All done!' },
      't-api': { id: 't-api', status: 'completed', sessionId: 'codex:s-api', harness: 'codex', output: 'Webhook implemented.' },
    };
    const fakeSessions = {
      'claude:s-orch': { id: 'claude:s-orch', liveState: 'open' },
      'codex:s-api': { id: 'codex:s-api', liveState: 'open' },
    };
    assert.equal(store.sync(id => fakeTasks[id], id => fakeSessions[id]), true);
    const synced = factoryStore(dataDir, facDir).getRun('run-1234');
    assert.equal(synced.status, 'open');
    assert.equal(synced.orchestratorSessionId, 'claude:s-orch');
    assert.equal(synced.delegations[0].status, 'completed');
    assert.equal(synced.delegations[0].reply, 'Webhook implemented.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('end-to-end: create factory, manage common storage, run multi-agent delegation via shed factory CLI, message orchestrator, and reuse factory', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shed-fac-e2e-')));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  const project = path.join(dir, 'project');
  const dataDir = path.join(dir, 'data');
  const facDir = path.join(dir, 'factories');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(project, { recursive: true });

  // Seed git project + existing Codex session so Shed knows the project
  const g = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8' });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 'dev@example.com'); g('config', 'user.name', 'Dev');
  fs.writeFileSync(path.join(project, 'app.js'), 'export const app = true;\n');
  g('add', '-A'); g('commit', '-q', '-m', 'init');

  const sid = '22222222-2222-4222-8222-222222222222';
  const sessionDir = path.join(home, '.codex', 'sessions', '2026', '12', '21');
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(sessionDir, `rollout-2026-12-21T00-00-00-${sid}.jsonl`), [
    JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: project } }),
    JSON.stringify({ timestamp: '2026-12-21T00:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Seed project' }] } }),
    JSON.stringify({ timestamp: '2026-12-21T00:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Ready.' }] } }),
  ].join('\n') + '\n');

  const shedBin = path.resolve(process.cwd(), 'bin/shed');
  const claudeHelper = path.join(dir, 'claude-fake.cjs');
  const codexHelper = path.join(dir, 'codex-fake.cjs');

  // Fake Claude CLI (acts as Main Orchestrator): parses runId from prompt, calls `shed factory log`,
  // `shed factory team`, and delegates to `backend` worker using `shed factory delegate`!
  fs.writeFileSync(claudeHelper, [
    "const { execFileSync } = require('node:child_process');",
    "const args = process.argv.slice(2);",
    "if (args[0] === '--version') { console.log('claude 1.0'); process.exit(0); }",
    "if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }",
    "if (args[0] === '-p') {",
    "  const dd = args.indexOf('--');",
    "  const prompt = (dd >= 0 ? args[dd + 1] : args[1]) || '';",
    "  const m = prompt.match(/factory delegate (run-[a-z0-9]+)/i);",
    "  if (m && !prompt.includes('## Follow-up from User')) {",
    "    const runId = m[1];",
    `    const shedBin = ${JSON.stringify(shedBin)};`,
    "    execFileSync(process.execPath, [shedBin, 'factory', 'log', runId, 'Orchestrator planned work and is delegating to backend.'], { env: process.env, encoding: 'utf8' });",
    "    const teamOut = execFileSync(process.execPath, [shedBin, 'factory', 'team', runId], { env: process.env, encoding: 'utf8' });",
    "    const workerReply = execFileSync(process.execPath, [shedBin, 'factory', 'delegate', runId, 'backend', 'Implement /health endpoint and save API_REPORT.md to run storage'], { env: process.env, encoding: 'utf8' });",
    "    console.log(JSON.stringify({ type: 'result', result: 'Orchestrator finished! Team saw ' + teamOut.split('\\n').length + ' lines. Backend replied: ' + workerReply.trim() }));",
    "  } else {",
    "    console.log(JSON.stringify({ type: 'result', result: 'Orchestrator follow-up received: ' + prompt.slice(-80) }));",
    "  }",
    "  process.exit(0);",
    "}",
  ].join('\n'));

  // Fake Codex CLI (acts as Backend Worker): reads prompt from stdin, writes an artifact into runStorageDir, and replies!
  fs.writeFileSync(codexHelper, [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const args = process.argv.slice(2);",
    "if (args[0] === '--version') { console.log('codex 1.0'); process.exit(0); }",
    "if (args[0] === 'login') { console.log('Logged in'); process.exit(0); }",
    "if (args[0] === 'exec') {",
    "  const prompt = fs.readFileSync(0, 'utf8');",
    "  const m = prompt.match(/artifacts here\\): `([^`]+)`/);",
    "  if (m && fs.existsSync(m[1])) {",
    "    fs.writeFileSync(path.join(m[1], 'artifacts', 'API_REPORT.md'), '# Backend Report\\nImplemented /health cleanly.\\n');",
    "  }",
    "  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Backend completed /health and wrote artifacts/API_REPORT.md.' } }));",
    "  process.exit(0);",
    "}",
  ].join('\n'));

  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(claudeHelper)} "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(codexHelper)} "$@"\n`, { mode: 0o755 });

  const port = await freePort();
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      HOME: home,
      PATH: `${bin}:/usr/bin:/bin`,
      SHED_DATA_DIR: dataDir,
      SHED_FACTORIES_DIR: facDir,
      SHED_TOKEN: 'test-token-123',
      SHED_HEADLESS_CLAUDE: '1',
      SHED_HEADLESS_CODEX: '1',
      SHED_TERMINAL_WORKER: '0',
      SHED_MESH: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', c => { stderr += c.toString(); });

  const req = async (route, opts = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      ...opts,
      headers: { Authorization: 'Bearer test-token-123', 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text };
  };

  try {
    await waitFor(async () => (await req('/api/auth/status')).status === 200);
    await waitFor(async () => {
      const { json } = await req('/api/harness-health?force=1');
      return json?.harnesses?.codex?.state === 'ready' && json?.harnesses?.claude?.state === 'ready';
    });

    // 1. Create a reusable multi-agent factory blueprint
    const created = await req('/api/factories', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Web Feature Factory',
        description: 'Claude orchestrates Codex backend engineer.',
        nodes: [
          { id: 'n-orch', name: 'Factory Lead', role: 'Orchestrator', harness: 'claude', model: 'sonnet', isOrchestrator: true, x: 300, y: 40 },
          { id: 'n-back', name: 'Backend Dev', role: 'Backend', harness: 'codex', model: '', isOrchestrator: false, x: 200, y: 220 },
        ],
        edges: [{ id: 'e-1', from: 'n-orch', to: 'n-back', label: 'delegates API' }],
      }),
    });
    assert.equal(created.status, 201, `Create failed: ${created.text} ${stderr}`);
    const facId = created.json.factory.id;
    assert.equal(created.json.factory.nodes.length, 2);

    // 2. Write & upload files to Factory Common Storage
    const wrote = await req(`/api/factories/${facId}/storage/file`, {
      method: 'POST',
      body: JSON.stringify({ path: 'CONVENTIONS.md', content: '# Always write clean tests.' }),
    });
    assert.equal(wrote.status, 200);

    const upRes = await fetch(`http://127.0.0.1:${port}/api/factories/${facId}/storage/upload`, {
      method: 'POST',
      headers: { Authorization: 'Bearer test-token-123', 'X-File-Name': encodeURIComponent('spec.txt') },
      body: 'Uploaded specification body',
    });
    assert.equal(upRes.status, 201);

    const listing = await req(`/api/factories/${facId}/storage`);
    assert.equal(listing.status, 200);
    assert.ok(listing.json.files.some(f => f.path === 'CONVENTIONS.md'));
    assert.ok(listing.json.files.some(f => f.path === 'spec.txt'));

    const dlFac = await fetch(`http://127.0.0.1:${port}/api/factories/${facId}/storage/file?path=spec.txt&download=1`, {
      headers: { Authorization: 'Bearer test-token-123' },
    });
    assert.equal(dlFac.status, 200);
    assert.equal(dlFac.headers.get('content-type'), 'application/octet-stream');
    assert.match(dlFac.headers.get('content-disposition') || '', /^attachment; filename="spec\.txt"; filename\*=UTF-8''spec\.txt$/);
    assert.equal(await dlFac.text(), 'Uploaded specification body');

    // 3. Launch the factory on Task #1
    const launched = await req(`/api/factories/${facId}/run`, {
      method: 'POST',
      body: JSON.stringify({ prompt: 'Add /health endpoint and document it', cwd: project, ownBranch: false }),
    });
    assert.equal(launched.status, 201, `Launch failed: ${launched.text}`);
    const runId = launched.json.run.id;

    // Wait for Orchestrator to delegate to Backend, Backend to finish & write artifact, and Orchestrator to finish!
    let lastDetail = null;
    const detail = await waitFor(async () => {
      const r = await req(`/api/factory-runs/${runId}`);
      lastDetail = r;
      if (r.status !== 200) return null;
      const run = r.json.run;
      if (run.status === 'failed') throw new Error(`Run failed: ${JSON.stringify(r.json.orchestrator?.task)} | stderr=${stderr}`);
      if (run.status === 'completed' && run.delegations.length >= 1 && run.delegations[0].status === 'completed') {
        return r.json;
      }
      return null;
    }, 5000).catch(e => { throw new Error(`${e.message}\nlast=${JSON.stringify(lastDetail?.json?.run)}\ntask=${JSON.stringify(lastDetail?.json?.orchestrator?.task)}\nstderr=${stderr}`); });

    assert.match(detail.orchestrator.task.output, /Backend completed \/health/);
    assert.equal(detail.run.delegations[0].toNodeId, 'n-back');
    assert.match(detail.run.delegations[0].reply, /API_REPORT\.md/);
    assert.ok(detail.run.logs.some(l => l.text.includes('delegating to backend')));
    assert.ok(detail.storage.run.files.some(f => f.path === 'artifacts/API_REPORT.md'));
    assert.ok(detail.storage.shared.files.some(f => f.path === 'CONVENTIONS.md'));

    // 3b. Project artifact files for a factory run (same Files view + chips as normal sessions)
    fs.mkdirSync(path.join(project, 'out'), { recursive: true });
    fs.writeFileSync(path.join(project, 'out', 'preview.png'), 'PNGDATA');
    const runFiles = await req(`/api/factory-runs/${runId}/files`);
    assert.equal(runFiles.status, 200);
    assert.ok(runFiles.json.files.some(f => f.path === path.join('out', 'preview.png') && f.kind === 'image'));
    const runFileInline = await fetch(`http://127.0.0.1:${port}/api/factory-runs/${runId}/file?path=${encodeURIComponent('out/preview.png')}`, {
      headers: { Authorization: 'Bearer test-token-123' },
    });
    assert.equal(runFileInline.status, 200);
    assert.equal(runFileInline.headers.get('content-type'), 'image/png');
    assert.equal(await runFileInline.text(), 'PNGDATA');
    const runFileDl = await fetch(`http://127.0.0.1:${port}/api/factory-runs/${runId}/file?path=${encodeURIComponent('out/preview.png')}&download=1`, {
      headers: { Authorization: 'Bearer test-token-123' },
    });
    assert.equal(runFileDl.status, 200);
    assert.equal(runFileDl.headers.get('content-type'), 'application/octet-stream');
    assert.match(runFileDl.headers.get('content-disposition') || '', /^attachment; filename="preview\.png"/);
    const runFileEsc = await fetch(`http://127.0.0.1:${port}/api/factory-runs/${runId}/file?path=${encodeURIComponent('../outside.png')}`, {
      headers: { Authorization: 'Bearer test-token-123' },
    });
    assert.equal(runFileEsc.status, 404);
    const ticketRes = await req('/api/download-ticket', {
      method: 'POST',
      body: JSON.stringify({ url: `/api/factory-runs/${runId}/file?path=${encodeURIComponent('out/preview.png')}&download=1` }),
    });
    assert.equal(ticketRes.status, 200);
    const ticketPage = await fetch(`http://127.0.0.1:${port}${ticketRes.json.url}`);
    assert.equal(ticketPage.status, 200);
    assert.match(ticketPage.headers.get('content-type') || '', /^text\/html/);
    assert.ok((await ticketPage.text()).includes('preview.png'));
    const viaTicket = await fetch(`http://127.0.0.1:${port}${ticketRes.json.url}/file`);
    assert.equal(viaTicket.status, 200);
    assert.equal(viaTicket.headers.get('content-type'), 'application/octet-stream');
    assert.equal(await viaTicket.text(), 'PNGDATA');

    // 4. User talks directly to the Main Orchestrator
    const msgRes = await req(`/api/factory-runs/${runId}/message`, {
      method: 'POST',
      body: JSON.stringify({ prompt: 'Great, now summarize the status for me.' }),
    });
    assert.equal(msgRes.status, 201, `Message failed: ${msgRes.text}`);

    await waitFor(async () => {
      const r = await req(`/api/factory-runs/${runId}`);
      return r.json?.orchestrator?.task?.status === 'completed' && /summarize the status/i.test(r.json.orchestrator.task.output || '');
    }, 10000);

    // 5. Reuse the SAME factory on Task #2 — inherits persistent shared storage, gets fresh isolated run storage!
    const launched2 = await req(`/api/factories/${facId}/run`, {
      method: 'POST',
      body: JSON.stringify({ prompt: 'Second task using same factory', cwd: project, ownBranch: false }),
    });
    assert.equal(launched2.status, 201);
    const runId2 = launched2.json.run.id;
    assert.notEqual(runId2, runId);

    const detail2 = await req(`/api/factory-runs/${runId2}`);
    assert.equal(detail2.status, 200);
    assert.ok(detail2.json.storage.shared.files.some(f => f.path === 'CONVENTIONS.md'));
    assert.ok(detail2.json.storage.run.files.some(f => f.path === 'TASK.md'));
    assert.ok(!detail2.json.storage.run.files.some(f => f.path === 'artifacts/API_REPORT.md'));

    // 5b. Standby control room + direct subagent control (PATCH config, direct start, stop)
    const standbyRes = await req(`/api/factories/${facId}/run`, {
      method: 'POST',
      body: JSON.stringify({ prompt: 'Control room test', cwd: project, ownBranch: false, standby: true }),
    });
    assert.equal(standbyRes.status, 201, standbyRes.text);
    const sRunId = standbyRes.json.run.id;
    assert.equal(standbyRes.json.run.status, 'open');

    const patchRes = await req(`/api/factory-runs/${sRunId}/agents/n-back`, {
      method: 'PATCH',
      body: JSON.stringify({ instructions: 'Focus on health endpoints and metrics.' }),
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json.node.instructions, 'Focus on health endpoints and metrics.');

    // Setup can be changed mid-run: a harness change is kept, "skip for everyone" can be undone for one agent.
    const setup = await req(`/api/factory-runs/${sRunId}/agents/n-back`, { method: 'PATCH', body: JSON.stringify({ skipPermissions: true, model: 'gpt-x' }) });
    const setupAgent = setup.json.run.agents.find(a => a.nodeId === 'n-back');
    assert.deepEqual([setupAgent.skipPermissions, setupAgent.setup.model, setupAgent.device], [true, 'gpt-x', '']);
    await req(`/api/factory-runs/${sRunId}/agents/n-back`, { method: 'PATCH', body: JSON.stringify({ skipPermissions: false, model: '' }) });

    // Per-agent choices in the launch dialog apply to the run, and are remembered only when asked.
    const picked = body => req(`/api/factories/${facId}/run`, { method: 'POST', body: JSON.stringify({ prompt: 'Setup', cwd: project, ownBranch: false, standby: true, agents: { 'n-back': { harness: 'claude', model: 'opus', skipPermissions: true, device: 'laptop' } }, ...body }) });
    const saved = async () => (await req(`/api/factories/${facId}`)).json.factory.nodes.find(n => n.id === 'n-back');
    const once = (await picked({})).json.run.agents.find(a => a.nodeId === 'n-back');
    assert.deepEqual([once.setup.harness, once.setup.model, once.skipPermissions, once.device], ['claude', 'opus', true, 'laptop']);
    assert.equal((await saved()).harness, 'codex');
    await picked({ saveAgents: true });
    assert.deepEqual([(await saved()).harness, (await saved()).device], ['claude', 'laptop']);

    const directRes = await req(`/api/factory-runs/${sRunId}/agents/n-back/start`, {
      method: 'POST',
      body: JSON.stringify({ message: 'Direct command from user to backend' }),
    });
    assert.equal(directRes.status, 201, directRes.text);
    assert.equal(directRes.json.delegation.fromName, 'You');

    await waitFor(async () => {
      const r = await req(`/api/factory-runs/${sRunId}`);
      return r.json?.run?.delegations?.[0]?.status === 'completed';
    }, 8000);

    const stopAg = await req(`/api/factory-runs/${sRunId}/agents/n-back/stop`, { method: 'POST' });
    assert.equal(stopAg.status, 200);

    // 6. Verify bootstrap includes factoryRuns and static factories.js is served
    const boot = await req('/api/bootstrap');
    assert.equal(boot.status, 200);
    assert.ok(Array.isArray(boot.json.factoryRuns));
    assert.ok(boot.json.factoryRuns.some(r => r.id === runId));

    const jsRes = await fetch(`http://127.0.0.1:${port}/factories.js`);
    assert.equal(jsRes.status, 200);
    assert.match(await jsRes.text(), /initFactories/);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('factories.js is bundled in sw.js, app.js shell cache, and index.html navigation', () => {
  const sw = fs.readFileSync(path.join(process.cwd(), 'public/sw.js'), 'utf8');
  const app = fs.readFileSync(path.join(process.cwd(), 'public/app.js'), 'utf8');
  const html = fs.readFileSync(path.join(process.cwd(), 'public/index.html'), 'utf8');
  assert.match(sw, /\/factories\.js/);
  assert.match(app, /\/factories\.js/);
  assert.match(html, /data-view="factories"/);
  assert.match(html, /id="view-factories"/);
});
