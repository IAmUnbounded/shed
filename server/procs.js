import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';

// The status loops ask about processes (which agents run, their TTYs, start times, arguments, open files) every few
// seconds. Running `ps`/`lsof` synchronously for that froze the whole server whenever the Mac was busy: a loaded machine
// makes each call take seconds, and requests (the phone included) timed out meanwhile. Instead one snapshot is taken in
// the background with async calls and the loops read from it. A snapshot is at most a few seconds old, which is fine
// for status; checks that guard typing into a terminal still ask `ps` directly.

const REFRESH_MS = 2000;
const STALE_MS = 60000;

let snapshot = null; // { at, byPid: Map<pid, {pid, tty, startMs, comm, args}>, files: Map<path, pid>, filesByPid: Map<pid, string[]>, filesFor: Set<pid> }
let refreshing = null;
let agentFilter = () => false;

function run(file, args, timeout, maxBuffer = 16 * 1024 * 1024) {
  return new Promise(resolve => {
    execFile(file, args, { encoding:'utf8', timeout, maxBuffer }, (error, stdout) => resolve({
      ok: !error,
      killed: Boolean(error?.killed || error?.signal || error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'),
      stdout: String(stdout || ''),
    }));
  });
}

// `ps -o pid=,tty=,lstart=,comm=`: lstart is always five words ("Sat Dec 12 01:13:45 2026"); comm may contain spaces.
export function parsePsInfo(output) {
  const rows = new Map();
  for (const line of String(output || '').split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.+)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    rows.set(pid, { pid, tty:/^ttys\d+$/.test(m[2]) ? `/dev/${m[2]}` : '', startMs:Date.parse(m[3]) || 0, comm:m[4], args:'' });
  }
  return rows;
}

export function parsePsArgs(output, rows) {
  for (const line of String(output || '').split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(.+)$/);
    if (m && rows.has(Number(m[1]))) rows.get(Number(m[1])).args = m[2];
  }
  return rows;
}

export function parseOpenFiles(output) {
  const files = new Map();
  let pid = null;
  for (const line of String(output || '').split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    if (line.startsWith('n') && pid && path.isAbsolute(line.slice(1))) files.set(line.slice(1), pid);
  }
  return files;
}

export function parseOpenFilesByPid(output) {
  const byPid = new Map();
  let pid = null;
  for (const line of String(output || '').split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    if (line.startsWith('n') && pid && path.isAbsolute(line.slice(1))) {
      let list = byPid.get(pid);
      if (!list) { list = []; byPid.set(pid, list); }
      list.push(line.slice(1));
    }
  }
  return byPid;
}

// `isAgent(basename)` says which processes' open files are worth listing (lsof is the slow part).
export function watchAgents(isAgent) { agentFilter = isAgent; }

export function mergeOpenFilesSnapshot(prevSnapshot, agentPids, lsofResult) {
  if (!agentPids.length) return { files:new Map(), filesByPid:new Map(), filesFor:new Set() };
  const alive = new Set(agentPids);
  const filesByPid = new Map();
  // Seed from previous snapshot for still-alive PIDs whenever lsof was killed, errored, or partial.
  const keepPrev = !lsofResult?.ok || lsofResult?.killed || !lsofResult?.stdout;
  if (keepPrev && prevSnapshot?.filesByPid) {
    for (const [pid, paths] of prevSnapshot.filesByPid) {
      if (alive.has(pid)) filesByPid.set(pid, paths);
    }
  }
  if (lsofResult && !lsofResult.killed && lsofResult.stdout) {
    const parsedByPid = parseOpenFilesByPid(lsofResult.stdout);
    for (const [pid, paths] of parsedByPid) {
      if (alive.has(pid)) filesByPid.set(pid, paths);
    }
  }
  const files = new Map();
  for (const [pid, paths] of filesByPid) {
    for (const p of paths) files.set(p, pid);
  }
  const filesFor = lsofResult?.ok && !lsofResult.killed ? new Set(agentPids) : new Set(filesByPid.keys());
  return { files, filesByPid, filesFor };
}

export function refreshProcs() {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const [info, args] = await Promise.all([
      run('/bin/ps', ['-axww', '-o', 'pid=,tty=,lstart=,comm='], 10000),
      run('/bin/ps', ['-axww', '-o', 'pid=,args='], 10000),
    ]);
    // Never replace the process table with a timed-out or failed (truncated) ps output.
    if (!info.ok || info.killed || !info.stdout.trim()) return snapshot;
    const byPid = parsePsInfo(info.stdout);
    if (!byPid.size) return snapshot;
    if (args.ok && !args.killed && args.stdout) {
      parsePsArgs(args.stdout, byPid);
    } else if (snapshot?.byPid) {
      for (const [pid, row] of byPid) {
        const prev = snapshot.byPid.get(pid);
        if (prev?.args) row.args = prev.args;
      }
    }
    const agentPids = [...byPid.values()].filter(row => agentFilter(path.basename(row.comm).toLowerCase())).map(row => row.pid);
    const lsofResult = agentPids.length ? await run('/usr/sbin/lsof', ['-nP', '-F', 'pn', '-p', agentPids.join(',')], 12000) : { ok:true, killed:false, stdout:'' };
    const { files, filesByPid, filesFor } = mergeOpenFilesSnapshot(snapshot, agentPids, lsofResult);
    snapshot = { at:Date.now(), byPid, files, filesByPid, filesFor };
    return snapshot;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

// The current snapshot, or null when there is none yet or it is too old to trust (then callers ask `ps` directly).
export function procs() {
  return snapshot && Date.now() - snapshot.at < STALE_MS ? snapshot : null;
}

let timer = null;
export function startProcWatch() {
  if (timer) return;
  refreshProcs().catch(() => {});
  timer = setInterval(() => refreshProcs().catch(() => {}), REFRESH_MS);
  timer.unref();
}

// Synchronous fallbacks for when no snapshot is available (startup, or a refresh that keeps failing).
export function psSync(args, timeout = 2000) {
  return spawnSync('/bin/ps', args, { encoding:'utf8', timeout, maxBuffer:4 * 1024 * 1024 }).stdout || '';
}
