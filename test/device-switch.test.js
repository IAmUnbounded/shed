import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deviceSwitch } from '../server/device-switch.js';
import { continues } from '../server/mesh-api.js';
import { packTar, mergeTar } from '../server/mesh.js';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'switch-')));
// The other device is a second home folder on this disk.
function setup(session = {}) {
  const home = tmp(), far = tmp(), calls = [];
  const cwd = path.join(home, 'code', 'app');
  fs.mkdirSync(cwd, { recursive:true }); fs.writeFileSync(path.join(cwd, 'a.txt'), 'mac');
  const laptop = { name:'laptop', shed:true, home:far, kind:'agent', harnesses:['claude'] };
  const own = { id:'claude:1', harness:'claude', liveState:'open', cwd, ...session };
  const mesh = {
    requireShed:async name => name === 'laptop' ? laptop : { self:true, name:'mac' },
    pushLocal:async (abs, to, dest, opts) => { calls.push(['push', dest, opts.exclude.includes('.git')]); await mergeTar(packTar(abs, opts).stdout, dest); },
    handoffPush:async input => { calls.push(['handoff', input]); return { sessionId:'claude:1', task:{ id:'t1' } }; },
  };
  const peerRequest = async (peer, route, options = {}) => {
    const url = new URL(route, 'http://x');
    if (url.pathname === '/mesh/v1/files/list') { if (!fs.existsSync(url.searchParams.get('path'))) throw Object.assign(new Error('missing'), { status:404 }); return {}; }
    if (url.pathname === '/mesh/v1/files/pack') return { stream:packTar(url.searchParams.get('path')).stdout };
    if (url.pathname.startsWith('/mesh/v1/sessions/')) return { session:{ ...own, cwd:path.join(far, 'code', 'app') } };
    calls.push([url.pathname, options.json]);
    return url.pathname === '/mesh/v1/handoff' ? { sessionId:'claude:1', task:{ id:'t2' } } : { task:{ id:'t3' } };
  };
  const moves = deviceSwitch({ mesh, sessions:() => [own], endOwn:async s => { calls.push(['end', s.id]); }, roots:() => [home], home, peerRequest });
  return { home, far, cwd, calls, moves };
}
const quiet = () => {};

test('switching sends the project when it is missing, moves the conversation, then closes the old copy', async () => {
  const { far, calls, moves } = setup();
  const result = await moves.move({ from:'', to:'laptop', sessionId:'claude:1', prompt:'go on' }, quiet);
  assert.equal(fs.readFileSync(path.join(far, 'code/app/a.txt'), 'utf8'), 'mac');
  assert.deepEqual(calls.map(c => c[0]), ['push', 'handoff', 'end']);
  assert.equal(calls[1][1].bringFolder, false);
  assert.deepEqual([result.device, result.self, result.sessionId, result.copied], ['laptop', false, 'claude:1', true]);
});

test('a project that is already there is left alone unless asked, and newer files there stay', async () => {
  const { cwd, far, moves } = setup();
  const there = path.join(far, 'code/app');
  fs.mkdirSync(path.join(there, '.git'), { recursive:true }); fs.writeFileSync(path.join(there, '.git/HEAD'), 'theirs');
  fs.mkdirSync(path.join(cwd, '.git')); fs.writeFileSync(path.join(cwd, '.git/HEAD'), 'ours');
  fs.writeFileSync(path.join(there, 'a.txt'), 'old'); fs.writeFileSync(path.join(cwd, 'b.txt'), 'older'); fs.writeFileSync(path.join(there, 'b.txt'), 'newer');
  const at = (file, s) => fs.utimesSync(file, s, s);
  at(path.join(there, 'a.txt'), 1000); at(path.join(cwd, 'a.txt'), 2000); at(path.join(cwd, 'b.txt'), 1000); at(path.join(there, 'b.txt'), 2000);
  const read = name => fs.readFileSync(path.join(there, name), 'utf8');
  assert.equal((await moves.move({ to:'laptop', sessionId:'claude:1' }, quiet)).copied, false);
  assert.equal(read('a.txt'), 'old');
  await moves.move({ to:'laptop', sessionId:'claude:1', updateFiles:true }, quiet);
  assert.deepEqual([read('a.txt'), read('b.txt'), read('.git/HEAD')], ['mac', 'newer', 'theirs']);
});

