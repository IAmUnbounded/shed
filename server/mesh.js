import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { findTailscale } from './remote.js';

// The mesh: Shed on every device of your tailnet, talking to each other. Each Shed listens on its own Tailscale address
// (never on Wi-Fi or loopback), so a caller's address is the WireGuard-authenticated address of a tailnet device.
// `tailscale whois` turns that address into the device and its owner. Only devices owned by the same Tailscale user,
// or devices you trusted by name, get in.
export const MESH_PORT = Number(process.env.SHED_MESH_PORT || 4380);
export const MESH_VERSION = 1;
export const deviceName = dns => String(dns || '').replace(/\.$/, '').split('.')[0].toLowerCase();
const TAILNET_V4 = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;
const TAILNET_V6 = /^fd7a:115c:a1e0:/i;
export const isTailnetIp = ip => TAILNET_V4.test(ip) || TAILNET_V6.test(ip);
const bareIp = ip => String(ip || '').replace(/^::ffff:/, '');

function run(bin, args, timeout = 5000) {
  return new Promise(resolve => execFile(bin, args, { encoding:'utf8', timeout, maxBuffer:8 * 1024 * 1024 }, (error, stdout, stderr) => resolve({ ok:!error, stdout:stdout || '', stderr:stderr || '', error })));
}

// --- The tailnet ---------------------------------------------------------------------------------------------------
export function parseStatus(data) {
  const self = data.Self || {};
  const userId = self.UserID;
  const peers = Object.values(data.Peer || {}).map(p => ({
    name:deviceName(p.DNSName || p.HostName), hostName:p.HostName || '', dnsName:String(p.DNSName || '').replace(/\.$/, ''),
    ip:(p.TailscaleIPs || []).find(ip => ip.includes('.')) || (p.TailscaleIPs || [])[0] || '', os:p.OS || '',
    online:Boolean(p.Online), sameOwner:p.UserID === userId, tags:p.Tags || [],
  })).filter(p => p.name && p.ip).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return {
    running:data.BackendState === 'Running',
    self:{ name:deviceName(self.DNSName || self.HostName), hostName:self.HostName || '', dnsName:String(self.DNSName || '').replace(/\.$/, ''), ip:(self.TailscaleIPs || []).find(ip => ip.includes('.')) || '', os:self.OS || '', userId },
    peers,
  };
}

let statusCache = { at:0, value:null };
export async function tailnet({ fresh = false, bin = findTailscale() } = {}) {
  if (!fresh && statusCache.value && Date.now() - statusCache.at < 10000) return statusCache.value;
  let value = { running:false, self:null, peers:[], detail:'Tailscale is not installed on this device.' };
  if (bin) {
    const res = await run(bin, ['status', '--json'], 4000);
    try { value = { ...parseStatus(JSON.parse(res.stdout)), detail:'' }; if (!value.running) value.detail = 'Tailscale is not running. Open Tailscale and sign in.'; }
    catch { value = { running:false, self:null, peers:[], detail:(res.stderr || 'Could not read Tailscale status.').trim().split('\n')[0] }; }
  }
  statusCache = { at:Date.now(), value };
  return value;
}

const whoisCache = new Map();
export async function whois(ip, { bin = findTailscale() } = {}) {
  const hit = whoisCache.get(ip);
  if (hit && Date.now() - hit.at < 60000) return hit.value;
  const res = await run(bin, ['whois', '--json', ip], 4000);
  let value = null;
  try {
    const data = JSON.parse(res.stdout);
    value = { name:deviceName(data.Node?.Name || data.Node?.ComputedName), userId:data.UserProfile?.ID, login:data.UserProfile?.LoginName || '', tags:data.Node?.Tags || [] };
  } catch {}
  whoisCache.set(ip, { at:Date.now(), value });
  return value;
}

// Who is calling the mesh listener: the device, and whether it may use it.
export async function identifyPeer(req, { status, trusted = [], lookup = whois }) {
  const ip = bareIp(req.socket.remoteAddress);
  if (!isTailnetIp(ip) || !status?.self) return { ok:false, why:'Only devices on your tailnet can use this.' };
  const who = await lookup(ip);
  if (!who?.name) return { ok:false, why:'Tailscale does not know this device.' };
  const sameOwner = who.userId !== undefined && who.userId === status.self.userId && !(who.tags || []).length;
  const ok = sameOwner || trusted.includes(who.name);
  return { ok, ip, name:who.name, login:who.login, why:ok ? '' : `${who.name} is not owned by you. Trust it in Shed's Devices page on ${status.self.name} first.` };
}

