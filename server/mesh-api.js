import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findTailscale } from './remote.js';
import { MESH_PORT, MESH_VERSION, pathStyle, tailnet, identifyPeer, hello, peerRequest, checkPath, listFolder, packTar, unpackTar, mergeTar, validEntry, signature, publicPipe, claudeProjectDir, mapPath, rewriteTranscript, PROJECT_EXCLUDES } from './mesh.js';
import { listArtifacts, resolveInside, sendFile } from './files.js';
import { changes as gitChanges, fileDiff, branchChanges, branchFileDiff } from './git.js';
import { refusal, depthFor, messagePrompt, describe, MAX_DEPTH, HOURLY_LIMIT } from './exchanges.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// What a Windows (or Linux) device needs to run the Shed agent: only the mesh code, no npm packages.
export const AGENT_FILES = ['package.json', 'server/mesh-agent.js', 'server/agy.js', 'server/agy-helper.js', 'server/terminal-log.js', 'server/mesh-api.js', 'server/mesh.js', 'server/exchanges.js', 'server/remote.js', 'server/files.js', 'server/git.js', 'server/worktree-config.js', 'bin/shed', 'bin/install-windows.ps1'];
const HARNESS_PREFIX = /^(claude|codex|gemini|pi|opencode|antigravity):/;
const DEVICE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const err = (message, status = 400) => Object.assign(new Error(message), { status });
// Prompts have no length limit of their own, so this only stops a runaway request (the same size as an upload may be).
const MAX_JSON = 100 * 1024 * 1024;
const readJson = req => new Promise((resolve, reject) => {
  let text = '';
  req.setEncoding('utf8');
  req.on('data', d => { text += d; if (text.length > MAX_JSON) { reject(err('Request too large.', 413)); req.destroy(); } });
  req.on('end', () => {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (text && req.method !== 'GET' && ct && !ct.includes('application/json')) return reject(err('Send application/json.', 415));
    try { resolve(text ? JSON.parse(text) : {}); } catch { reject(err('Invalid JSON.')); }
  });
  req.on('error', reject);
});
const safeDecodeEntry = raw => {
  const s = String(raw || '');
  try { return decodeURIComponent(s); } catch { return s; }
};
function allowedMeshHost(hostHeader, net) {
  if (!hostHeader || !net?.self) return true;
  const h = String(hostHeader).trim().toLowerCase();
  const port = String(MESH_PORT);
  const allowed = new Set();
  if (net.self.ip) { allowed.add(`${net.self.ip}:${port}`); allowed.add(net.self.ip); }
  if (net.self.ip6) { allowed.add(`[${net.self.ip6.toLowerCase()}]:${port}`); allowed.add(`[${net.self.ip6.toLowerCase()}]`); }
  if (net.self.dnsName) { allowed.add(`${net.self.dnsName.toLowerCase()}:${port}`); allowed.add(net.self.dnsName.toLowerCase()); }
  return allowed.has(h);
}
const readBuffer = (req, cap) => new Promise((resolve, reject) => {
  const parts = []; let size = 0;
  req.on('data', d => { size += d.length; if (size > cap) { reject(err('That transcript is too large to move.', 413)); req.destroy(); } else parts.push(d); });
  req.on('end', () => resolve(Buffer.concat(parts)));
  req.on('error', reject);
});
const json = (res, status, value) => { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' }); res.end(JSON.stringify(value)); };
const q = obj => new URLSearchParams(Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== ''))).toString();

