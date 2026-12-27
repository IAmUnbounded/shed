import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { factoryRemote, mergeBack, snapshot } from '../server/factory-remote.js';
import { applyAgentSetup, buildWorkerPrompt, normalizeBlueprint } from '../server/factories.js';
import { packTar, mergeTar } from '../server/mesh.js';

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shed-fac-remote-')));
const until = async fn => { for (let i = 0; i < 200; i++) { if (fn()) return; await new Promise(r => setTimeout(r, 20)); } throw new Error('Timed out.'); };

// Another device, played by a second folder on this one: files really travel as tar streams.
function fakeDevice(home, { oldShed = false } = {}) {
  const sent = [], there = new Map(), cancelled = [];
  const target = { name:'laptop', home, harnesses:['claude', 'codex'], shed:true };
  const mesh = {
    async requireShed(name) { if (name !== 'laptop') throw new Error(`There is no device called "${name}".`); return target; },
    async pushLocal(abs, _device, dest, { exclude = [] } = {}) { await mergeTar(packTar(abs, { exclude }).stdout, dest); },
  };
  async function peerRequest(_target, route, { method = 'GET', json } = {}) {
    const url = new URL(route, 'http://x'), fail = (message, status) => { throw Object.assign(new Error(message), { status }); };
    if (url.pathname === '/mesh/v1/files/list') return fs.existsSync(url.searchParams.get('path')) ? { entries:[] } : fail('does not exist', 404);
    if (url.pathname === '/mesh/v1/files/pack') return { stream:packTar(url.searchParams.get('path')).stdout };
    if (url.pathname === '/mesh/v1/tasks' && method === 'POST') { const task = { id:`t${sent.length + 1}`, status:'running', harness:'codex', cwd:json.cwd }; sent.push(json); there.set(task.id, task); return { task }; }
    if (url.pathname.endsWith('/cancel')) { if (oldShed) fail('Not found.', 404); cancelled.push(url.pathname.split('/').at(-2)); return {}; }
    if (url.pathname.endsWith('/end')) { cancelled.push(url.pathname); return {}; }
    return { task:there.get(url.pathname.split('/').at(-1)) || fail('Task not found.', 404) };
  }
  return { mesh, peerRequest, target, sent, there, cancelled };
}
function setup(options) {
  const dir = temp(), home = path.join(dir, 'mac'), far = path.join(dir, 'laptop');
  const run = { id:'run-1', factoryId:'fac-1', cwd:path.join(home, 'app'), project:path.join(home, 'app'), runStorageDir:path.join(home, 'store', 'run-1'), storageDir:path.join(home, 'store', 'shared') };
  for (const d of [run.cwd, run.runStorageDir, run.storageDir, far]) fs.mkdirSync(d, { recursive:true });
  fs.writeFileSync(path.join(run.cwd, 'main.js'), 'code');
  fs.mkdirSync(path.join(run.cwd, 'node_modules')); fs.writeFileSync(path.join(run.cwd, 'node_modules', 'x'), 'x');
  fs.writeFileSync(path.join(run.runStorageDir, 'BOARD.md'), 'plan');
  const tasks = [], device = fakeDevice(far, options);
  const remote = factoryRemote({ mesh:device.mesh, peerRequest:device.peerRequest, tasks:() => tasks, save() {}, home });
  const start = extra => remote.start({ run, target:device.target, harness:'codex', model:'gpt', prompt:'Build it', title:'Build it', skipPermissions:true, buildPrompt:there => `${there.runStorageDir}\n${there.localize(`Read ${run.runStorageDir}/BOARD.md and ${run.cwd}/main.js`)}`, ...extra });
  return { dir, far, run, tasks, device, remote, start };
}