// --- Paths a peer may touch ----------------------------------------------------------------------------------------
// Inside the allowed folders (your home folder unless set otherwise), never through a hidden folder such as ~/.ssh,
// and never through a link that points outside them.
export function expandHome(p, home = os.homedir()) {
  p = String(p || '').trim();
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}
// App data folders in the home folder hold browser profiles, saved logins and app tokens, so they are private too.
const PRIVATE_HOME = new Set(['appdata', 'application data', 'local settings', 'library']);
const privateInHome = (abs, home) => {
  const rel = path.relative(home, abs);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel) && PRIVATE_HOME.has(rel.split(path.sep)[0].toLowerCase());
};
export function checkPath(p, { roots = [os.homedir()], home = os.homedir(), mustExist = false } = {}) {
  const expanded = expandHome(p, home);
  if (!expanded || !path.isAbsolute(expanded)) throw Object.assign(new Error('Give a full path, like ~/Documents/report.pdf.'), { status:400 });
  const abs = path.resolve(expanded);
  const root = roots.map(r => path.resolve(expandHome(r, home))).find(r => abs === r || abs.startsWith(r + path.sep));
  if (!root) throw Object.assign(new Error(`${abs} is outside the folders Shed shares (${roots.join(', ')}).`), { status:403 });
  if (path.relative(root, abs).split(path.sep).some(part => part.startsWith('.'))) throw Object.assign(new Error('Hidden folders (like ~/.ssh) are not shared.'), { status:403 });
  if (privateInHome(abs, home)) throw Object.assign(new Error('App data folders (like ~/Library or AppData) are not shared.'), { status:403 });
  if (fs.existsSync(abs)) {
    const real = fs.realpathSync(abs);
    const realRoots = roots.map(r => { const x = path.resolve(expandHome(r, home)); try { return fs.realpathSync(x); } catch { return x; } });
    if (!realRoots.some(r => real === r || real.startsWith(r + path.sep))) throw Object.assign(new Error('That path is a link to somewhere Shed does not share.'), { status:403 });
  } else if (mustExist) throw Object.assign(new Error(`${abs} does not exist.`), { status:404 });
  return { abs, root };
}

export function listFolder(abs, limit = 500, home = os.homedir()) {
  const stat = fs.statSync(abs);
  if (!stat.isDirectory()) return { path:abs, file:{ name:path.basename(abs), size:stat.size, modifiedAt:stat.mtime.toISOString() }, entries:[] };
  const entries = fs.readdirSync(abs, { withFileTypes:true }).filter(d => !d.name.startsWith('.') && !privateInHome(path.join(abs, d.name), home)).slice(0, limit).map(d => {
    let size = 0, modifiedAt = null;
    try { const s = fs.statSync(path.join(abs, d.name)); size = s.size; modifiedAt = s.mtime.toISOString(); } catch {}
    return { name:d.name, dir:d.isDirectory(), size, modifiedAt };
  }).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  return { path:abs, entries };
}

// --- Moving bytes: one tar stream per file or folder ---------------------------------------------------------------
// Heavy folders that can be rebuilt are left out when a whole project moves with a session.
// Windows has bsdtar in System32; a GNU tar earlier on the PATH (from Git) would read "C:\\…" as a remote host.
const TAR = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
export const PROJECT_EXCLUDES = ['node_modules', '.venv', 'venv', '__pycache__', '.next', '.turbo', '.cache', 'DerivedData', '.shed-incoming-*'];
const ENTRY = /^[^/\\\0]{1,255}$/;
export const validEntry = name => ENTRY.test(name) && name !== '.' && name !== '..' && !name.startsWith('.');

export function packTar(abs, { exclude = [] } = {}) {
  const child = spawn(TAR, ['-c', '-f', '-', ...exclude.flatMap(e => ['--exclude', e]), '-C', path.dirname(abs), path.basename(abs)], { stdio:['ignore', 'pipe', 'pipe'], env:{ ...process.env, COPYFILE_DISABLE:'1' } });
  let stderr = '';
  child.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
  child.done = new Promise(resolve => child.on('close', code => resolve({ code, stderr })));
  return child;
}

