import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { mapPath, pathStyle, mergeTar, checkPath, peerRequest as realPeerRequest, PROJECT_EXCLUDES } from './mesh.js';

const err = (message, status = 400) => Object.assign(new Error(message), { status });
const names = { claude:'Claude Code', codex:'Codex', gemini:'Gemini', pi:'Pi', opencode:'OpenCode', antigravity:'Antigravity' };

// Starting a session on another device, and moving an open conversation from one device to another. Copying a project can
// take minutes, longer than a phone's connection may stay open, so both run as jobs here that the page asks about.
export function deviceSwitch({ mesh, sessions, endOwn, roots = () => [os.homedir()], home = os.homedir(), peerRequest = realPeerRequest }) {
  const jobs = new Map();
  const homeOf = device => device.self ? home : device.home || home;

  async function folderExists(device, folder) {
    if (device.self) return fs.existsSync(folder);
    return peerRequest(device, `/mesh/v1/files/list?${new URLSearchParams({ path:folder })}`).then(() => true, error => { if (error.status === 404) return false; throw error; });
  }
  // Puts the project in the same place under the other device's home folder. A folder that is already there is left alone
  // unless `update` is on; then files are added or replaced, but a newer file there stays, and so does its git history.
  async function bringProject(from, to, cwd, { update = false, step = () => {} } = {}) {
    if (!cwd) return { cwd:'', copied:false };
    const target = mapPath(cwd, homeOf(from), homeOf(to));
    const isHome = pathStyle(cwd).relative(homeOf(from), cwd) === '';
    const there = await folderExists(to, target);
    if (isHome || (there && !update)) return { cwd:target, copied:false };
    if (from.self && !fs.existsSync(cwd)) return { cwd:target, copied:false };
    step(`Copying ${pathStyle(cwd).basename(cwd)} to ${to.name}…`);
    const parent = pathStyle(target).dirname(target);
    if (from.self) {
      checkPath(cwd, { roots:roots(), mustExist:true, home });
      // In a session's own checkout .git is a file that points into this device's main copy, so it is no use elsewhere.
      const gitFile = fs.statSync(path.join(cwd, '.git'), { throwIfNoEntry:false })?.isFile();
      await mesh.pushLocal(cwd, to, parent, { onExists:'merge', exclude:[...PROJECT_EXCLUDES, ...(there || gitFile ? ['.git'] : [])] });
    } else if (to.self) {
      checkPath(target, { roots:roots(), home });
      const res = await peerRequest(from, `/mesh/v1/files/pack?${new URLSearchParams({ path:cwd, project:'1' })}`, { raw:true, timeout:120000 });
      await mergeTar(res.stream, parent, { entry:pathStyle(target).basename(target), exclude:[...PROJECT_EXCLUDES, ...(there ? ['.git'] : [])] });
    } else throw err(`${to.name} does not have this project, or has its own copy. Switch to this Mac first, then to ${to.name}.`, 409);
    return { cwd:target, copied:true };
  }

  async function start(input, step) {
    const to = await mesh.requireShed(String(input.device || ''));
    if (to.self) throw err('That is this device.');
    const prompt = String(input.prompt || '').trim();
    if (!prompt) throw err('Write a message first.');
    const harness = String(input.harness || 'auto');
    if (harness !== 'auto' && !(to.harnesses || []).includes(harness)) throw err(`${names[harness] || harness} is not ready on ${to.name}. It has ${(to.harnesses || []).map(h => names[h] || h).join(' and ') || 'no agents'}.`, 409);
    if (input.mode === 'plan' && to.kind === 'agent') throw err(`Plan mode is not available on ${to.name}. Choose Build.`, 409);
    const self = { self:true, name:'this device' };
    let cwd;
    if (input.cwd) ({ cwd } = await bringProject(self, to, String(input.cwd), { step }));
    else if (input.workspace) {
      const name = String(input.workspace).replace(/[\\/:*?"<>|\0]/g, '-').replace(/^[.\s-]+|[.\s]+$/g, '').slice(0, 60);
      if (!name) throw err('Name the new workspace first.');
      cwd = pathStyle(homeOf(to)).join(homeOf(to), 'Shed Workspaces', name);
    }
    step(`Starting on ${to.name}…`);
    const res = await peerRequest(to, '/mesh/v1/tasks', { method:'POST', json:{ prompt, harness, model:String(input.model || ''), mode:input.mode === 'plan' ? 'plan' : 'build', cwd, ...(input.ownBranch !== undefined ? { ownBranch:Boolean(input.ownBranch) } : {}), ...(input.skipPermissions !== undefined ? { skipPermissions:Boolean(input.skipPermissions) } : {}) }, timeout:60000 });
    return { device:to.name, self:false, sessionId:res.task?.sessionId || '', taskId:res.task?.id || '' };
  }

  async function move(input, step) {
    const from = await mesh.requireShed(String(input.from || '')), to = await mesh.requireShed(String(input.to || ''));
    if (from.name === to.name) throw err(`This conversation is already on ${to.name}.`);
    const id = String(input.sessionId || '');
    const session = from.self ? sessions().find(s => s.id === id) : (await peerRequest(from, `/mesh/v1/sessions/${encodeURIComponent(id)}`)).session;
    if (!session) throw err('Session not found.', 404);
    if (['working', 'asking'].includes(session.liveState)) throw err(session.liveState === 'asking' ? `It is waiting for your answer on ${from.name}. Answer it there first, then switch.` : `It is still working on ${from.name}. Switch when it has finished, or end the session first.`, 409);
    if (!to.self || Array.isArray(to.harnesses)) {
      const toReady = to.harnesses || [];
      if (!toReady.length) throw err(`No coding agent is ready on ${to.name}.`, 409);
      if (session.harness === 'claude' && !toReady.includes('claude')) throw err(`Claude Code is not ready on ${to.name}, so this Claude conversation cannot resume there.`, 409);
    }
    const project = await bringProject(from, to, session.cwd, { update:Boolean(input.updateFiles), step });
    step(`Moving the conversation to ${to.name}…`);
    const payload = { sessionId:id, device:to.name, prompt:String(input.prompt || ''), bringFolder:false, ...(input.skipPermissions !== undefined ? { skipPermissions:Boolean(input.skipPermissions) } : {}) };
    const moved = from.self ? await mesh.handoffPush(payload) : await peerRequest(from, '/mesh/v1/handoff', { method:'POST', json:payload, timeout:10 * 60 * 1000 });
    // Two open copies would drift apart, and the one left open would block switching back. It is idle, and stays in history.
    let endError = '';
    if (session.liveState !== 'history' && session.canEnd !== false) {
      try { if (from.self) await endOwn(session); else await peerRequest(from, `/mesh/v1/s/${encodeURIComponent(id)}/end`, { method:'POST', json:{}, timeout:60000 }); }
      catch (error) { endError = `The old copy on ${from.name} is still open: ${error.message}`; }
    }
    return { device:to.name, self:Boolean(to.self), sessionId:moved.sessionId || '', taskId:moved.task?.id || '', copied:project.copied, endError };
  }

  // Returns at once with a job; job.step says what it is doing, and job.result or job.error how it ended.
  function run(kind, input) {
    const work = kind === 'start' ? start : kind === 'move' ? move : null;
    if (!work) throw err('Not found.', 404);
    const job = { id:crypto.randomUUID(), status:'running', step:'Connecting…', result:null, error:'' };
    jobs.set(job.id, job);
    job.done = work(input, step => { job.step = step; })
      .then(result => Object.assign(job, { status:'done', result }), error => Object.assign(job, { status:'failed', error:error.message }))
      .then(() => setTimeout(() => jobs.delete(job.id), 30 * 60 * 1000).unref());
    return job;
  }
  const view = ({ id, status, step, result, error }) => ({ id, status, step, result, error });
  return { run, start, move, bringProject, get:id => { const job = jobs.get(id); if (!job) throw err('Shed restarted while this was running. Check the other device before sending it again.', 404); return view(job); }, view };
}