test('switching back brings the work done there, without node_modules', async () => {
  const { cwd, far, calls, moves } = setup();
  const there = path.join(far, 'code/app');
  fs.mkdirSync(path.join(there, 'node_modules'), { recursive:true }); fs.writeFileSync(path.join(there, 'node_modules/x'), 'x'); fs.writeFileSync(path.join(there, 'new.txt'), 'laptop');
  const result = await moves.move({ from:'laptop', to:'', sessionId:'claude:1', updateFiles:true }, quiet);
  assert.equal(fs.readFileSync(path.join(cwd, 'new.txt'), 'utf8'), 'laptop');
  assert.equal(fs.existsSync(path.join(cwd, 'node_modules')), false);
  assert.equal(result.self, true);
  assert.deepEqual(calls.map(c => c[0]), ['/mesh/v1/handoff', '/mesh/v1/s/claude%3A1/end']);
});

test('a session that is busy, or already there, does not move', async () => {
  for (const liveState of ['working', 'asking']) {
    const { calls, moves } = setup({ liveState });
    await assert.rejects(moves.move({ to:'laptop', sessionId:'claude:1' }, quiet), /still working|waiting for your answer/);
    assert.equal(calls.length, 0);
  }
  await assert.rejects(setup().moves.move({ to:'', sessionId:'claude:1' }, quiet), /already on/);
});

test('a new session starts in the same project there, with an agent that device has', async () => {
  const { cwd, far, calls, moves } = setup();
  await assert.rejects(moves.start({ device:'laptop', prompt:'x', harness:'gemini' }, quiet), /Gemini is not ready on laptop/);
  await assert.rejects(moves.start({ device:'laptop', prompt:'x', mode:'plan' }, quiet), /Plan mode/);
  await moves.start({ device:'laptop', prompt:'hi', harness:'claude', cwd, skipPermissions:true }, quiet);
  assert.deepEqual(calls.at(-1), ['/mesh/v1/tasks', { prompt:'hi', harness:'claude', model:'', mode:'build', cwd:path.join(far, 'code/app'), skipPermissions:true }]);
  await moves.start({ device:'laptop', prompt:'hi', workspace:'../my app' }, quiet);
  assert.equal(calls.at(-1)[1].cwd, path.join(far, 'Shed Workspaces', 'my app'));
});

test('a job reports how it ended', async () => {
  const { moves } = setup();
  const job = moves.run('move', { to:'', sessionId:'claude:1' });
  assert.equal(job.status, 'running');
  await job.done;
  assert.deepEqual([moves.get(job.id).status, /already on/.test(moves.get(job.id).error)], ['failed', true]);
  assert.throws(() => moves.get('nope'), /restarted/);
});

test('rejects prototype job kinds and empty harnesses on self target', async () => {
  const { moves } = setup();
  assert.throws(() => moves.run('constructor', {}), err => err.status === 404);
  const emptySelf = deviceSwitch({
    mesh: { requireShed: async name => name === 'laptop' ? { name:'laptop', shed:true, home:'/far', harnesses:['claude'] } : { self:true, name:'mac', harnesses:[] } },
    sessions: () => [{ id:'claude:1', harness:'claude', liveState:'open', cwd:'/far/app' }],
    endOwn: async () => {},
    peerRequest: async () => ({ session:{ id:'claude:1', harness:'claude', liveState:'open', cwd:'/far/app' } }),
  });
  await assert.rejects(emptySelf.move({ from:'laptop', to:'', sessionId:'claude:1' }, quiet), err => err.status === 409 && /No coding agent is ready/.test(err.message));
});

test('a transcript replaces an older copy of itself, not one that went on by itself', () => {
  const line = (type, uuid) => JSON.stringify({ type, uuid });
  const ours = [line('user', 'a'), line('assistant', 'b'), line('user', 'exit-note')].join('\n');
  assert.equal(continues(ours, [line('user', 'a'), line('assistant', 'b'), line('assistant', 'c')].join('\n')), true);
  assert.equal(continues([ours, line('assistant', 'z')].join('\n'), [line('user', 'a'), line('assistant', 'b'), line('assistant', 'c')].join('\n')), false);
});
