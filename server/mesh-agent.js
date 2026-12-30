// The Shed agent: Shed for devices that are not a Mac (Windows, Linux). It joins the mesh of your tailnet so your other
// devices can send it files and folders, keep folder links with it, read its Claude, Codex and Antigravity sessions, start new ones
// and continue them, and move sessions to and from it. Agents run headless here (no Terminal window to watch).
// Only Node is needed: no npm packages. Run it with `node server/mesh-agent.js`; Windows installs it with
// bin/install-windows.ps1, which the Mac's Shed serves over the tailnet.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { meshStore, tailnet } from './mesh.js';
import { createMesh } from './mesh-api.js';
import { killTree, agyReader, startAgy, startThroughHelper, checkAgy, helperReady, agySessions, agyMessages } from './agy.js';
import { createRunLog, readTranscriptTerminal } from './terminal-log.js';
import { exchangeStore, refusal, depthFor, messagePrompt, describe } from './exchanges.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.SHED_DATA_DIR || process.env.JEV_DATA_DIR || path.join(root, '.jev-data');
const port = Number(process.env.SHED_PORT || process.env.PORT || 4378);
const home = os.homedir();
const win = process.platform === 'win32';
const label = { claude:'Claude', codex:'Codex', antigravity:'Antigravity' };
const HARNESSES = ['claude', 'codex', 'antigravity'];
const commands = { antigravity:'agy' };
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[0-9a-zA-Z_-]{1,80}$/;
const MODEL = /^[a-zA-Z0-9][\w.:/\-[\]]{0,99}$/;
fs.mkdirSync(dataDir, { recursive:true, mode:0o700 });
const log = (...a) => console.log(new Date().toISOString(), ...a);