// Unpacks into a hidden folder next to the destination first, so a half-received file never shows up, then moves the
// entry into place. An entry that is already there is replaced ('overwrite') or the new one gets a free name ('rename').
export async function unpackTar(stream, destDir, entry, { onExists = 'rename' } = {}) {
  if (!validEntry(entry)) throw Object.assign(new Error('That file name is not allowed.'), { status:400 });
  fs.mkdirSync(destDir, { recursive:true });
  const staging = path.join(destDir, `.shed-incoming-${crypto.randomBytes(5).toString('hex')}`);
  fs.mkdirSync(staging);
  try {
    // bsdtar and GNU tar both refuse absolute paths and '..' by default; -o drops the sender's owner ids.
    const child = spawn(TAR, ['-x', '-o', '-f', '-', '-C', staging], { stdio:['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
    const closed = new Promise(resolve => child.on('close', resolve));
    stream.on('error', () => child.stdin.destroy());
    child.stdin.on('error', () => {});
    stream.pipe(child.stdin);
    const code = await closed;
    if (code !== 0) throw new Error(`The transfer was cut off or damaged${stderr ? `: ${stderr.trim().split('\n')[0]}` : '.'}`);
    const received = path.join(staging, entry);
    if (!fs.existsSync(received)) throw new Error('The transfer arrived empty.');
    let target = path.join(destDir, entry);
    if (fs.existsSync(target)) {
      if (onExists === 'overwrite') fs.rmSync(target, { recursive:true, force:true });
      else target = freeName(destDir, entry);
    }
    fs.renameSync(received, target);
    return { path:target, bytes:sizeOf(target) };
  } finally { fs.rmSync(staging, { recursive:true, force:true }); }
}
// A project folder that comes with a session lands on top of the folder that is already there, if any. A file there that
// is newer than the one arriving is kept.
export async function mergeTar(stream, destDir, { exclude = [] } = {}) {
  fs.mkdirSync(destDir, { recursive:true });
  const child = spawn(TAR, ['-x', '-o', '--keep-newer-files', ...exclude.flatMap(e => ['--exclude', e]), '-f', '-', '-C', destDir], { stdio:['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => { stderr = (stderr + d).slice(-2000); });
  child.stdin.on('error', () => {});
  stream.pipe(child.stdin);
  const code = await new Promise(resolve => child.on('close', resolve));
  if (code !== 0) throw Object.assign(new Error(`The folder did not arrive whole: ${stderr.trim().split('\n')[0]}`), { status:502 });
}
export function freeName(dir, entry) {
  const ext = path.extname(entry), base = ext && ext !== entry ? entry.slice(0, -ext.length) : entry;
  for (let n = 2; ; n++) { const candidate = path.join(dir, `${base} (${n})${ext === entry ? '' : ext}`); if (!fs.existsSync(candidate)) return candidate; }
}
export function sizeOf(abs, cap = 20000) {
  let total = 0, seen = 0;
  const walk = p => { if (seen++ > cap) return; const s = fs.lstatSync(p); if (s.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n)); else total += s.size; };
  try { walk(abs); } catch {}
  return total;
}
// A cheap fingerprint of a file or folder, to tell whether a folder link already sent this version of it.
export function signature(abs, cap = 5000) {
  let size = 0, mtime = 0, count = 0;
  const walk = p => { if (count++ > cap) return; const s = fs.lstatSync(p); mtime = Math.max(mtime, s.mtimeMs); if (s.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n)); else size += s.size; };
  walk(abs);
  return { sig:`${count}:${size}:${Math.round(mtime)}`, mtime };
}

// --- Talking to another Shed ---------------------------------------------------------------------------------------
// Plain http over the tailnet: WireGuard already encrypts and authenticates it end to end.
export function peerRequest(peer, route, { method = 'GET', json, stream, headers = {}, timeout = 15000, raw = false } = {}) {
  return new Promise((resolve, reject) => {
    const host = peer.ip.includes(':') ? `[${peer.ip}]` : peer.ip;
    const req = http.request({ host:peer.ip, port:peer.port || MESH_PORT, path:route, method, headers:{ Host:`${host}:${peer.port || MESH_PORT}`, ...(json !== undefined ? { 'Content-Type':'application/json' } : {}), ...(stream ? { 'Content-Type':'application/x-tar' } : {}), ...headers } }, res => {
      if (raw && res.statusCode < 300) return resolve({ status:res.statusCode, headers:res.headers, stream:res });
      let text = '';
      res.setEncoding('utf8');
      res.on('data', d => { if (text.length < 32 * 1024 * 1024) text += d; });
      res.on('end', () => {
        let data = {};
        try { data = text ? JSON.parse(text) : {}; } catch { data = { error:text.slice(0, 300) }; }
        if (res.statusCode >= 400) return reject(Object.assign(new Error(data.error || `${peer.name} answered ${res.statusCode}.`), { status:res.statusCode >= 500 ? 502 : res.statusCode }));
        resolve(data);
      });
    });
    req.setTimeout(timeout, () => req.destroy(Object.assign(new Error(`${peer.name} did not answer in time.`), { status:504 })));
    req.on('error', error => reject(Object.assign(new Error(error.status ? error.message : `Cannot reach Shed on ${peer.name}: ${error.code || error.message}.`), { status:error.status || 502 })));
    if (stream) { stream.on('error', error => req.destroy(error)); stream.pipe(req); }
    else req.end(json !== undefined ? JSON.stringify(json) : undefined);
  });
}

const helloCache = new Map();
export async function hello(peer, { fresh = false } = {}) {
  const hit = helloCache.get(peer.ip);
  if (!fresh && hit && Date.now() - hit.at < (hit.value ? 30000 : 15000)) return hit.value;
  let value = null;
  try { value = await peerRequest(peer, '/mesh/v1/hello', { timeout:2000 }); } catch (error) { value = error.status === 403 ? { refused:error.message } : null; }
  helloCache.set(peer.ip, { at:Date.now(), value });
  return value;
}

// --- Saved mesh settings and folder links --------------------------------------------------------------------------
export function meshStore(dataDir) {
  const file = path.join(dataDir, 'mesh.json');
  let data = { enabled:process.env.SHED_MESH !== '0', trusted:[], roots:[], pipes:[] };
  try { data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch {}
  const save = () => { fs.mkdirSync(dataDir, { recursive:true, mode:0o700 }); fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode:0o600 }); };
  return {
    get enabled() { return data.enabled !== false; },
    setEnabled(on) { data.enabled = Boolean(on); save(); },
    trusted:() => data.trusted || [],
    setTrusted(name, on) { const set = new Set(data.trusted || []); if (on) set.add(name); else set.delete(name); data.trusted = [...set]; save(); },
    roots:() => (data.roots || []).length ? data.roots : [os.homedir()],
    pipes:() => data.pipes || [],
    addPipe(pipe) { data.pipes = [...(data.pipes || []), pipe].slice(-50); save(); return pipe; },
    removePipe(id) { data.pipes = (data.pipes || []).filter(p => p.id !== id); save(); },
    updatePipe(id, patch) { const p = (data.pipes || []).find(x => x.id === id); if (p) { Object.assign(p, patch); save(); } return p; },
  };
}
export const publicPipe = p => ({ id:p.id, source:p.source, target:p.target, mode:p.mode, every:p.every, enabled:p.enabled !== false, createdAt:p.createdAt, lastRunAt:p.lastRunAt || null, lastSentAt:p.lastSentAt || null, sent:p.sentCount || 0, lastError:p.lastError || '', createdBy:p.createdBy || '' });

// Moving a Claude session: Claude keeps a session at ~/.claude/projects/<folder with every other character as ->/<id>.jsonl
// and resumes it only from that folder, so the transcript goes under the folder it will run in on the other device.
export const claudeProjectDir = cwd => cwd.replace(/[^a-zA-Z0-9]/g, '-');
// Where a folder on one device most likely lives on another: the same place under that device's home folder.
// Either device may be Windows, so both sides are read in their own style.
export const pathStyle = p => /^[A-Za-z]:[\\/]|\\/.test(String(p || '')) ? path.win32 : path.posix;
export function mapPath(p, fromHome, toHome) {
  if (!p) return p;
  const from = pathStyle(fromHome), to = pathStyle(toHome);
  const rel = from.relative(fromHome, p);
  if (rel === '') return toHome;
  if (rel.startsWith('..') || from.isAbsolute(rel)) return p;
  return to.join(toHome, ...rel.split(/[\\/]/));
}
export function rewriteTranscript(text, fromCwd, toCwd) {
  if (!fromCwd || !toCwd || fromCwd === toCwd) return text;
  const esc = s => JSON.stringify(s).slice(1, -1);
  return text.split(esc(fromCwd)).join(esc(toCwd));
}
