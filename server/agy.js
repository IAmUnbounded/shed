// Antigravity (`agy`) for the Shed agent on Windows and Linux: running it without a window, and reading its sessions.
//
// On Windows agy keeps its sign-in in Credential Manager, which only opens inside the person's own Windows session. The
// Shed agent runs outside it (it starts before anyone signs in), so there agy is started by a small helper
// (server/agy-helper.js) that Windows runs when the person signs in. Elsewhere the agent starts agy itself.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MODEL = /^[a-zA-Z0-9][\w.:/\-[\]]{0,99}$/;
const win = process.platform === 'win32';
const isShim = command => win && /\.(cmd|bat)$/i.test(command);

export function killTree(pid) {
  if (!pid) return;
  if (win) spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide:true, timeout:10000 });
  else { try { process.kill(pid, 'SIGTERM'); } catch {} }
}

// --- Running it ------------------------------------------------------------------------------------------------------
// The prompt goes in on stdin, so its length and characters never matter to a command line.
export function agyArgs({ model = '', conversation = '', skipPermissions = false }) {
  return ['--input-format', 'stream-json', '--output-format', 'stream-json',
    ...(MODEL.test(model) ? ['--model', model] : []), ...(UUID.test(conversation) ? ['--conversation', conversation] : []),
    ...(skipPermissions ? ['--dangerously-skip-permissions'] : ['--mode', 'accept-edits'])];
}
export const agyInput = prompt => `${JSON.stringify({ event:'user', message:{ role:'user', content:prompt } })}\n`;

// Reads agy's output lines into { conversation, output, status, error }.
export function agyReader() {
  const seen = { conversation:'', output:'', status:'', error:'' };
  let rest = '';
  const line = text => {
    let x;
    try { x = JSON.parse(text); } catch { return; }
    const id = x.conversation_id || x.step_update?.conversation_id || x.result?.conversation_id;
    if (UUID.test(id || '')) seen.conversation = id;
    if (x.event === 'step_update' && x.step_update?.text_delta) seen.output += x.step_update.text_delta;
    if (x.event === 'result' && x.result) {
      seen.status = String(x.result.status || '');
      if (x.result.response) seen.output = String(x.result.response);
      seen.error = String(x.result.error || '');
    }
  };
  return { seen, push(chunk) { const parts = (rest + chunk).split('\n'); rest = parts.pop(); parts.forEach(line); }, end() { if (rest) line(rest); rest = ''; } };
}

// Starts agy here. `done` is called once, with { code, stderr }.
export function startAgy(command, job, { onData, done }) {
  let stderr = '', over = false;
  const finish = code => { if (!over) { over = true; done({ code, stderr:stderr.trim() }); } };
  let child;
  const shim = isShim(command);
  try {
    child = spawn(shim ? `"${command}"` : command, agyArgs(job), { cwd:job.cwd, shell:shim, windowsHide:true, env:{ ...process.env, NO_COLOR:'1' }, stdio:['pipe', 'pipe', 'pipe'] });
  } catch (error) {
    stderr = error.message;
    finish(1);
    return { kill:() => {} };
  }
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', onData);
  child.stderr.on('data', d => { stderr = (stderr + d).slice(-8000); });
  child.stdin.on('error', () => {});
  child.stdin.end(agyInput(job.prompt));
  child.on('error', error => { stderr += error.message; finish(1); });
  child.on('close', code => finish(code ?? 1));
  return { kill:() => killTree(child.pid) };
}

// Whether agy answers and is signed in: `agy models` lists models only then.
export function checkAgy(command) {
  const shim = isShim(command);
  return new Promise(resolve => {
    let child;
    try {
      child = execFile(shim ? `"${command}"` : command, ['models'], { shell:shim, timeout:30000, windowsHide:true }, (error, stdout) => {
        if (error) return resolve(false);
        const cleaned = String(stdout || '').replace(/^(Fetching|Error).*$/gm, '');
        resolve(/^[a-z0-9][a-z0-9._-]{2,}\s+\S/im.test(cleaned) && !/\b(not signed in|sign in|login required|unauthorized)\b/i.test(cleaned));
      });
    } catch { return resolve(false); }
    child.stdin?.end();
  });
}