// --- Which agents are installed ----------------------------------------------------------------------------------------
let installed = {};
function findCommand(name) {
  const res = spawnSync(win ? 'where.exe' : 'which', [name], { encoding:'utf8', timeout:4000, windowsHide:true });
  const all = (res.stdout || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  return all.find(x => /\.exe$/i.test(x)) || all.find(x => /\.(cmd|bat)$/i.test(x)) || all[0] || '';
}
function detect() { installed = Object.fromEntries(HARNESSES.map(h => [h, findCommand(commands[h] || h)]).filter(([, p]) => p)); }
detect();
setInterval(detect, 5 * 60 * 1000).unref();
// Antigravity is offered only while it can really run: signed in and, on Windows, with its helper up (see agy.js).
let agyReady = false;
async function checkAntigravity() {
  const was = agyReady;
  agyReady = Boolean(installed.antigravity) && await (win ? helperReady(dataDir) : checkAgy(installed.antigravity));
  if (was !== agyReady) log(`Antigravity is ${agyReady ? 'ready' : 'not ready'}`);
  setTimeout(checkAntigravity, win || !agyReady ? 60000 : 10 * 60000).unref();
}
checkAntigravity();
const ready = h => Boolean(installed[h]) && (h !== 'antigravity' || agyReady);

// --- Sessions: the transcripts Claude and Codex keep in the home folder ---------------------------------------------------
const roots = { claude:path.join(home, '.claude', 'projects'), codex:path.join(home, '.codex', 'sessions') };
function walk(dir, accept, depth, out = []) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes:true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory() && depth > 0 && e.name !== 'subagents') walk(p, accept, depth - 1, out);
    else if (e.isFile() && accept(p)) out.push(p);
  }
  return out;
}
function head(file, bytes = 256 * 1024) {
  const fd = fs.openSync(file, 'r');
  try { const buf = Buffer.alloc(bytes); const n = fs.readSync(fd, buf, 0, bytes, 0); return buf.subarray(0, n).toString('utf8'); } finally { fs.closeSync(fd); }
}
const rows = text => text.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => ['text', 'input_text', 'output_text'].includes(x?.type)).map(x => x.text).join('\n') : '';
const useful = t => t && t.trim().length > 1 && !/^<(command|local-command|system-reminder)/.test(t.trim()) && !t.includes('<environment_context>');
const clean = (t, n = 200) => String(t || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

const parsed = new Map();
function record(file, harness) {
  const stat = fs.statSync(file);
  const key = `${stat.mtimeMs}:${stat.size}`;
  const hit = parsed.get(file);
  if (hit?.key === key) return hit.item;
  try {
    let item = null;
    const lines = rows(head(file));
    if (harness === 'claude') {
      const first = lines.find(x => x.type === 'user' && !x.isSidechain && useful(textOf(x.message?.content)));
      const id = first?.sessionId || path.basename(file, '.jsonl');
      if (UUID.test(id)) item = { id:`claude:${id}`, nativeId:id, harness, title:clean(textOf(first?.message?.content)) || 'Untitled Claude session', cwd:first?.cwd || lines.find(x => x.cwd)?.cwd || '', updatedAt:stat.mtime.toISOString(), file };
    } else {
      const meta = lines.find(x => x.type === 'session_meta')?.payload || {};
      const first = lines.find(x => x.type === 'response_item' && x.payload?.type === 'message' && x.payload.role === 'user' && useful(textOf(x.payload.content)) && !textOf(x.payload.content).includes('AGENTS.md'));
      const id = path.basename(file).match(/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i)?.[1] || meta.id;
      if (id && (UUID.test(id) || SAFE_ID.test(String(id)))) item = { id:`codex:${id}`, nativeId:String(id), harness, title:clean(textOf(first?.payload?.content)) || 'Untitled Codex session', cwd:meta.cwd || '', updatedAt:stat.mtime.toISOString(), file };
    }
    if (!item && hit?.item) return hit.item;
    parsed.set(file, { key, item });
    return item;
  } catch (error) {
    if (hit?.item) return hit.item;
    throw error;
  }
}
// Claude Code writes ~/.claude/sessions/<pid>.json for each running session (id, folder, busy or idle) and leaves it
// behind if it crashes, so only files whose process is still alive count.
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
function claudeRunning() {
  const live = new Map(), dir = path.join(home, '.claude', 'sessions');
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => /^\d+\.json$/.test(n)); } catch { return live; }
  for (const name of names) {
    try {
      const x = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const pid = Number(x.pid || name.split('.')[0]);
      if (x.sessionId && Number.isInteger(pid) && pid > 0 && pidAlive(pid)) live.set(`claude:${x.sessionId}`, { state:x.status === 'busy' ? 'working' : 'open', pid });
    } catch {}
  }
  return live;
}
let cache = { at:0, list:[] };
const taskLogs = new Map();
const runLogs = new Map();
function pruneLogs(map, limit = 40) {
  while (map.size > limit) map.delete(map.keys().next().value);
}
function attachRunLog(task, runLog) {
  taskLogs.set(task.id, runLog);
  pruneLogs(taskLogs);
  if (task.sessionId) {
    runLogs.set(task.sessionId, runLog);
    pruneLogs(runLogs);
  }
}
function sessions(force = false) {
  if (!force && Date.now() - cache.at < 5000) return cache.list;
  const list = [];
  for (const file of walk(roots.claude, f => f.endsWith('.jsonl'), 1)) { try { const r = record(file, 'claude'); if (r) list.push(r); } catch {} }
  for (const file of walk(roots.codex, f => f.endsWith('.jsonl'), 4)) { try { const r = record(file, 'codex'); if (r) list.push(r); } catch {} }
  list.push(...agySessions({ cwdOf:id => tasks.find(t => t.sessionId === id)?.cwd }));
  // Open means Claude Code is running it right now (its ~/.claude/sessions/<pid>.json says so, busy or idle), or Shed is
  // running it headless. Codex leaves no such file: used in the last hour counts as open.
  const busy = new Set(tasks.filter(t => t.status === 'running' && t.sessionId).map(t => t.sessionId));
  const live = claudeRunning();
  const state = s => busy.has(s.id) ? 'working'
    : live.has(s.id) ? live.get(s.id).state
    : s.harness === 'codex' && Date.now() - Date.parse(s.updatedAt) < 3600000 ? 'open'
    : 'history';
  cache = { at:Date.now(), list:list.map(s => ({ ...s, liveState:state(s), pid:live.get(s.id)?.pid || 0, canEnd:busy.has(s.id) || live.has(s.id), terminalKind:'log', hasTerminal:Boolean(s.file || runLogs.has(s.id) || busy.has(s.id)) })).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)) };
  return cache.list;
}
const publicSession = ({ file, nativeId, pid, ...rest }) => rest;
// Stops a session: its Claude Code process (with what it started) and any headless run of it by Shed. The terminal
// window it ran in stays open at its prompt.
async function endSession(session) {
  const fresh = sessions(true).find(s => s.id === session.id) || session;
  let stopped = 0;
  if (fresh.pid) { killTree(fresh.pid); stopped++; }
  for (const task of tasks.filter(t => t.status === 'running' && t.sessionId === session.id)) {
    const child = running.get(task.id);
    if (child) { task.status = 'cancelling'; child.kill(); stopped++; }
  }
  saveTasks(); setTimeout(() => sessions(true), 1500);
  if (!stopped) throw Object.assign(new Error('That session is not running.'), { status:409 });
  return { ok:true, ended:true };
}
function sessionMessages(session) {
  let text;
  try { const size = fs.statSync(session.file).size; text = size > 8 * 1024 * 1024 ? (() => { const fd = fs.openSync(session.file, 'r'); const buf = Buffer.alloc(4 * 1024 * 1024); fs.readSync(fd, buf, 0, buf.length, size - buf.length); fs.closeSync(fd); return buf.toString('utf8'); })() : fs.readFileSync(session.file, 'utf8'); } catch { return []; }
  if (session.harness === 'antigravity') return agyMessages(text).slice(-200);
  const out = [];
  for (const x of rows(text)) {
    if (session.harness === 'claude' && ['user', 'assistant'].includes(x.type) && !x.isSidechain) {
      const t = textOf(x.message?.content);
      if (useful(t)) out.push({ role:x.type, text:t.slice(0, 12000), at:x.timestamp || null });
    } else if (session.harness === 'codex' && x.type === 'response_item' && x.payload?.type === 'message' && ['user', 'assistant'].includes(x.payload.role)) {
      const t = textOf(x.payload.content);
      if (useful(t) && !t.includes('AGENTS.md')) out.push({ role:x.payload.role, text:t.slice(0, 12000), at:x.timestamp || null });
    }
  }
  return out.slice(-200);
}