test('an agent on another device gets the project, storage, setup and its own paths, and its files come back', async () => {
  const { dir, far, run, device, remote, start } = setup();
  try {
    const task = start();
    assert.equal(task.status, 'running');
    await until(() => task.remote.taskId);
    const [sent] = device.sent;
    assert.deepEqual([sent.harness, sent.model, sent.skipPermissions, sent.cwd], ['codex', 'gpt', true, path.join(far, 'app')]);
    assert.ok(!sent.agentPrompt.includes(run.cwd) && !sent.agentPrompt.includes(run.runStorageDir));
    assert.equal(fs.readFileSync(path.join(far, 'app', 'main.js'), 'utf8'), 'code');
    assert.ok(!fs.existsSync(path.join(far, 'app', 'node_modules')));

    const store = path.join(far, 'Shed Workspaces', 'Factory Storage', 'fac-1', task.id, 'run-1');
    assert.equal(fs.readFileSync(path.join(store, 'BOARD.md'), 'utf8'), 'plan');
    fs.writeFileSync(path.join(store, 'REPORT.md'), 'done there');
    fs.writeFileSync(path.join(run.runStorageDir, 'BOARD.md'), 'plan, updated here meanwhile');
    Object.assign(device.there.get('t1'), { status:'completed', output:'All built.', sessionId:'codex:abc' });
    await remote.poll();
    assert.equal(task.status, 'completed');
    assert.equal(task.output, 'All built.');
    assert.equal(task.remote.sessionId, 'codex:abc');
    assert.equal(fs.readFileSync(path.join(run.runStorageDir, 'REPORT.md'), 'utf8'), 'done there');
    assert.equal(fs.readFileSync(path.join(run.runStorageDir, 'BOARD.md'), 'utf8'), 'plan, updated here meanwhile');

    const next = start({ sessionId:'codex:abc' });
    await until(() => next.remote.taskId);
    assert.equal(device.sent[1].sessionId, 'codex:abc');
    assert.equal(device.sent[1].harness, undefined);
  } finally { fs.rmSync(dir, { recursive:true, force:true }); }
});

test('stopping reaches the other device, and says so when it cannot', async () => {
  const now = setup(), old = setup({ oldShed:true });
  try {
    const task = now.start();
    await until(() => task.remote.taskId);
    await now.remote.cancel(task);
    assert.equal(task.status, 'cancelled');
    assert.deepEqual(now.device.cancelled, ['t1']);

    const stuck = old.start();
    await until(() => stuck.remote.taskId);
    await assert.rejects(old.remote.cancel(stuck), /too old to stop/);
    assert.equal(stuck.status, 'running');
  } finally { for (const x of [now, old]) fs.rmSync(x.dir, { recursive:true, force:true }); }
});

test('a harness the device does not have is refused, and a lost send is reported after a restart', async () => {
  const { dir, tasks, remote } = setup();
  try {
    await assert.rejects(remote.device('laptop', 'gemini'), /not ready on laptop/);
    const emptyMesh = { async requireShed() { return { name:'empty', harnesses:[], shed:true }; } };
    const emptyRemote = factoryRemote({ mesh:emptyMesh, peerRequest:async () => ({}), tasks:() => [], save() {} });
    await assert.rejects(emptyRemote.device('empty', 'auto'), /No coding agent is ready/);
    const orphan = { id:'x', delivery:'remote', status:'running', remote:{ device:'laptop', taskId:'' } };
    tasks.push(orphan);
    await remote.poll();
    assert.equal(orphan.status, 'failed');
  } finally { fs.rmSync(dir, { recursive:true, force:true }); }
});

test('files changed on both devices are both kept', () => {
  const dir = temp(), here = path.join(dir, 'here'), back = path.join(dir, 'back');
  try {
    for (const d of [here, back]) { fs.mkdirSync(d); fs.writeFileSync(path.join(d, 'SPEC.md'), 'v1'); }
    const base = snapshot(here);
    fs.writeFileSync(path.join(here, 'SPEC.md'), 'mine');
    fs.writeFileSync(path.join(back, 'SPEC.md'), 'theirs');
    fs.symlinkSync('/etc/hosts', path.join(back, 'link.txt'));
    assert.deepEqual(mergeBack(back, here, base, 'laptop'), ['SPEC (from laptop).md']);
    assert.equal(fs.readFileSync(path.join(here, 'SPEC.md'), 'utf8'), 'mine');
    assert.ok(!fs.existsSync(path.join(here, 'link.txt')));
  } finally { fs.rmSync(dir, { recursive:true, force:true }); }
});

test('agents keep their device, and the lead always stays on this one', () => {
  const bp = normalizeBlueprint({ name:'F', nodes:[
    { id:'a', name:'Lead', isOrchestrator:true, device:'laptop' }, { id:'b', name:'Dev', device:'Laptop', harness:'codex' }, { id:'c', name:'Bad', device:'../x' },
  ] });
  assert.deepEqual(bp.nodes.map(n => n.device), ['', 'laptop', '']);
  const node = applyAgentSetup({ ...bp.nodes[1] }, { device:'', harness:'nope', model:'m', skipPermissions:true });
  assert.deepEqual([node.device, node.harness, node.model, node.skipPermissions], ['', 'codex', 'm', true]);
  const prompt = buildWorkerPrompt({ factory:{ name:'F' }, run:{ id:'r', nodes:bp.nodes, edges:[{ from:'b', to:'c' }], runStorageDir:'/r', storageDir:'/s' }, node:bp.nodes[1], message:'go', shedCli:'shed', remote:{ device:'laptop', cwd:'/there' } });
  assert.match(prompt, /You run on laptop/);
  assert.ok(!prompt.includes('shed factory'));
});
