import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { mapPath, pathStyle, unpackTar, peerRequest as realPeerRequest, PROJECT_EXCLUDES } from './mesh.js';
import { resolveStoragePath } from './factories.js';

// Factory agents that run on another device of the tailnet. Shed there starts and runs the agent; here it is a normal
// task (delivery 'remote') that follows that device's task, so delegations, replies and the live monitor work the same.
// The factory's storage folders are copied there before each assignment, and what the agent changed in them is copied
// back before the assignment counts as finished.

const err = (message, status = 400) => Object.assign(new Error(message), { status });
const LOST_AFTER = 30 * 60 * 1000; // a device that cannot be reached for this long has lost the assignment
const hashFile = file => crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');

function eachFile(root, visit, dir = root, depth = 0) {
  if (depth > 8) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes:true })) {
    if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) eachFile(root, visit, full, depth + 1);
    else if (entry.isFile()) visit(path.relative(root, full).split(path.sep).join('/'), full);
  }
}
export function snapshot(root) {
  const out = {};
  if (fs.existsSync(root) && !fs.lstatSync(root).isSymbolicLink()) eachFile(root, (rel, full) => { out[rel] = hashFile(full); });
  return out;
}
// Brings back only what the other device changed. A file that changed here meanwhile is kept, and the other version is
// saved next to it with the device's name.
export function mergeBack(received, local, base, device) {
  const changed = [];
  let st;
  try { st = fs.lstatSync(received); } catch { return changed; }
  if (st.isSymbolicLink() || !st.isDirectory()) return changed;
  eachFile(received, (rel, full) => {
    const hash = hashFile(full);
    if (hash === base[rel]) return;
    const target = resolveStoragePath(local, rel);
    if (!target) return;
    let dest = target;
    if (fs.existsSync(target.full)) {
      const mine = hashFile(target.full);
      if (mine === hash) return;
      if (mine !== base[rel]) {
        const ext = path.posix.extname(rel);
        dest = resolveStoragePath(local, `${rel.slice(0, rel.length - ext.length)} (from ${device})${ext}`);
        if (!dest) return;
      }
    }
    fs.mkdirSync(path.dirname(dest.full), { recursive:true, mode:0o700 });
    fs.copyFileSync(full, dest.full);
    changed.push(dest.rel);
  });
  return changed;
}