// --- Tasks: one headless agent run each ----------------------------------------------------------------------------------
const taskFile = path.join(dataDir, 'tasks.json');
let tasks = [];
try { tasks = JSON.parse(fs.readFileSync(taskFile, 'utf8')); } catch {}
for (const t of tasks) if (t.status === 'running') Object.assign(t, { status:'failed', error:'The Shed agent restarted while this was running.' });
const saveTasks = () => fs.writeFileSync(taskFile, JSON.stringify(tasks.slice(0, 200)), { mode:0o600 });
const publicTask = ({ agentPrompt, ...rest }) => rest;
const titleFor = p => p.replace(/\s+/g, ' ').trim().slice(0, 90);
const running = new Map();

function workspaceFor(prompt) {
  const slug = String(prompt).toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter(w => w.length > 2).slice(0, 4).join('-').slice(0, 40) || 'session';
  const base = path.join(home, 'Shed Workspaces');
  let name = slug;
  for (let n = 2; fs.existsSync(path.join(base, name)); n++) name = `${slug}-${n}`;
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive:true });
  return dir;
}
// npm installs agents as .cmd shims, which Windows only runs through a shell. Every argument is fixed or checked against
// a strict pattern, and the prompt itself goes in on stdin, so nothing typed by anyone reaches the shell.
function launch(command, args, cwd) {
  const shim = win && /\.(cmd|bat)$/i.test(command);
  return spawn(shim ? `"${command}"` : command, args, { cwd, shell:shim, windowsHide:true, env:{ ...process.env, NO_COLOR:'1' }, stdio:['pipe', 'pipe', 'pipe'] });
}
function finishTask(task, { failed, output, error, sessionId }) {
  running.delete(task.id);
  Object.assign(task, { status:task.status === 'cancelling' ? 'cancelled' : failed ? 'failed' : 'completed', output:output.slice(-120000), error:failed ? error.slice(-4000) : '', sessionId, updatedAt:new Date().toISOString() });
  saveTasks(); sessions(true); exchanges.sync(id => tasks.find(t => t.id === id));
  log(`task ${task.id} ${task.status}`);
}
function runAntigravity(task, session) {
  const reader = agyReader(), { seen } = reader;
  const runLog = createRunLog({ harness:'antigravity', prompt:task.prompt, cwd:task.cwd, device:os.hostname() });
  attachRunLog(task, runLog);
  const job = { prompt:task.agentPrompt || task.prompt, cwd:task.cwd, model:task.model, conversation:session?.nativeId || '', skipPermissions:task.skipPermissions };
  const events = {
    onData:d => {
      runLog.pushStdout(d);
      reader.push(d);
      if (seen.conversation && !task.sessionId) { task.sessionId = `antigravity:${seen.conversation}`; saveTasks(); attachRunLog(task, runLog); }
    },
    done:({ code, stderr }) => {
      reader.end();
      if (stderr) runLog.pushStderr(stderr);
      const sessionId = task.sessionId || (seen.conversation ? `antigravity:${seen.conversation}` : null);
      if (sessionId) { task.sessionId = sessionId; attachRunLog(task, runLog); }
      const failed = code !== 0 || (seen.status !== '' && seen.status !== 'SUCCESS');
      const status = task.status === 'cancelling' ? 'cancelled' : failed ? 'failed' : 'completed';
      runLog.finish({ status, error:failed ? (seen.error || stderr || `Exited with code ${code}.`) : '' });
      finishTask(task, { failed, output:seen.output.trim(), error:seen.error || stderr || `Exited with code ${code}.`, sessionId });
    },
  };
  running.set(task.id, null);
  const child = win ? startThroughHelper(dataDir, job, events) : startAgy(installed.antigravity, job, events);
  if (running.has(task.id)) running.set(task.id, child);
}
function run(task, session) {
  const { harness } = task;
  if (harness === 'antigravity') return runAntigravity(task, session);
  const runLog = createRunLog({ harness, prompt:task.prompt, cwd:task.cwd, device:os.hostname() });
  attachRunLog(task, runLog);
  const model = task.model && MODEL.test(task.model) ? ['--model', task.model] : [];
  const args = harness === 'claude'
    ? ['-p', '--output-format', 'stream-json', '--verbose', ...model, ...(session ? ['--resume', session.nativeId] : []), ...(task.skipPermissions ? ['--dangerously-skip-permissions'] : ['--permission-mode', 'acceptEdits'])]
    : session ? ['exec', 'resume', '--json', '--skip-git-repo-check', ...model, ...(task.skipPermissions ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--full-auto']), session.nativeId, '-']
    : ['exec', '--json', '--skip-git-repo-check', ...model, ...(task.skipPermissions ? ['--dangerously-bypass-approvals-and-sandbox'] : ['--full-auto']), '-'];
  let child;
  try { child = launch(installed[harness], args, task.cwd); }
  catch (error) { runLog.finish({ status:'failed', error:error.message }); Object.assign(task, { status:'failed', error:error.message, updatedAt:new Date().toISOString() }); saveTasks(); return; }
  running.set(task.id, { kill:() => killTree(child.pid) });
  let out = '', errText = '';
  child.stdout.on('data', d => {
    out += d;
    runLog.pushStdout(d);
    if (harness === 'codex') {
      const id = out.match(/"thread_id"\s*:\s*"([0-9a-f-]{36})"/i)?.[1];
      if (id && !task.sessionId) { task.sessionId = `codex:${id}`; saveTasks(); attachRunLog(task, runLog); }
    } else if (harness === 'claude' && !task.sessionId) {
      const id = out.match(/"session_id"\s*:\s*"([0-9a-f-]{36})"/i)?.[1];
      if (id) { task.sessionId = `claude:${id}`; saveTasks(); attachRunLog(task, runLog); }
    }
  });
  child.stderr.on('data', d => { errText = (errText + d).slice(-8000); runLog.pushStderr(d); });
  child.stdin.on('error', () => {});
  child.stdin.end(task.agentPrompt || task.prompt);
  child.on('error', error => { errText += error.message; runLog.pushStderr(error.message); });
  child.on('close', code => {
    let output = '', sessionId = task.sessionId, failed = code !== 0;
    if (harness === 'claude') {
      const result = rows(out).reverse().find(x => x.type === 'result' || x.result !== undefined);
      if (result) { output = String(result.result || ''); if (result.session_id) sessionId = `claude:${result.session_id}`; failed = failed || result.is_error === true; }
      else output = out.trim();
    } else {
      for (const x of rows(out)) {
        const item = x.item || x.msg || {};
        if ((x.type === 'item.completed' && item.type === 'agent_message') || item.type === 'agent_message') output = item.text || item.message || output;
      }
    }
    if (sessionId) { task.sessionId = sessionId; attachRunLog(task, runLog); }
    const status = task.status === 'cancelling' ? 'cancelled' : failed ? 'failed' : 'completed';
    runLog.finish({ status, error:failed ? (errText.trim() || output || `Exited with code ${code}.`) : '' });
    finishTask(task, { failed, output, error:errText.trim() || output || `Exited with code ${code}.`, sessionId });
  });
}
async function createTask(input) {
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) return { status:400, value:{ error:'Write a message first.' } };
  let session = null, harness, cwd;
  if (input.sessionId) {
    session = sessions(true).find(s => s.id === input.sessionId);
    if (!session) return { status:404, value:{ error:'Session not found.' } };
    if ([...running.keys()].some(id => tasks.find(t => t.id === id)?.sessionId === session.id)) return { status:409, value:{ error:'This session is already running a task.' } };
    harness = session.harness;
    cwd = session.cwd && fs.existsSync(session.cwd) ? session.cwd : '';
    if (!cwd) return { status:409, value:{ error:`This session's folder (${session.cwd || 'unknown'}) is not on this device.` } };
  } else {
    harness = HARNESSES.includes(input.harness) ? input.harness : HARNESSES.find(ready);
    cwd = input.anyCwd && input.cwd && fs.existsSync(input.cwd) ? input.cwd : workspaceFor(prompt);
  }
  if (!harness || !installed[harness]) return { status:409, value:{ error:`${label[harness] || 'No agent'} is not installed on ${os.hostname()}. Install Claude Code, Codex or Antigravity there first.` } };
  if (!ready(harness)) return { status:409, value:{ error:`Antigravity cannot run on ${os.hostname()} right now. Sign in ${win ? 'to Windows there, and ' : ''}to agy (run it once in a terminal), then try again in a minute.` } };
  const task = { id:crypto.randomUUID(), prompt, agentPrompt:input.agentPrompt || prompt, title:titleFor(prompt), mode:'build', status:'running', harness, sessionId:session?.id || null, cwd, model:input.model || '', skipPermissions:Boolean(input.skipPermissions), delivery:'headless', routeReason:session ? 'Continues the session headless on this device.' : `New ${label[harness]} session, run headless on this device.`, output:'', error:'', createdAt:new Date().toISOString(), updatedAt:new Date().toISOString() };
  tasks.unshift(task); saveTasks();
  run(task, session);
  sessions(true);
  return { status:201, value:{ task:publicTask(task) } };
}

async function cancelTask(id) {
  const task = tasks.find(t => t.id === id), child = running.get(id);
  if (!task) return { status:404, value:{ error:'Task not found.' } };
  if (child) { task.status = 'cancelling'; saveTasks(); child.kill(); }
  return { status:200, value:{ task:publicTask(task) } };
}

// --- Exchanges (agents asking sessions things) -----------------------------------------------------------------------
const exchanges = exchangeStore(dataDir);
async function sendExchange({ kind, from, to, message, agentPrompt, target, depth = 0 }) {
  const { status, value } = await createTask({ prompt:message, agentPrompt, sessionId:target.id });
  if (status >= 400) throw Object.assign(new Error(value.error), { status });
  const exchange = exchanges.add({ id:crypto.randomUUID().slice(0, 8), kind, from:from.id, to:to.id, message, taskId:value.task.id, depth, status:'sending', createdAt:new Date().toISOString() });
  return { exchange, task:value.task };
}
setInterval(() => exchanges.sync(id => tasks.find(t => t.id === id)), 3000).unref();

async function readSessionTerminal(session, { askOnly = false } = {}) {
  const activeTask = tasks.find(t => t.status === 'running' && t.sessionId === session.id);
  const runLog = (activeTask && taskLogs.get(activeTask.id)) || runLogs.get(session.id) || null;
  const canStop = Boolean(activeTask || session.pid);
  if (askOnly) return { tty:'', terminalKind:'log', interactive:false, canStop, running:Boolean(activeTask), question:null };
  const transcript = readTranscriptTerminal(session);
  const liveText = runLog ? runLog.text() : '';
  let text = '';
  if (runLog?.running) {
    text = transcript ? `${transcript}\n\n─── Live headless run ───\n\n${liveText}` : liveText;
  } else if (transcript) {
    text = transcript;
  } else if (liveText) {
    text = liveText;
  } else {
    text = 'No terminal output recorded for this session yet.';
  }
  return { tty:'', terminalKind:'log', interactive:false, canStop, running:Boolean(activeTask), text, question:null };
}
async function writeSessionTerminal(session, input) {
  if (input?.text === '\u0003') {
    await endSession(session);
    return { status:200, value:{ ok:true, stopped:true } };
  }
  return { status:409, value:{ error:'This device runs headless. Send a message from the prompt line, or tap Stop to interrupt a running task.' } };
}

// --- The mesh -----------------------------------------------------------------------------------------------------------
const shedCli = win ? 'shed' : `node ${JSON.stringify(path.join(root, 'bin', 'shed'))}`;
const mesh = createMesh({
  kind:'agent', store:meshStore(dataDir), label, shedCli, talkers:HARNESSES, exchanges,
  sessions, publicSession, sessionMessages, endSession, createTask, cancelTask, sendExchange, refreshQueuedTasks:() => {}, syncExchanges:() => exchanges.sync(id => tasks.find(t => t.id === id)), broadcast:() => {},
  readSessionTerminal, writeSessionTerminal,
  task:id => tasks.find(t => t.id === id), publicTask, markTask:(id, patch) => { const t = tasks.find(x => x.id === id); if (t) { Object.assign(t, patch); saveTasks(); } },
  readyHarnesses:() => HARNESSES.filter(ready),
});

// --- The agent CLI on this device (bin/shed), on loopback only -----------------------------------------------------------
const agentKey = crypto.randomBytes(24).toString('base64url');
const send = (res, status, value) => { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' }); res.end(JSON.stringify(value)); };
const readBody = req => new Promise(resolve => { let t = ''; req.setEncoding('utf8'); req.on('data', d => { t += d; }); req.on('end', () => { try { resolve(t ? JSON.parse(t) : {}); } catch { resolve({}); } }); });
const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a || '')), bb = Buffer.from(String(b || ''));
  return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};