// Everything Shed does across devices: the listener other devices call, the pages' /api/mesh routes, the agent CLI's
// cross-device commands, moving files and sessions, and folder links. `ctx` is the rest of Shed (sessions and tasks).
// Whether a Claude transcript picks up where another copy of it left off: it holds the last answer of that copy.
export function continues(ours, incoming) {
  const last = ours.split('\n').reverse().find(line => /"type":\s*"assistant"/.test(line) && /"uuid":\s*"[^"]+"/.test(line));
  const uuid = last && (() => { try { return JSON.parse(last).uuid; } catch { return ''; } })();
  return uuid ? incoming.includes(uuid) : ours.length <= incoming.length;
}
export function createMesh(ctx) {
  const { store, label, shedCli } = ctx;
  const home = os.homedir();
  const sentFrom = new Map(); // peer device -> times it asked a session something (for the hourly limit)

  // --- Devices ---------------------------------------------------------------------------------------------------
  async function devices({ fresh = false } = {}) {
    const net = await tailnet({ fresh });
    if (!net.self) return { tailscale:{ running:false, detail:net.detail }, self:null, peers:[] };
    const peers = await Promise.all(net.peers.map(async p => {
      const info = p.online ? await hello({ ...p }, { fresh }) : null;
      return { name:p.name, hostName:p.hostName, dnsName:p.dnsName, ip:p.ip, os:p.os, online:p.online, sameOwner:p.sameOwner, tagged:p.tags.length > 0, trusted:store.trusted().includes(p.name),
        shed:Boolean(info && !info.refused && info.shed), kind:info?.kind || '', refused:info?.refused || '', version:info?.version || '', harnesses:info?.harnesses || [], live:info?.live ?? null, home:info?.home || '' };
    }));
    return { tailscale:{ running:net.running, detail:net.detail }, self:{ ...net.self, shed:true, home, harnesses:ctx.readyHarnesses(), listening:listener.address, listenError:listener.error, enabled:store.enabled, port:MESH_PORT, kind:ctx.kind || 'full', installCommand:net.self.ip ? `irm http://${net.self.ip}:${MESH_PORT}/mesh/v1/install.ps1 | iex` : '' }, peers };
  }
  // A device by name (or Tailscale host name / address). { self:true } for this one.
  async function resolve(name) {
    const want = String(name || '').trim().toLowerCase().replace(/\.$/, '');
    const net = await tailnet();
    if (!net.self) throw err(net.detail || 'Tailscale is not running on this device.', 503);
    if (!want || [net.self.name, net.self.hostName.toLowerCase(), net.self.dnsName, net.self.ip].includes(want)) return { self:true, name:net.self.name, harnesses:ctx.readyHarnesses() };
    const peer = net.peers.find(p => [p.name, p.hostName.toLowerCase(), p.dnsName, p.ip].includes(want));
    if (!peer) throw err(`There is no device called "${name}" on your tailnet. Run \`shed devices\` to see them.`, 404);
    if (!peer.online) throw err(`${peer.name} is offline.`, 409);
    const info = await hello(peer);
    return { ...peer, shed:Boolean(info && !info.refused && info.shed), home:info?.home || '', kind:info?.kind || '', harnesses:info?.harnesses || [], refused:info?.refused || '' };
  }
  async function requireShed(name) {
    const device = await resolve(name);
    if (!device.self && !device.shed) throw err(device.refused || `Shed is not running on ${device.name}, or its devices page has the mesh turned off.`, 409);
    return device;
  }

  // --- What this device answers, both to its own pages and to other devices ------------------------------------------
  const sessionSummary = s => ({ ...ctx.publicSession(s), ...(ctx.canEnd ? { canEnd:Boolean(ctx.canEnd(s)) } : {}), device:undefined });
  function localSessions() {
    const all = ctx.sessions().filter(s => !s.hidden);
    const live = all.filter(s => s.liveState !== 'history');
    return [...live, ...all.filter(s => s.liveState === 'history').slice(0, 120)].map(sessionSummary);
  }
  function localSession(id) {
    const session = ctx.sessions().find(s => s.id === id) || ctx.sessions(true).find(s => s.id === id);
    if (!session) throw err('Session not found.', 404);
    return { session:sessionSummary(session), messages:ctx.sessionMessages(session).slice(-80) };
  }
  // A new session or a follow-up, asked for by `fromDevice` (or by this device's own pages when empty).
  async function localTask(input, fromDevice = '') {
    const clean = {
      prompt:typeof input.prompt === 'string' ? input.prompt : '',
      agentPrompt:typeof input.agentPrompt === 'string' && input.agentPrompt.trim() ? input.agentPrompt : undefined,
      sessionId:typeof input.sessionId === 'string' ? input.sessionId : undefined,
      harness:typeof input.harness === 'string' ? input.harness : 'auto', model:typeof input.model === 'string' ? input.model : '',
      mode:input.mode === 'plan' ? 'plan' : 'build', followup:'stay', ...(input.skipPermissions !== undefined ? { skipPermissions:Boolean(input.skipPermissions) } : {}), // left out: this device's own default
      newSession:!input.sessionId, ...(input.ownBranch !== undefined ? { ownBranch:Boolean(input.ownBranch) } : {}), queueIfBusy:true,
    };
    if (typeof input.cwd === 'string' && input.cwd.trim() && !input.sessionId) {
      const { abs } = checkPath(input.cwd, { roots:store.roots() });
      if (!fs.existsSync(abs)) fs.mkdirSync(abs, { recursive:true });
      if (!fs.statSync(abs).isDirectory()) throw err(`${abs} is not a folder.`);
      Object.assign(clean, { cwd:abs, anyCwd:true });
    }
    const result = await ctx.createTask(clean);
    if (result.status >= 400) throw err(result.value.error || 'Could not start it.', result.status);
    if (result.value.task && fromDevice) ctx.markTask(result.value.task.id, { fromDevice });
    return result.value;
  }
  function localTaskGet(id) {
    const task = ctx.task(id);
    if (!task) throw err('Task not found.', 404);
    return { task:ctx.publicTask(task) };
  }
  function localFiles(p) {
    const { abs } = checkPath(p || '~', { roots:store.roots(), mustExist:true });
    return listFolder(abs);
  }
  function helloInfo(net) {
    return { shed:true, version:MESH_VERSION, kind:ctx.kind || 'full', device:net.self?.name || os.hostname(), os:process.platform, home, roots:store.roots(), harnesses:ctx.readyHarnesses(), live:ctx.sessions().filter(s => s.liveState !== 'history').length };
  }

  // --- Moving files and folders --------------------------------------------------------------------------------------
  function removeLocal(abs) {
    const { abs: checked } = checkPath(abs, { roots:store.roots(), mustExist:true });
    if (store.roots().some(r => path.resolve(r.replace(/^~/, home)) === checked)) throw err('Shed will not delete a whole shared folder.', 403);
    fs.rmSync(checked, { recursive:true, force:true });
  }
  function taildrop(abs, device) {
    if (!fs.statSync(abs).isFile()) throw err(`${device.name} does not run Shed, so only single files can go to it (by Taildrop). Zip the folder first.`, 409);
    return new Promise((resolve, reject) => execFile(findTailscale(), ['file', 'cp', abs, `${device.name}:`], { timeout:30 * 60 * 1000, windowsHide:true }, (error, _out, stderr) => error ? reject(err(`Taildrop to ${device.name} failed: ${(stderr || error.message).trim().split('\n')[0]}`, 502)) : resolve({ device:device.name, path:'(Taildrop inbox)', via:'taildrop', bytes:fs.statSync(abs).size })));
  }
  // Sends a file or folder on this device to `dest` on another (or this) device.
  async function pushLocal(abs, device, dest, { onExists = 'rename', exclude = [] } = {}) {
    if (device.self) {
      const { abs: destAbs } = checkPath(dest || '~/Shed Inbox', { roots:store.roots() });
      const pack = packTar(abs, { exclude });
      const result = await unpackTar(pack.stdout, destAbs, path.basename(abs), { onExists });
      return { device:device.name, ...result };
    }
    if (!device.shed) return taildrop(abs, device);
    const pack = packTar(abs, { exclude });
    const result = await peerRequest(device, `/mesh/v1/files/unpack?${q({ dest:dest || '~/Shed Inbox', entry:path.basename(abs), onExists })}`, { method:'PUT', stream:pack.stdout, timeout:120000 });
    const packed = await pack.done;
    if (packed.code !== 0) throw err(`Could not read ${abs}: ${packed.stderr.trim().split('\n')[0] || 'tar failed'}.`, 500);
    return { device:device.name, ...result };
  }
  async function transfer({ from, to, move = false, onExists = 'rename' }) {
    if (!from?.path) throw err('Say which file or folder to send.');
    const src = await resolve(from.device), dst = await resolve(to?.device);
    if (src.self) {
      const { abs } = checkPath(from.path, { roots:store.roots(), mustExist:true });
      const result = await pushLocal(abs, dst, to?.path, { onExists });
      if (move) removeLocal(abs);
      return { ...result, moved:Boolean(move), from:{ device:src.name, path:abs } };
    }
    if (!src.shed) throw err(`Shed is not running on ${src.name}, so files cannot be taken from it.`, 409);
    if (dst.self) {
      const { abs: destAbs } = checkPath(to?.path || '~/Shed Inbox', { roots:store.roots() });
      const res = await peerRequest(src, `/mesh/v1/files/pack?${q({ path:from.path })}`, { raw:true, timeout:120000 });
      const result = await unpackTar(res.stream, destAbs, safeDecodeEntry(res.headers['x-shed-entry']), { onExists });
      if (move) await peerRequest(src, '/mesh/v1/files/remove', { method:'POST', json:{ path:from.path } });
      return { device:dst.name, ...result, moved:Boolean(move), from:{ device:src.name, path:from.path } };
    }
    // Between two other devices: the one that has it sends it.
    const result = await peerRequest(src, '/mesh/v1/push', { method:'POST', json:{ path:from.path, device:dst.name, dest:to?.path, move, onExists }, timeout:30 * 60 * 1000 });
    return { ...result, from:{ device:src.name, path:from.path } };
  }

  // --- Moving a session to another device ----------------------------------------------------------------------------
  // Claude sessions move for real: the transcript goes to the other device and `claude --resume` picks it up there.
  // Other harnesses keep their sessions in local databases, so the other device starts a new session that reads the
  // old transcript first.
  async function handoffPush({ sessionId, device, prompt = '', bringFolder = false, harness = '', skipPermissions }) {
    const session = ctx.sessions(true).find(s => s.id === sessionId);
    if (!session) throw err('Session not found.', 404);
    if (!session.file || !fs.existsSync(session.file)) throw err('Shed cannot find this session\'s transcript, so it cannot move it.', 409);
    const target = await requireShed(device);
    if (target.self) throw err('That session is already on this device.');
    const net = await tailnet();
    const toCwd = session.cwd ? mapPath(session.cwd, home, target.home || home) : '';
    let folder = null;
    if (bringFolder && session.cwd && fs.existsSync(session.cwd)) {
      checkPath(session.cwd, { roots:store.roots(), mustExist:true });
      const isHome = pathStyle(session.cwd).relative(home, session.cwd) === '';
      if (!isHome) {
        const there = await peerRequest(target, `/mesh/v1/files/list?${q({ path:toCwd })}`).then(() => true, error => { if (error.status === 404) return false; throw error; });
        const gitFile = fs.statSync(path.join(session.cwd, '.git'), { throwIfNoEntry:false })?.isFile();
        folder = await pushLocal(session.cwd, target, pathStyle(toCwd).dirname(toCwd), { onExists:'merge', exclude:[...PROJECT_EXCLUDES, ...(there || gitFile ? ['.git'] : [])] });
      }
    }
    const note = `This session was moved here from ${net.self.name}${toCwd && toCwd !== session.cwd ? `; its project folder was ${session.cwd} there and is ${toCwd} here` : ''}.`;
    const message = prompt.trim() || 'Continue where you left off. Start with one line on where things stand.';
    if (session.harness === 'claude' && session.nativeId) {
      const imported = await peerRequest(target, `/mesh/v1/sessions/import?${q({ harness:'claude', id:session.nativeId, cwd:toCwd, fromCwd:session.cwd, from:net.self.name })}`, { method:'PUT', stream:fs.createReadStream(session.file), timeout:120000 });
      const started = await peerRequest(target, '/mesh/v1/tasks', { method:'POST', json:{ sessionId:imported.sessionId, prompt:message, agentPrompt:`${note}\n\n${message}`, skipPermissions }, timeout:60000 });
      return { device:target.name, sessionId:imported.sessionId, task:started.task ? { id:started.task.id } : null, queued:Boolean(started.queued), folder, cwd:toCwd, resumed:true };
    }
    const sent = await pushLocal(session.file, target, '~/Shed Inbox/handoffs', { onExists:'rename' });
    const ready = target.harnesses || [];
    const agentPrompt = [
      `You are picking up a ${label[session.harness] || session.harness} session that ran on ${net.self.name}. ${note}`,
      `Its full transcript is at ${sent.path} (one JSON object per line). Read it first for the context, decisions and open work.`,
      `What to do now: ${message}`,
    ].join('\n\n');
    const started = await peerRequest(target, '/mesh/v1/tasks', { method:'POST', json:{ prompt:`⇄ Continued from ${net.self.name}: ${message}`, agentPrompt, cwd:toCwd || undefined, harness:harness || (ready.includes(session.harness) ? session.harness : 'auto'), ownBranch:false, skipPermissions }, timeout:60000 });
    return { device:target.name, task:started.task ? { id:started.task.id } : null, folder, cwd:toCwd, resumed:false, transcript:sent.path };
  }
  async function importSession(req, query, fromDevice) {
    if (query.get('harness') !== 'claude') throw err('Only Claude sessions can be imported.');
    const id = query.get('id') || '';
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw err('Invalid session id.');
    const existing = ctx.sessions(true).find(s => s.id === `claude:${id}`);
    // A session that has been here before goes back to its own file and folder.
    const back = existing?.file && existing.cwd && fs.existsSync(existing.file) ? existing : null;
    const { abs: cwd } = checkPath(back?.cwd || query.get('cwd') || '~/Shed Workspaces', { roots:store.roots() });
    if (existing && existing.liveState !== 'history') throw err(`That session is open on ${os.hostname()} right now. End it there first.`, 409);
    const incoming = rewriteTranscript((await readBuffer(req, 512 * 1024 * 1024)).toString('utf8'), query.get('fromCwd') || '', cwd);
    const file = back?.file || path.join(home, '.claude', 'projects', claudeProjectDir(cwd), `${id}.jsonl`), dir = path.dirname(file);
    if (fs.existsSync(file) && !continues(fs.readFileSync(file, 'utf8'), incoming)) throw err(`The copy of this session on this device is further along than the one from ${fromDevice}. Continue it here instead.`, 409);
    fs.mkdirSync(cwd, { recursive:true });
    fs.mkdirSync(dir, { recursive:true });
    fs.writeFileSync(`${file}.tmp`, incoming, { mode:0o600 });
    fs.renameSync(`${file}.tmp`, file);
    ctx.sessions(true); ctx.broadcast('sessions', {});
    return { sessionId:`claude:${id}`, cwd };
  }

  // --- Agents asking sessions on other devices ------------------------------------------------------------------------
  // Agent CLI ids for something on another device are "<device>:<id>".
  function splitDevice(id) {
    const text = String(id || '');
    const i = text.indexOf(':');
    if (i <= 0) return { device:'', id:text };
    const prefix = text.slice(0, i), rest = text.slice(i + 1);
    if (HARNESS_PREFIX.test(text) && !HARNESS_PREFIX.test(rest)) return { device:'', id:text };
    return DEVICE.test(prefix) ? { device:prefix, id:rest } : { device:'', id:text };
  }
  async function forwardAsk({ from, to, message, depth }) {
    const { device, id } = splitDevice(to);
    const target = await requireShed(device);
    if (target.self) return null; // the caller handles its own device
    const res = await peerRequest(target, '/mesh/v1/ask', { method:'POST', json:{ to:id, message, depth, from:{ id:from.id, harness:from.harness, cwd:from.cwd, title:from.title } } });
    return { id:`${target.name}:${res.exchange.id}`, toLabel:res.exchange.toLabel };
  }
  async function forwardExchange(fullId) {
    const { device, id } = splitDevice(fullId);
    const target = await requireShed(device);
    if (target.self) return null;
    return peerRequest(target, `/mesh/v1/exchanges/${encodeURIComponent(id)}`);
  }
  async function acceptAsk(input, fromDevice) {
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (!message) throw err('Say what to send.');
    const f = input.from || {};
    const from = { id:`${fromDevice}:${String(f.id || '').slice(0, 120)}`, harness:String(f.harness || 'agent').slice(0, 20), cwd:String(f.cwd || '').slice(0, 500), title:String(f.title || '').slice(0, 200), device:fromDevice, liveState:'open' };
    const found = ctx.sessions(true).find(s => s.id === input.to);
    // On a headless agent any session can take a message (it is resumed in the background), not only running ones.
    const to = found && ctx.kind === 'agent' && found.liveState === 'history' ? { ...found, liveState:'open' } : found;
    const open = ctx.exchanges.open();
    const recent = (sentFrom.get(fromDevice) || []).filter(t => Date.now() - t < 3600000);
    const depth = Math.max(Number(input.depth) || 0, depthFor(from.id, open));
    const why = refusal({ from, to, open, recent:0 }) || (depth >= MAX_DEPTH ? `This conversation already passes through ${MAX_DEPTH} sessions. Answer with what you have.` : '') || (recent.length >= HOURLY_LIMIT * 3 ? `${fromDevice} has sent ${HOURLY_LIMIT * 3} messages here in the last hour. Wait a while.` : '') || (ctx.talkers.includes(to.harness) && !to.agAppOnly ? '' : 'Only Claude, Codex and Antigravity CLI sessions can take messages for now.');
    if (why) throw err(why, 409);
    sentFrom.set(fromDevice, [...recent, Date.now()]);
    const { exchange } = await ctx.sendExchange({ kind:'ask', from, to, message, prompt:`↔ From ${label[from.harness] || from.harness} on ${fromDevice} · ${from.cwd ? pathStyle(from.cwd).basename(from.cwd) : 'a project'}: ${message}`, agentPrompt:messagePrompt(from, message, shedCli), target:to, depth });
    return { exchange:{ id:exchange.id, toLabel:`${describe(to)} on ${(await tailnet()).self?.name || 'the other device'}` } };
  }
  function exchangeView(id) {
    ctx.refreshQueuedTasks(); ctx.syncExchanges();
    const exchange = ctx.exchanges.get(id);
    if (!exchange) throw err('There is no exchange with that id.', 404);
    const to = ctx.sessions().find(s => s.id === exchange.to);
    return { exchange:{ id:exchange.id, status:exchange.status, reply:exchange.reply || '', error:exchange.error || '', toLabel:to ? describe(to) : exchange.kind === 'run' ? 'the new session' : 'the other session' } };
  }
  // A new session on this device, started by an agent (here or on another device), whose reply goes back to it.
  async function acceptRun(input, fromDevice) {
    let agentPrompt = input.agentPrompt;
    if (input.from && typeof input.from === 'object') {
      const f = input.from;
      const fromName = f.device || fromDevice || 'another device';
      const who = f.harness && f.harness !== 'agent' ? `the ${describe({ ...f, device:fromName })}` : `an agent on ${fromName}`;
      const canAsk = f.id && f.id !== 'agent' && f.harness !== 'agent';
      agentPrompt = `${String(input.prompt || '').trim()}\n\n(Started by ${who} through Shed. Your final reply is sent back to it.${canAsk ? ` To ask it something, run: ${shedCli} ask ${fromName}:${f.id} "your message"` : ''})`;
    }
    const started = await localTask({ prompt:input.prompt, agentPrompt, cwd:input.cwd, harness:input.harness }, fromDevice);
    if (!started.task) throw err('It was queued instead of started.', 409);
    const exchange = ctx.exchanges.add({ id:crypto.randomUUID().slice(0, 8), kind:'run', from:fromDevice ? `${fromDevice}:${input.from?.id || input.fromId || 'agent'}` : String(input.from?.id || input.fromId || 'agent'), to:'', message:String(input.prompt || '').slice(0, 2000), taskId:started.task.id, depth:0, status:'sending', createdAt:new Date().toISOString() });
    ctx.markTask(started.task.id, { exchangeId:exchange.id, exchangeKind:'run' });
    ctx.broadcast('exchanges', {});
    return { exchange:{ id:exchange.id, toLabel:`a new ${label[started.task.harness] || started.task.harness} session` } };
  }

  // --- Folder links: watch a folder here, send what lands in it to a folder on another device -------------------------
  const pipeBusy = new Set();
  async function runPipe(pipe, { force = false } = {}) {
    if (pipeBusy.has(pipe.id)) return;
    pipeBusy.add(pipe.id);
    const sent = { ...(pipe.sentSigs || {}) };
    let count = 0, lastError = '';
    try {
      const { abs } = checkPath(pipe.source, { roots:store.roots(), mustExist:true });
      if (!fs.statSync(abs).isDirectory()) throw err(`${abs} is not a folder.`);
      const device = await resolve(pipe.target.device);
      const names = fs.readdirSync(abs).filter(n => validEntry(n) && !n.startsWith('.shed-incoming-'));
      for (const name of names) {
        const file = path.join(abs, name);
        let sig;
        try { if (fs.lstatSync(file).isSymbolicLink()) continue; sig = signature(file); } catch { continue; }
        if (!force && Date.now() - sig.mtime < 5000) continue; // still being written
        if (pipe.mode !== 'move' && sent[name] === sig.sig) continue;
        await pushLocal(file, device, pipe.target.path, { onExists:pipe.mode === 'move' ? 'rename' : 'overwrite' });
        if (pipe.mode === 'move') fs.rmSync(file, { recursive:true, force:true }); else sent[name] = sig.sig;
        count++;
      }
      for (const name of Object.keys(sent)) if (!names.includes(name)) delete sent[name];
    } catch (error) { lastError = error.message; }
    finally {
      pipeBusy.delete(pipe.id);
      store.updatePipe(pipe.id, { sentSigs:sent, lastRunAt:new Date().toISOString(), lastError, ...(count ? { lastSentAt:new Date().toISOString(), sentCount:(pipe.sentCount || 0) + count } : {}) });
      if (count || lastError !== (pipe.lastError || '')) ctx.broadcast('mesh', {});
    }
    return { sent:count, error:lastError };
  }
  async function tickPipes() {
    if (!store.enabled) return;
    for (const pipe of store.pipes()) {
      if (pipe.enabled === false) continue;
      if (pipe.lastRunAt && Date.now() - Date.parse(pipe.lastRunAt) < (pipe.every || 30) * 1000) continue;
      await runPipe(pipe).catch(() => {});
    }
  }
  async function addPipe(input, createdBy = '') {
    const { abs } = checkPath(input.source, { roots:store.roots(), mustExist:true });
    if (!fs.statSync(abs).isDirectory()) throw err('A folder link watches a folder. Pick a folder, not a file.');
    const device = await resolve(input.device);
    const dest = String(input.dest || '~/Shed Inbox').trim();
    if (device.self) {
      const { abs: destAbs } = checkPath(dest, { roots:store.roots() });
      if (destAbs === abs || destAbs.startsWith(abs + path.sep)) throw err('The destination cannot be inside the folder being watched.');
    }
    const every = Math.max(10, Math.min(86400, Number(input.every) || 30));
    return store.addPipe({ id:crypto.randomUUID().slice(0, 8), source:abs, target:{ device:device.name, path:dest }, mode:input.mode === 'move' ? 'move' : 'copy', every, enabled:true, createdAt:new Date().toISOString(), createdBy });
  }

  // --- The listener other devices call -------------------------------------------------------------------------------
  const listener = { server:null, address:'', error:'' };
  async function peerRoute(req, res) {
    const url = new URL(req.url || '/', 'http://mesh');
    const p = url.pathname;
    // Block browser cross-origin CSRF and DNS-rebinding attempts against the Tailscale mesh listener.
    if (req.headers.origin || req.headers['sec-fetch-site'] || req.headers['sec-fetch-mode'] || req.headers.referer) {
      return json(res, 403, { error:'Browser requests are not allowed on the mesh listener.' });
    }
    if (!store.enabled) return json(res, 403, { error:'This device has the mesh turned off in Shed.' });
    const net = await tailnet();
    if (!allowedMeshHost(req.headers.host, net)) return json(res, 403, { error:'Invalid Host header.' });
    const peer = await identifyPeer(req, { status:net, trusted:store.trusted() });
    if (!peer.ok) return json(res, 403, { error:peer.why });
    try {
      if (p === '/mesh/v1/hello' && req.method === 'GET') return json(res, 200, helloInfo(net));
      // The Shed agent for other devices, served from here so installing (and updating) needs nothing but the tailnet.
      if (p === '/mesh/v1/install.ps1' && req.method === 'GET') {
        const script = fs.readFileSync(path.join(root, 'bin', 'install-windows.ps1'), 'utf8').replaceAll('__SHED_SOURCE__', `http://${net.self.ip}:${MESH_PORT}`).replaceAll('__SHED_PORT__', String(MESH_PORT));
        res.writeHead(200, { 'Content-Type':'text/plain; charset=utf-8', 'Cache-Control':'no-store' });
        return res.end(script);
      }
      if (p === '/mesh/v1/bundle.tar' && req.method === 'GET') {
        const child = spawn(process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-c', '-f', '-', '-C', root, ...AGENT_FILES], { stdio:['ignore', 'pipe', 'ignore'], windowsHide:true, env:{ ...process.env, COPYFILE_DISABLE:'1' } });
        res.writeHead(200, { 'Content-Type':'application/x-tar', 'Cache-Control':'no-store' });
        return child.stdout.pipe(res);
      }
      const extra = p.match(/^\/mesh\/v1\/s\/([^/]+)\/(files|file|changes|diff|end|terminal)$/);
      if (extra) return await sessionExtra(req, res, decodeURIComponent(extra[1]), extra[2], url.searchParams);
      if (p === '/mesh/v1/sessions' && req.method === 'GET') return json(res, 200, { sessions:localSessions() });
      if (p.startsWith('/mesh/v1/sessions/') && req.method === 'GET') return json(res, 200, localSession(decodeURIComponent(p.slice('/mesh/v1/sessions/'.length))));
      if (p === '/mesh/v1/sessions/import' && req.method === 'PUT') return json(res, 201, await importSession(req, url.searchParams, peer.name));
      if (p === '/mesh/v1/tasks' && req.method === 'POST') return json(res, 201, await localTask(await readJson(req), peer.name));
      const stop = p.match(/^\/mesh\/v1\/tasks\/([\w-]{1,60})\/cancel$/);
      if (stop && req.method === 'POST') { const { status, value } = await ctx.cancelTask(stop[1]); return json(res, status, value); }
      if (p.startsWith('/mesh/v1/tasks/') && req.method === 'GET') return json(res, 200, localTaskGet(p.slice('/mesh/v1/tasks/'.length)));
      if (p === '/mesh/v1/ask' && req.method === 'POST') return json(res, 201, await acceptAsk(await readJson(req), peer.name));
      if (p === '/mesh/v1/run' && req.method === 'POST') return json(res, 201, await acceptRun(await readJson(req), peer.name));
      if (p.startsWith('/mesh/v1/exchanges/') && req.method === 'GET') return json(res, 200, exchangeView(decodeURIComponent(p.slice('/mesh/v1/exchanges/'.length))));
      if (p === '/mesh/v1/handoff' && req.method === 'POST') return json(res, 201, await handoffPush(await readJson(req)));
      if (p === '/mesh/v1/files/list' && req.method === 'GET') return json(res, 200, localFiles(url.searchParams.get('path')));
      if (p === '/mesh/v1/files/pack' && req.method === 'GET') {
        const { abs } = checkPath(url.searchParams.get('path'), { roots:store.roots(), mustExist:true });
        const gitFile = fs.statSync(path.join(abs, '.git'), { throwIfNoEntry:false })?.isFile();
        const exclude = url.searchParams.get('project') === '1' ? [...PROJECT_EXCLUDES, ...(gitFile ? ['.git'] : [])] : [];
        const headerEntry = encodeURIComponent(path.basename(abs));
        const pack = packTar(abs, { exclude });
        res.writeHead(200, { 'Content-Type':'application/x-tar', 'X-Shed-Entry':headerEntry });
        pack.stdout.on('error', () => res.destroy());
        pack.stdout.pipe(res);
        res.on('close', () => { if (pack.exitCode === null) pack.kill(); });
        return;
      }
      if (p === '/mesh/v1/files/unpack' && req.method === 'PUT') {
        const onExists = ['overwrite', 'merge'].includes(url.searchParams.get('onExists')) ? url.searchParams.get('onExists') : 'rename';
        const { abs } = checkPath(url.searchParams.get('dest') || '~/Shed Inbox', { roots:store.roots() });
        const entry = safeDecodeEntry(url.searchParams.get('entry'));
        const result = onExists === 'merge' ? await mergeInto(req, abs, entry) : await unpackTar(req, abs, entry, { onExists });
        return json(res, 201, { ...result, device:net.self.name });
      }
      if (p === '/mesh/v1/files/remove' && req.method === 'POST') { removeLocal((await readJson(req)).path); return json(res, 200, { ok:true }); }
      if (p === '/mesh/v1/push' && req.method === 'POST') {
        const input = await readJson(req);
        return json(res, 201, await transfer({ from:{ device:'', path:input.path }, to:{ device:input.device, path:input.dest }, move:Boolean(input.move), onExists:input.onExists }));
      }
      return json(res, 404, { error:'Not found.' });
    } catch (error) { return json(res, error.status || 400, { error:error.message || 'Failed.' }); }
  }
  // A project folder that comes with a session lands on top of the folder that is already there, if any.
  // Extracts into staging first and merges only `entry` inside `destDir` so nothing outside `entry` can ever be written.
  async function mergeInto(stream, destDir, entry) {
    if (!validEntry(entry)) throw err('That folder name is not allowed.');
    checkPath(path.join(destDir, entry), { roots:store.roots() });
    await mergeTar(stream, destDir, { entry });
    return { path:path.join(destDir, entry) };
  }
  // Binds to this device's Tailscale address, and rebinds when it changes or Tailscale comes up later.
  async function ensureListening() {
    const net = await tailnet({ fresh:true }).catch(() => null);
    const ip = store.enabled && net?.running ? net.self?.ip : '';
    if (listener.server && listener.address === `${ip}:${MESH_PORT}`) return;
    if (listener.server) { listener.server.close(); listener.server = null; listener.address = ''; }
    if (!ip) { listener.error = store.enabled ? (net?.detail || 'Tailscale is not running.') : ''; return; }
    const server = http.createServer((req, res) => peerRoute(req, res).catch(error => json(res, 500, { error:error.message })));
    server.requestTimeout = 0; // transfers can be long; idle sockets still time out
    await new Promise(resolve => {
      server.once('error', error => { listener.error = error.code === 'EADDRINUSE' ? `Port ${MESH_PORT} is in use on ${ip}.` : error.message; resolve(); });
      server.listen(MESH_PORT, ip, () => { listener.server = server; listener.address = `${ip}:${MESH_PORT}`; listener.error = ''; resolve(); });
    });
  }
  function start() {
    ensureListening().catch(() => {});
    setInterval(() => ensureListening().catch(() => {}), 30000).unref();
    setInterval(() => tickPipes().catch(() => {}), 5000).unref();
  }

  // --- This device's own pages: /api/mesh ----------------------------------------------------------------------------
  // Each /api/mesh/d/<device>/... call is answered here for this device, or relayed to that device's Shed.
  // The same Files, Changes and End session the Mac's own pages have, for a session on this device, asked by another.
  async function sessionExtra(req, res, id, kind, query) {
    let session = ctx.sessions().find(s => s.id === id);
    if (!session || (kind === 'terminal' && !session.tty && ctx.kind !== 'agent')) session = ctx.sessions(true).find(s => s.id === id) || session;
    if (!session) throw err('Session not found.', 404);
    if (kind === 'end') {
      if (req.method !== 'POST') throw err('Not allowed.', 405);
      if (!ctx.endSession) throw err('End it on that device.', 405);
      return json(res, 200, await ctx.endSession(session));
    }
    if (kind === 'terminal') {
      if (req.method === 'GET') {
        if (!ctx.readSessionTerminal) throw err('Terminal view is not available on this device.', 404);
        return json(res, 200, await ctx.readSessionTerminal(session, { askOnly:query.get('ask') === '1' }));
      }
      if (req.method === 'POST') {
        if (!ctx.writeSessionTerminal) throw err('Terminal input is not available on this device.', 405);
        const result = await ctx.writeSessionTerminal(session, await readJson(req));
        const status = result?.status || 200;
        return json(res, status, result?.value !== undefined ? result.value : result);
      }
      throw err('Not allowed.', 405);
    }
    if (req.method !== 'GET') throw err('Not allowed.', 405);
    if (!session.cwd || !fs.existsSync(session.cwd)) throw err('This session has no project folder on this device.', 404);
    const { abs } = checkPath(session.cwd, { roots:store.roots() });
    const scope = query.get('scope') === 'branch' ? 'branch' : 'uncommitted';
    const slashes = p => String(p).split(path.sep).join('/');
    if (kind === 'files') { const found = listArtifacts(abs); return json(res, 200, { root:path.basename(abs), ...found, files:found.files.map(f => ({ ...f, path:slashes(f.path) })) }); }
    if (kind === 'file') {
      const file = resolveInside(abs, query.get('path'));
      if (!file) throw err('That file is not available.', 404);
      return sendFile(req, res, file, query.get('download') === '1');
    }
    if (kind === 'changes') return json(res, 200, scope === 'branch' ? await branchChanges(abs) : await gitChanges(abs));
    return json(res, 200, scope === 'branch' ? await branchFileDiff(abs, String(query.get('path') || '')) : await fileDiff(abs, String(query.get('path') || '')));
  }
  // The Mac's pages asking for that, for a session on another device: answered by streaming that device's reply through.
  async function proxySession(req, res, device, id, kind, search) {
    const target = await requireShed(device);
    const route = `/mesh/v1/s/${encodeURIComponent(id)}/${kind}${search || ''}`;
    const r = await peerRequest(target, route, { method:req.method, raw:true, json:req.method === 'POST' ? {} : undefined, headers:req.headers.range ? { Range:req.headers.range } : {}, timeout:60000 });
    if (!r.stream) { res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' }); return res.end(JSON.stringify(r)); }
    const pass = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition', 'content-security-policy', 'x-content-type-options', 'x-frame-options'];
    const out = Object.fromEntries(pass.filter(h => r.headers[h]).map(h => [h, r.headers[h]]));
    if (kind === 'file' && r.status >= 200 && r.status < 300) {
      const isDownload = new URLSearchParams(String(search || '').replace(/^\?/, '')).get('download') === '1';
      out['cache-control'] = 'private, no-store';
      out['x-content-type-options'] = 'nosniff';
      if (isDownload) {
        out['content-type'] = 'application/octet-stream';
        out['x-frame-options'] = 'DENY';
        if (!out['content-disposition']) out['content-disposition'] = 'attachment';
        else if (!/^attachment\b/i.test(out['content-disposition'])) out['content-disposition'] = out['content-disposition'].replace(/^inline\b/i, 'attachment');
      } else {
        out['x-frame-options'] = 'SAMEORIGIN';
        if (!out['content-security-policy']) out['content-security-policy'] = "frame-ancestors 'self'";
      }
    }
    res.writeHead(r.status, out);
    r.stream.on('error', () => res.destroy());
    res.on('close', () => r.stream.destroy());
    if (req.method === 'HEAD') { r.stream.destroy(); return res.end(); }
    r.stream.pipe(res);
  }
  async function peerSessionJson(device, id, kind, search = '', { method = 'GET', json: bodyJson, timeout = 30000 } = {}) {
    const target = await requireShed(device);
    if (target.self) throw err('That session is on this device.', 400);
    const route = `/mesh/v1/s/${encodeURIComponent(id)}/${kind}${search || ''}`;
    return peerRequest(target, route, { method, json:bodyJson, timeout });
  }
  async function onDevice(name, local, remote) {
    const device = await requireShed(name);
    return device.self ? local() : remote(device);
  }
  async function uiRoute(req, res, pathname, input, send) {
    try {
      if (pathname === '/api/mesh' && req.method === 'GET') return send(res, 200, { ...(await devices({ fresh:new URL(req.url, 'http://x').searchParams.get('fresh') === '1' })), pipes:store.pipes().map(publicPipe), roots:store.roots() });
      if (pathname === '/api/mesh/settings' && req.method === 'POST') { store.setEnabled(input.enabled !== false); await ensureListening(); return send(res, 200, { enabled:store.enabled, listening:listener.address, listenError:listener.error }); }
      if (pathname === '/api/mesh/trust' && req.method === 'POST') { if (!DEVICE.test(String(input.name || ''))) throw err('Pick a device.'); store.setTrusted(input.name, input.trusted !== false); return send(res, 200, { trusted:store.trusted() }); }
      const d = pathname.match(/^\/api\/mesh\/d\/([a-z0-9-]{1,63})\/(sessions|tasks|files)(?:\/(.+))?$/);
      if (d) {
        const [, name, kind, rest] = d;
        const id = rest ? decodeURIComponent(rest) : '';
        const searchPath = new URL(req.url, 'http://x').searchParams.get('path') || '~';
        if (kind === 'sessions' && !id && req.method === 'GET') return send(res, 200, await onDevice(name, () => ({ sessions:localSessions() }), dev => peerRequest(dev, '/mesh/v1/sessions')));
        if (kind === 'sessions' && id && req.method === 'GET') return send(res, 200, await onDevice(name, () => localSession(id), dev => peerRequest(dev, `/mesh/v1/sessions/${encodeURIComponent(id)}`)));
        if (kind === 'tasks' && !id && req.method === 'POST') return send(res, 201, await onDevice(name, () => localTask(input), dev => peerRequest(dev, '/mesh/v1/tasks', { method:'POST', json:input, timeout:60000 })));
        if (kind === 'tasks' && id && req.method === 'GET') return send(res, 200, await onDevice(name, () => localTaskGet(id), dev => peerRequest(dev, `/mesh/v1/tasks/${encodeURIComponent(id)}`)));
        if (kind === 'files' && req.method === 'GET') return send(res, 200, await onDevice(name, () => localFiles(searchPath), dev => peerRequest(dev, `/mesh/v1/files/list?${q({ path:searchPath })}`)));
      }
      if (pathname === '/api/mesh/handoff' && req.method === 'POST') {
        const from = await resolve(input.from || '');
        const payload = { sessionId:input.sessionId, device:input.to, prompt:String(input.prompt || ''), bringFolder:Boolean(input.bringFolder), ...(input.skipPermissions !== undefined ? { skipPermissions:Boolean(input.skipPermissions) } : {}) };
        return send(res, 201, from.self ? await handoffPush(payload) : await peerRequest(await requireShed(input.from), '/mesh/v1/handoff', { method:'POST', json:payload, timeout:30 * 60 * 1000 }));
      }
      if (pathname === '/api/mesh/transfer' && req.method === 'POST') return send(res, 201, await transfer({ from:input.from, to:input.to, move:Boolean(input.move) }));
      if (pathname === '/api/mesh/pipes' && req.method === 'POST') return send(res, 201, { pipe:publicPipe(await addPipe(input, 'you')) });
      const pm = pathname.match(/^\/api\/mesh\/pipes\/([\w-]{1,20})\/(remove|toggle|run)$/);
      if (pm && req.method === 'POST') {
        const pipe = store.pipes().find(x => x.id === pm[1]);
        if (!pipe) throw err('That folder link is gone.', 404);
        if (pm[2] === 'remove') store.removePipe(pipe.id);
        else if (pm[2] === 'toggle') store.updatePipe(pipe.id, { enabled:pipe.enabled === false });
        else return send(res, 200, await runPipe(pipe, { force:true }));
        return send(res, 200, { pipes:store.pipes().map(publicPipe) });
      }
      return send(res, 404, { error:'Not found.' });
    } catch (error) { return send(res, error.status && error.status < 600 ? error.status : 400, { error:error.message || 'Failed.' }); }
  }

  // --- The agent CLI (bin/shed): /api/agent/... -----------------------------------------------------------------------
  // A location is "<device>:<path>" or a path on this device (made absolute against the agent's own folder).
  async function location(text, cwd) {
    const raw = String(text || '').trim();
    const m = raw.match(/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?):(.*)$/i);
    if (m && !fs.existsSync(path.resolve(cwd || home, raw))) {
      const net = await tailnet();
      const name = m[1].toLowerCase();
      if (net.self && (name === net.self.name || net.peers.some(p => p.name === name || p.hostName.toLowerCase() === name))) return { device:name, path:m[2] || '' };
    }
    return { device:'', path:raw.startsWith('~') || path.isAbsolute(raw) ? raw : path.resolve(cwd || home, raw) };
  }
  async function agentRoute(req, res, pathname, input, send, caller) {
    try {
      if (pathname === '/api/agent/devices') {
        const info = await devices({ fresh:true });
        return send(res, 200, info);
      }
      if (pathname === '/api/agent/remote-sessions') {
        const device = await requireShed(input.device);
        const list = device.self ? localSessions() : (await peerRequest(device, '/mesh/v1/sessions')).sessions;
        const canMessage = s => (device.kind === 'agent' || s.liveState !== 'history') && ctx.talkers.includes(s.harness) && !s.agAppOnly;
        return send(res, 200, { device:device.name, sessions:list.filter(canMessage).map(s => ({ id:`${device.name}:${s.id}`, label:label[s.harness] || s.harness, project:s.cwd ? pathStyle(s.cwd).basename(s.cwd) : 'a project', title:s.title, state:s.liveState })) });
      }
      if (pathname === '/api/agent/run') {
        const prompt = String(input.prompt || '').trim();
        if (!prompt) throw err('Say what the new session should do.');
        const device = await requireShed(input.device);
        const net = await tailnet();
        const from = { id:caller?.id || 'agent', harness:caller?.harness || 'agent', cwd:caller?.cwd || '', title:caller?.title || '', device:net.self?.name || '' };
        const payload = { prompt, from, cwd:input.folder || undefined, harness:input.harness || 'auto', fromId:from.id };
        if (device.self) { const r = await acceptRun(payload, ''); return send(res, 201, { exchange:{ id:r.exchange.id, toLabel:r.exchange.toLabel } }); }
        const r = await peerRequest(device, '/mesh/v1/run', { method:'POST', json:payload, timeout:60000 });
        return send(res, 201, { exchange:{ id:`${device.name}:${r.exchange.id}`, toLabel:`${r.exchange.toLabel} on ${device.name}` } });
      }
      if (pathname === '/api/agent/transfer') {
        const from = await location(input.from, input.cwd), to = await location(input.to || '~/Shed Inbox', input.cwd);
        return send(res, 201, await transfer({ from, to, move:Boolean(input.move) }));
      }
      if (pathname === '/api/agent/files') {
        const where = await location(input.path || '~', input.cwd);
        return send(res, 200, await onDevice(where.device, () => localFiles(where.path), dev => peerRequest(dev, `/mesh/v1/files/list?${q({ path:where.path })}`)));
      }
      if (pathname === '/api/agent/pipes') {
        if (input.action === 'add') {
          const source = await location(input.source, input.cwd), dest = await location(input.dest, input.cwd);
          if (source.device) throw err('A folder link watches a folder on this device. Run it on the device that has the folder.');
          if (!dest.device) throw err('Say where to send things, like mac:~/Shed Inbox.');
          return send(res, 201, { pipe:publicPipe(await addPipe({ source:source.path, device:dest.device, dest:dest.path, mode:input.move ? 'move' : 'copy', every:input.every }, caller ? `${label[caller.harness] || caller.harness} · ${caller.cwd ? path.basename(caller.cwd) : 'a project'}` : 'an agent')) });
        }
        if (input.action === 'remove') { store.removePipe(String(input.id || '')); return send(res, 200, { pipes:store.pipes().map(publicPipe) }); }
        return send(res, 200, { pipes:store.pipes().map(publicPipe) });
      }
      return send(res, 404, { error:'Unknown command.' });
    } catch (error) { return send(res, error.status && error.status < 600 ? error.status : 400, { error:error.message || 'Failed.' }); }
  }

  return { start, devices, resolve, requireShed, pushLocal, proxySession, peerSessionJson, sessionExtra, uiRoute, agentRoute, forwardAsk, forwardExchange, splitDevice, transfer, handoffPush, runPipe, listener, peerRoute, ensureListening };
}