// `mesh` finds devices and pushes folders; `save` persists tasks; `onChange` runs after any task here changes.
export function factoryRemote({ mesh, tasks, save, onChange = () => {}, home = os.homedir(), peerRequest = realPeerRequest }) {
  const starting = new Set(), finishing = new Set(), projects = new Map();
  const patch = (task, values) => { Object.assign(task, values, { updatedAt:new Date().toISOString() }); save(); onChange(task); };

  async function device(name, harness = 'auto') {
    const target = await mesh.requireShed(name);
    if (target.self) return null;
    const ready = target.harnesses || [];
    if (!ready.length) throw err(`No coding agent is ready on ${target.name}.`, 409);
    if (harness !== 'auto' && !ready.includes(harness)) throw err(`${harness} is not ready on ${target.name}. It has: ${ready.join(', ')}.`, 409);
    return target;
  }

  // The run's project on that device: the folder at the same place in its home if it is there, or else a copy.
  function projectOn(target, run) {
    const key = `${run.id}:${target.name}`;
    if (!projects.has(key)) projects.set(key, (async () => {
      const source = run.project || run.cwd;
      const cwd = mapPath(source, home, target.home);
      const there = await peerRequest(target, `/mesh/v1/files/list?${new URLSearchParams({ path:cwd })}`).then(() => true, error => { if (error.status === 404) return false; throw error; });
      if (!there) {
        const gitFile = fs.statSync(path.join(source, '.git'), { throwIfNoEntry:false })?.isFile();
        await mesh.pushLocal(source, target, pathStyle(cwd).dirname(cwd), { onExists:'merge', exclude:[...PROJECT_EXCLUDES, ...(gitFile ? ['.git'] : [])] });
      }
      return { cwd, copied:!there };
    })().catch(error => { projects.delete(key); throw error; }));
    return projects.get(key);
  }

  async function dispatch(task, target, { run, buildPrompt, sessionId, ownBranch }) {
    const project = await projectOn(target, run);
    const join = pathStyle(target.home).join;
    // Each task gets its own remote storage folder so parallel workers never race and clock skew / deletions stay clean.
    const base = join(target.home, 'Shed Workspaces', 'Factory Storage', run.factoryId, task.id);
    const dirs = [run.runStorageDir, run.storageDir].filter(d => d && fs.existsSync(d)).map(local => ({ local, remote:join(base, path.basename(local)), base:snapshot(local) }));
    for (const dir of dirs) await mesh.pushLocal(dir.local, target, base, { onExists:'overwrite' });
    if (task.status !== 'running') {
      peerRequest(target, '/mesh/v1/files/remove', { method:'POST', json:{ path:base } }).catch(() => {});
      return; // stopped while the files were on their way
    }
    // Paths in the assignment point at this device; the agent needs its own.
    const swaps = [...dirs.map(d => [d.local, d.remote]), [run.cwd, project.cwd], [run.project, project.cwd]].filter(([from]) => from).sort((a, b) => b[0].length - a[0].length);
    const cwdHint = ownBranch ? 'your current working directory' : project.cwd;
    const agentPrompt = buildPrompt({ device:target.name, cwd:cwdHint, runStorageDir:join(base, path.basename(run.runStorageDir)), storageDir:join(base, path.basename(run.storageDir)), localize:text => swaps.reduce((t, [from, to]) => t.split(from).join(to), text) });
    const started = await peerRequest(target, '/mesh/v1/tasks', { method:'POST', timeout:60000, json:{
      prompt:task.prompt, agentPrompt, model:task.model || '', skipPermissions:task.remote.skipPermissions,
      ...(sessionId ? { sessionId } : { harness:task.remote.harness, cwd:project.cwd, ownBranch }),
    } });
    if (!started.task) throw err(`${target.name} queued this instead of starting it. Try again when that session is idle.`, 409);
    Object.assign(task.remote, { taskId:started.task.id, dirs, storageBase:base });
    if (task.status !== 'running') {
      await cancel(task).catch(() => {}); // stopped while that device was starting it
      return;
    }
    patch(task, { harness:started.task.harness || task.harness, model:started.task.model || task.model, cwd:started.task.cwd || project.cwd, output:`Running on ${target.name}${project.copied ? ' (project folder copied there)' : ''}.` });
  }

  // Starts an assignment and returns its task at once; copying files and starting the agent goes on in the background.
  function start({ run, target, harness, model, prompt, title, skipPermissions, sessionId = '', ownBranch = false, buildPrompt }) {
    const now = new Date().toISOString();
    const shown = harness !== 'auto' ? harness : target.harnesses?.[0] || 'claude';
    const task = {
      id:crypto.randomUUID(), prompt, title, mode:'build', status:'running', delivery:'remote', harness:shown, model:model || '', sessionId:null, cwd:run.cwd,
      routeReason:`Runs on ${target.name}, chosen for this agent.`, routeSource:'selected', modelReason:'', modelSource:model ? 'selected' : '',
      remote:{ device:target.name, harness, skipPermissions, sessionId, taskId:'', seenAt:Date.now() },
      output:`Sending files to ${target.name}…`, error:'', createdAt:now, updatedAt:now,
    };
    tasks().unshift(task); save();
    starting.add(task.id);
    dispatch(task, target, { run, buildPrompt, sessionId, ownBranch })
      .catch(error => { if (task.status === 'running') patch(task, { status:'failed', error:`${target.name}: ${error.message}` }); })
      .finally(() => starting.delete(task.id));
    return task;
  }

  async function finish(task, target, there) {
    if (finishing.has(task.id)) return;
    finishing.add(task.id);
    const problems = [];
    try {
      for (const dir of task.remote.dirs || []) {
        const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-factory-'));
        try {
          const res = await peerRequest(target, `/mesh/v1/files/pack?${new URLSearchParams({ path:dir.remote })}`, { raw:true, timeout:120000 });
          const got = await unpackTar(res.stream, staging, path.basename(dir.local));
          mergeBack(got.path, dir.local, dir.base, target.name);
        } catch (error) { problems.push(error.message); }
        finally { fs.rmSync(staging, { recursive:true, force:true }); }
      }
      const storageBase = task.remote.storageBase;
      delete task.remote.dirs;
      delete task.remote.storageBase;
      if (storageBase) peerRequest(target, '/mesh/v1/files/remove', { method:'POST', json:{ path:storageBase } }).catch(() => {});
      if (task.status !== 'running') return;
      const lost = problems.length ? `Its files could not be copied back from ${target.name}: ${problems[0]}` : '';
      // The reply is still good when only the files failed, so say so in the reply, where the lead will read it.
      patch(task, { status:there.status, output:[there.output || '', lost].filter(Boolean).join('\n\n'), error:[there.error || '', lost].filter(Boolean).join('\n') });
    } finally { finishing.delete(task.id); }
  }

  async function follow(task) {
    if (starting.has(task.id) || finishing.has(task.id)) return;
    if (!task.remote.taskId) return patch(task, { status:'failed', error:'Shed restarted while this was being sent. Send it again.' });
    try {
      const target = await mesh.requireShed(task.remote.device);
      const { task:there } = await peerRequest(target, `/mesh/v1/tasks/${encodeURIComponent(task.remote.taskId)}`);
      if (task.status !== 'running') return;
      task.remote.seenAt = Date.now();
      if (there.sessionId) task.remote.sessionId = there.sessionId;
      if (['completed', 'failed', 'cancelled', 'interrupted'].includes(there.status)) return await finish(task, target, there);
      const next = { harness:there.harness || task.harness, model:there.model || task.model, waitingOn:there.waitingOn || '', output:there.output || task.output, error:'' };
      if (Object.entries(next).some(([k, v]) => (task[k] || '') !== v)) patch(task, next);
    } catch (error) {
      if (task.status !== 'running') return;
      if (error.message === 'Task not found.' || Date.now() - (task.remote.seenAt || 0) > LOST_AFTER) return patch(task, { status:'failed', error:`Lost contact with ${task.remote.device}: ${error.message}` });
      if (task.error !== error.message) patch(task, { error:error.message });
    }
  }
  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    try { await Promise.all(tasks().filter(t => t.delivery === 'remote' && t.status === 'running').map(follow)); }
    finally { polling = false; }
  }

  // Stops the agent on the other device. Throws when that device did not stop it.
  async function cancel(task) {
    if (task.remote.taskId) {
      const target = await mesh.requireShed(task.remote.device);
      try { await peerRequest(target, `/mesh/v1/tasks/${encodeURIComponent(task.remote.taskId)}/cancel`, { method:'POST', json:{}, timeout:30000 }); }
      catch (error) {
        // An older Shed there cannot stop a task, only a session it already knows.
        if (error.status !== 404) throw error;
        if (!task.remote.sessionId) throw err(`Shed on ${target.name} is too old to stop this from here. Update it there, or stop the agent on that device.`, 409);
        await peerRequest(target, `/mesh/v1/s/${encodeURIComponent(task.remote.sessionId)}/end`, { method:'POST', json:{}, timeout:30000 });
      }
    }
    const storageBase = task.remote.storageBase;
    delete task.remote.dirs;
    delete task.remote.storageBase;
    if (storageBase) {
      mesh.requireShed(task.remote.device)
        .then(target => peerRequest(target, '/mesh/v1/files/remove', { method:'POST', json:{ path:storageBase } }))
        .catch(() => {});
    }
    patch(task, { status:'cancelled', error:'Cancelled from Shed.' });
  }

  return { device, start, poll, cancel };
}