const server = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    if (pathname === '/' && local) {
      res.writeHead(200, { 'Content-Type':'text/plain; charset=utf-8' });
      const net = await tailnet().catch(() => null);
      return res.end(`Shed agent on ${net?.self?.name || os.hostname()}\nMesh: ${mesh.listener.address || mesh.listener.error || 'starting'}\nAgents: ${Object.keys(installed).join(', ') || 'none installed'}\nTasks: ${tasks.length}, running ${running.size}\n`);
    }
    const supplied = (req.headers.authorization || '').replace(/^Bearer /i, '');
    if (!pathname.startsWith('/api/agent/') || !local || !safeEqual(supplied, agentKey)) return send(res, 401, { error:'Run this from a shell on this device.' });
    const input = req.method === 'POST' ? await readBody(req) : {};
    // Agents here run headless and cannot be told apart, so a message is "from an agent on this device".
    const net = await tailnet();
    const caller = { id:'agent', harness:'agent', cwd:typeof input.cwd === 'string' ? input.cwd : '', title:`an agent on ${net.self?.name || os.hostname()}` };
    if (pathname === '/api/agent/sessions') {
      const list = sessions(true);
      const visible = [...list.filter(s => s.liveState !== 'history'), ...list.filter(s => s.liveState === 'history').slice(0, 20)];
      return send(res, 200, { sessions:visible.map(s => ({ id:s.id, label:label[s.harness], project:s.cwd ? path.basename(s.cwd) : 'a project', title:s.title, state:s.liveState })) });
    }
    if (pathname === '/api/agent/ask') {
      const message = String(input.message || '').trim();
      if (!message) return send(res, 400, { error:'Say what to send.' });
      const depth = depthFor(caller.id, exchanges.open());
      const remote = mesh.splitDevice(input.to).device ? await mesh.forwardAsk({ from:caller, to:input.to, message, depth }) : null;
      if (remote) return send(res, 201, { exchange:remote });
      const found = sessions(true).find(s => s.id === mesh.splitDevice(input.to).id);
      const to = found && found.liveState === 'history' ? { ...found, liveState:'open' } : found;
      const why = refusal({ from:caller, to, open:exchanges.open() });
      if (why) return send(res, 409, { error:why });
      const { exchange } = await sendExchange({ kind:'ask', from:caller, to, message, agentPrompt:messagePrompt(caller, message, shedCli), target:to, depth });
      return send(res, 201, { exchange:{ id:exchange.id, toLabel:describe(to) } });
    }
    const ex = pathname.match(/^\/api\/agent\/exchanges\/([\w:-]{1,110})$/);
    if (ex) {
      const remote = mesh.splitDevice(ex[1]).device ? await mesh.forwardExchange(ex[1]) : null;
      if (remote) return send(res, 200, remote);
      exchanges.sync(id => tasks.find(t => t.id === id));
      const x = exchanges.get(mesh.splitDevice(ex[1]).id);
      if (!x) return send(res, 404, { error:'There is no exchange with that id.' });
      const to = sessions().find(s => s.id === x.to);
      return send(res, 200, { exchange:{ id:x.id, status:x.status, reply:x.reply || '', error:x.error || '', toLabel:to ? describe(to) : 'the new session' } });
    }
    return mesh.agentRoute(req, res, pathname, input, send, null);
  } catch (error) { return send(res, error.status || 400, { error:error.message }); }
});
server.listen(port, '127.0.0.1', () => {
  fs.writeFileSync(path.join(dataDir, 'agent.json'), JSON.stringify({ port, key:agentKey }), { mode:0o600 });
  log(`Shed agent ready. Agents installed: ${Object.keys(installed).join(', ') || 'none'}. Status: http://127.0.0.1:${port}/`);
  mesh.start();
  setTimeout(() => log(`Mesh: ${mesh.listener.address || mesh.listener.error || 'waiting for Tailscale'}`), 5000).unref();
});
server.on('error', error => { console.error(`Could not start on port ${port}: ${error.message}`); process.exit(1); });