// --- The Windows helper: a loopback server only this user can call (the key is in a file in Shed's data folder) --------
const helperFile = dataDir => path.join(dataDir, 'agy-helper.json');
export function serveHelper({ dataDir, command, check = () => checkAgy(command) }) {
  const key = crypto.randomBytes(24).toString('base64url');
  let ready = false;
  const refresh = async () => { ready = await check(); setTimeout(refresh, ready ? 10 * 60000 : 60000).unref(); };
  const server = http.createServer((req, res) => {
    const given = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer /, '')), want = Buffer.from(key);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) { res.writeHead(401); return res.end(); }
    if (req.method === 'GET') { res.writeHead(200, { 'Content-Type':'application/json' }); return res.end(JSON.stringify({ ready })); }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', d => { body += d; });
    req.on('end', () => {
      let job;
      try { job = JSON.parse(body); } catch { res.writeHead(400); return res.end(); }
      res.writeHead(200, { 'Content-Type':'application/x-ndjson' });
      res.flushHeaders();
      res.on('error', () => {});
      let over = false;
      const run = startAgy(command, job, {
        onData:d => { if (!res.writableEnded && !res.destroyed) res.write(d); },
        done:result => { over = true; if (!res.writableEnded && !res.destroyed) res.end(`\n${JSON.stringify({ shedExit:result })}\n`); },
      });
      // The Shed agent hangs up to stop a run.
      res.on('close', () => { if (!over) run.kill(); });
    });
  });
  server.requestTimeout = 0;
  return new Promise(resolve => server.listen(0, '127.0.0.1', async () => {
    fs.mkdirSync(dataDir, { recursive:true });
    await refresh();
    fs.writeFileSync(helperFile(dataDir), JSON.stringify({ port:server.address().port, key, pid:process.pid }), { mode:0o600 });
    resolve(server);
  }));
}
function helperRequest(dataDir, method, body, onResponse, onError) {
  let at;
  try { at = JSON.parse(fs.readFileSync(helperFile(dataDir), 'utf8')); } catch { onError(new Error('no helper')); return null; }
  const req = http.request({ host:'127.0.0.1', port:at.port, method, path:'/', headers:{ Authorization:`Bearer ${at.key}` } }, onResponse);
  req.on('error', onError);
  req.end(body);
  return req;
}
export function helperReady(dataDir) {
  return new Promise(resolve => {
    const req = helperRequest(dataDir, 'GET', undefined, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', d => { text += d; });
      res.on('end', () => { try { resolve(JSON.parse(text).ready === true); } catch { resolve(false); } });
    }, () => resolve(false));
    req?.setTimeout(5000, () => { req.destroy(); resolve(false); });
  });
}
// The same as startAgy, but through the helper.
export function startThroughHelper(dataDir, job, { onData, done }) {
  let over = false, rest = '', exitResult = null;
  const finish = result => { if (!over) { over = true; done(result); } };
  const lost = () => finish({ code:1, stderr:'Lost contact with the Antigravity helper. It runs only while you are signed in to Windows on that device.' });
  const checkLine = line => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') || !trimmed.includes('"shedExit"')) return;
    try { const parsed = JSON.parse(trimmed); if (parsed?.shedExit) exitResult = parsed.shedExit; } catch {}
  };
  const req = helperRequest(dataDir, 'POST', JSON.stringify(job), res => {
    res.setEncoding('utf8');
    res.on('data', d => {
      onData(d);
      const parts = (rest + d).split('\n');
      rest = parts.pop();
      for (const line of parts) checkLine(line);
      if (rest.length > 100000 && !rest.includes('"shedExit"')) rest = '';
    });
    res.on('error', lost);
    res.on('close', () => {
      if (rest) checkLine(rest);
      if (exitResult) finish(exitResult);
      else lost();
    });
  }, lost);
  return { kill:() => { req?.destroy(); finish({ code:1, stderr:'' }); } };
}

// --- Its sessions ----------------------------------------------------------------------------------------------------
// Antigravity wraps what the person typed in tags and adds blocks of its own.
export function antigravityUserText(raw) {
  const text = String(raw || '');
  const req = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  if (req) return req[1].trim();
  return text.replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|ACTIVE_DOCUMENT|USER_INFORMATION)>[\s\S]*?<\/\1>/g, '').trim();
}
let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch {}

function folderOf(uris) {
  let list;
  try { list = [JSON.parse(uris)].flat(); } catch { list = [uris]; }
  for (const x of list) {
    if (typeof x !== 'string') continue;
    if (x.startsWith('file://')) { try { return fileURLToPath(x); } catch {} } else if (path.isAbsolute(x)) return x;
  }
  return '';
}
// Folder and title of each conversation, and which ones are subagents.
const summaryCache = new Map();
function summaries(cliDir) {
  const out = new Map();
  if (!DatabaseSync) return out;
  const dbFile = path.join(cliDir, 'conversation_summaries.db');
  const hit = summaryCache.get(dbFile);
  let db;
  try {
    db = new DatabaseSync(dbFile, { readOnly:true, timeout:2000 });
    for (const row of db.prepare('SELECT conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth FROM conversation_summaries').all())
      out.set(row.conversation_id, { title:row.title || '', cwd:folderOf(row.workspace_uris), sub:Boolean(row.parent_conversation_id) || Number(row.nesting_depth) > 0 });
    summaryCache.set(dbFile, out);
    return out;
  } catch { return hit || out; }
  finally { try { db?.close(); } catch {} }
}
const rowsOf = text => text.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const short = (text, max) => String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const firstLines = new Map();
export function agySessions({ cliDir = path.join(os.homedir(), '.gemini', 'antigravity-cli'), cwdOf = () => '' } = {}) {
  let ids = [];
  try { ids = fs.readdirSync(path.join(cliDir, 'brain')).filter(id => UUID.test(id)); } catch { return []; }
  const known = summaries(cliDir), list = [];
  for (const id of ids) {
    const about = known.get(id);
    if (about?.sub) continue;
    const file = path.join(cliDir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      const stat = fs.statSync(file);
      if (!firstLines.has(file)) {
        const fd = fs.openSync(file, 'r');
        let text;
        try { const buf = Buffer.alloc(256 * 1024); text = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8'); } finally { fs.closeSync(fd); }
        const first = short(rowsOf(text).filter(x => x.type === 'USER_INPUT' && x.source !== 'SYSTEM').map(x => antigravityUserText(x.content)).find(Boolean), 200);
        if (first) firstLines.set(file, first);
      }
      list.push({ id:`antigravity:${id}`, nativeId:id, harness:'antigravity', title:short(about?.title, 200) || firstLines.get(file) || 'Untitled Antigravity session', cwd:about?.cwd || cwdOf(`antigravity:${id}`) || '', updatedAt:stat.mtime.toISOString(), file });
    } catch {}
  }
  return list;
}
export function agyMessages(text) {
  return rowsOf(text).flatMap(x => {
    const said = x.type === 'USER_INPUT' && x.source !== 'SYSTEM' ? { role:'user', text:antigravityUserText(x.content) }
      : x.type === 'PLANNER_RESPONSE' && (!x.source || x.source === 'MODEL') && x.content ? { role:'assistant', text:String(x.content) } : null;
    return said?.text ? [{ ...said, text:said.text.slice(0, 12000), at:x.created_at || null }] : [];
  });
}
