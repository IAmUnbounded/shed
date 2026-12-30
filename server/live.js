import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { claudeLiveSessions, ttyOf, readTerminalAsync, cliPermissionMode } from './terminal.js';
import { antigravityAsking, parseMenu, readQuestion } from './menu.js';
import { procs, parseOpenFiles, watchAgents, startProcWatch } from './procs.js';

export { parseOpenFiles };

// Approval prompts and menus end with these lines; a session showing one is waiting on the user. Antigravity's are read by
// their layout instead (see menu.js).
const askingPatterns = {
  claude:/Do you want to|Esc to cancel|Enter to confirm|❯\s*1\./,
  codex:/Would you like to|Allow .*\?|Press enter to confirm|esc to cancel|[›❯]\s*1\.\s/i,
};
// Mid-turn, CLIs show "esc to interrupt" / "Working (" (Claude/Codex) or "esc to cancel" / braille spinner (Antigravity).
const activePattern = /esc to interrupt|Working \(/i;
const agActivePattern = /(?:^|\s)esc to cancel(?:\s|$)|esc to interrupt|Working \(|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⡿⣟⣯⣷⣾⣽⣻⢿]\s+\S|○\s+(?:Running|Thinking)\b/im;
const agIdleFooterPattern = /\?\s*for shortcuts/i;
const agCancelFooterPattern = /(?:^|\s)esc to cancel(?:\s|$)/i;
export const activeOnScreen = screen => activePattern.test(screen || '');
// Claude's footer names its permission mode (Shift+Tab changes it mid-session); with no mode named it asks first.
// Only a screen showing the input box counts, since a question or menu hides the footer.
export function footerMode(screen) {
  const text = String(screen || '');
  if (/bypass permissions on/i.test(text)) return 'skip';
  if (/auto mode on/i.test(text)) return 'auto';
  if (/accept edits on/i.test(text)) return 'edits';
  if (/plan mode on/i.test(text)) return 'plan';
  return /[─━]{10,}\s*\n\s*❯/.test(text) && /\n\s*❯[^\n]*\n\s*[─━]{10,}/.test(text) ? 'ask' : '';
}
export function antigravityFooterMode(screen) {
  const tail = String(screen || '').split('\n').map(l => l.trim()).filter(Boolean).slice(-4).join('\n');
  if (/(?:^|\s)plan\s*·/i.test(tail)) return 'plan';
  if (/(?:^|\s)accept-edits\s*·/i.test(tail)) return 'edits';
  if (/(?:^|\s)auto\s*·/i.test(tail)) return 'auto';
  return '';
}
const READABLE = ['claude', 'codex', 'antigravity'];
export function parseTerminalScreen(screen, harness) {
  const text = String(screen || '');
  if (!READABLE.includes(harness)) return { asking:false, active:false, mode:'' };
  if (harness === 'antigravity') {
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    const footer = lines.slice(-3).join('\n');
    const tail = lines.slice(-14).join('\n');
    const asking = antigravityAsking(text);
    let active = false;
    if (!asking) {
      // Antigravity's bottom footer is authoritative: "esc to cancel" = actively running, "? for shortcuts" = idle/paused.
      if (agCancelFooterPattern.test(footer)) active = true;
      else if (agIdleFooterPattern.test(footer)) active = false;
      else active = agActivePattern.test(tail);
    }
    return { asking, active, mode:antigravityFooterMode(text) };
  }
  if (harness === 'claude') {
    const mode = footerMode(text);
    const hasMenu = Boolean(parseMenu(text));
    // When Claude's normal input box/footer is visible and no menu is drawn, quoted phrases in replies are not prompts.
    const asking = hasMenu || (!mode && askingPatterns.claude.test(text));
    return { asking, active: activePattern.test(text), mode };
  }
  // Codex: require a parsed menu or a bottom confirmation hint when idle (not conversational "Would you like to" in replies).
  const codexTail = text.split('\n').map(l => l.trim()).filter(Boolean).slice(-4).join('\n');
  const codexHint = /Press enter to confirm|esc to cancel/i.test(codexTail) && !activePattern.test(codexTail) && !/^[›❯]\s*$/m.test(codexTail);
  return {
    asking: Boolean(parseMenu(text)) || codexHint,
    active: activePattern.test(text),
    mode: '',
  };
}
// Reading a Terminal window takes about 0.3 seconds. Readings are refreshed in the background (at most every
// 1.8 seconds per window) and the last one is returned straight away, so session discovery never waits on Terminal.
const screenCache = new Map();
export function terminalState(tty, harness) {
  if (!tty || !READABLE.includes(harness)) return { asking:false, active:false };
  const key = `${tty}:${harness}`;
  let entry = screenCache.get(key);
  if (!entry) { entry = { at:0, state:{ asking:false, active:false }, pending:false }; screenCache.set(key, entry); }
  if (!entry.pending && Date.now() - entry.at > 1800) {
    entry.pending = true;
    // A long question can start well above the last lines, so it is looked for further up than the footer is.
    readTerminalAsync(tty, 120)
      .then(screen => {
        const state = parseTerminalScreen(String(screen || '').split('\n').slice(-18).join('\n'), harness);
        entry.state = !state.asking && readQuestion(screen) ? { ...state, asking:true, active:false } : state;
      })
      .catch(() => {})
      .finally(() => { entry.at = Date.now(); entry.pending = false; });
  }
  return entry.state;
}
export const terminalIsAsking = (tty, harness) => terminalState(tty, harness).asking;
// Claude's own status: busy (mid-turn), waiting (needs the person's input) or idle. Its footer covers the gaps,
// such as a turn that is waiting on its own background work.
export function claudeLiveState(info) {
  if (info.status === 'waiting') return 'asking';
  const screen = terminalState(info.tty, 'claude');
  if (screen.asking) return 'asking';
  return info.status === 'busy' || screen.active ? 'working' : 'open';
}

const processHarness = { codex:'codex', claude:'claude', gemini:'gemini', pi:'pi', opencode:'opencode', agy:'antigravity', antigravity:'antigravity' };
watchAgents(name => Boolean(processHarness[name]));
startProcWatch();

export function antigravityLiveState(session, running, now = Date.now()) {
  if (!running || !session?.agStatus) return '';
  if (now - Date.parse(session.updatedAt) > 30 * 60 * 1000) return '';
  if (/WAITING/i.test(session.agStatus)) return 'asking';
  if (session.agStatus === 'CASCADE_RUN_STATUS_RUNNING') return 'working';
  return '';
}

// Parses `ps -axo pid=,args=` for Antigravity processes launched with `--conversation <id>`.
export function parseAntigravityArgs(output) {
  const map = new Map();
  for (const line of String(output || '').split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!m) continue;
    const pid = Number(m[1]), args = m[2];
    if (!/(?:^|\/)(?:agy|antigravity)(?:\s|$)/i.test(args)) continue;
    const conv = args.match(/--conversation(?:=|\s+)([0-9a-f-]{8,64})/i)?.[1];
    if (conv) map.set(conv, pid);
  }
  return map;
}

function antigravityArgsPids() {
  const snap = procs();
  if (snap) return parseAntigravityArgs([...snap.byPid.values()].map(row => `${row.pid} ${row.args}`).join('\n'));
  const result = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,args='], { encoding:'utf8', timeout:5000, maxBuffer:16 * 1024 * 1024 });
  return result.status === 0 ? parseAntigravityArgs(result.stdout) : new Map();
}

// Antigravity CLI keeps open ~/.gemini/antigravity-cli/presence/<id>.lock and conversations/<id>.db (not transcript.jsonl),
// and also receives `--conversation <id>` on its command line when resumed.
export function antigravityLivePids(files, processes = null, argsPids = null) {
  const best = new Map();
  for (const [filePath, pid] of files) {
    if (processes && processes.get(pid) !== 'antigravity') continue;
    const match = filePath.match(/[/\\]antigravity-cli[/\\](presence|conversations|brain)[/\\]([^/\\]+)$/);
    if (!match) continue;
    let id = '', priority = 0;
    if (match[1] === 'presence' && match[2].endsWith('.lock')) { id = match[2].slice(0, -5); priority = 3; }
    else if (match[1] === 'conversations' && match[2].endsWith('.db')) { id = match[2].slice(0, -3); priority = 2; }
    else if (match[1] === 'brain') { id = match[2]; priority = 1; }
    if (!id) continue;
    const prev = best.get(id);
    if (!prev || priority > prev.priority) best.set(id, { pid, priority });
  }
  if (argsPids) {
    for (const [id, pid] of argsPids) {
      if (processes && processes.get(pid) !== 'antigravity') continue;
      if (!best.has(id)) best.set(id, { pid, priority: 2 });
    }
  }
  return new Map([...best].map(([id, info]) => [id, info.pid]));
}

export function antigravityConversationForPid(pid) {
  if (!pid) return '';
  const snap = procs();
  const pidPaths = snap?.filesByPid?.get(pid);
  const paths = pidPaths || [...openFiles([pid]).keys()];
  let chosen = '', bestPriority = 0;
  for (const filePath of paths) {
    const match = filePath.match(/[/\\]antigravity-cli[/\\](presence|conversations|brain)[/\\]([^/\\]+)$/);
    if (!match) continue;
    let id = '', priority = 0;
    if (match[1] === 'presence' && match[2].endsWith('.lock')) { id = match[2].slice(0, -5); priority = 3; }
    else if (match[1] === 'conversations' && match[2].endsWith('.db')) { id = match[2].slice(0, -3); priority = 2; }
    else if (match[1] === 'brain') { id = match[2]; priority = 1; }
    if (id && priority > bestPriority) { chosen = id; bestPriority = priority; }
  }
  if (chosen) return chosen;
  const cached = snap?.byPid.get(pid);
  if (cached) return cached.args.match(/--conversation(?:=|\s+)([0-9a-f-]{8,64})/i)?.[1] || '';
  const result = spawnSync('/bin/ps', ['-o', 'args=', '-p', String(pid)], { encoding:'utf8', timeout:2000 });
  return (result.stdout || '').match(/--conversation(?:=|\s+)([0-9a-f-]{8,64})/i)?.[1] || '';
}

function agentPids() {
  const snap = procs();
  if (snap) {
    const processes = new Map();
    for (const row of snap.byPid.values()) {
      const harness = processHarness[path.basename(row.comm).toLowerCase()];
      if (harness) processes.set(row.pid, harness);
    }
    return processes;
  }
  const result = spawnSync('/bin/ps', ['-axww', '-o', 'pid=,comm='], { encoding:'utf8', timeout:5000, maxBuffer:16 * 1024 * 1024 });
  if (result.status !== 0) return new Map();
  const processes = new Map();
  for (const line of result.stdout.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!match) continue;
    const harness = processHarness[path.basename(match[2]).toLowerCase()];
    if (harness) processes.set(Number(match[1]), harness);
  }
  return processes;
}

function openFiles(pids) {
  if (!pids.length) return new Map();
  const snap = procs();
  if (snap) {
    const wanted = new Set(pids);
    const out = new Map();
    if (snap.filesByPid) {
      for (const pid of pids) {
        for (const p of snap.filesByPid.get(pid) || []) out.set(p, pid);
      }
    } else {
      for (const [p, pid] of snap.files) if (wanted.has(pid)) out.set(p, pid);
    }
    if (pids.every(pid => snap.filesFor.has(pid)) || out.size > 0) return out;
  }
  const result = spawnSync('/usr/sbin/lsof', ['-nP', '-F', 'pn', '-p', pids.join(',')], { encoding:'utf8', timeout:5000, maxBuffer:8 * 1024 * 1024 });
  return parseOpenFiles(result.stdout || '');
}

export function codexWorkState(file) {
  try {
    const fd = fs.openSync(file, 'r');
    let text;
    try {
      const size = fs.fstatSync(fd).size;
      const length = Math.min(size, 128 * 1024);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      text = buffer.toString('utf8');
    } finally { fs.closeSync(fd); }
    let last = '';
    for (const line of text.split('\n')) {
      if (!line.includes('task_started') && !line.includes('task_complete') && !line.includes('turn_aborted')) continue;
      try {
        const row = JSON.parse(line);
        if (row.type === 'event_msg' && ['task_started', 'task_complete', 'turn_aborted'].includes(row.payload?.type)) last = row.payload.type;
      } catch { /* A live write may be incomplete. */ }
    }
    return last === 'task_started' ? 'working' : 'open';
  } catch { return 'open'; }
}

// Asked in the background (lsof, then OpenCode's local HTTP server) so a slow answer never holds up the server;
// callers get the last answer, at most a couple of refreshes old.
let opencodeState = { key:'', at:0, statuses:new Map(), busy:false };
async function fetchOpencodeStatuses(pids) {
  const listeners = await new Promise(resolve => execFile('/usr/sbin/lsof', ['-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-F', 'n', '-p', pids.join(',')], { encoding:'utf8', timeout:3000, maxBuffer:1024 * 1024 }, (error, stdout) => resolve(String(stdout || ''))));
  const ports = [...new Set(listeners.split('\n').flatMap(line => {
    const match = line.match(/^n(?:127\.0\.0\.1|\[::1\]):(\d+)$/);
    return match ? [Number(match[1])] : [];
  }))];
  const merged = new Map();
  for (const port of ports) for (const endpoint of ['/session/status', '/api/session/status']) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}${endpoint}`, { signal:AbortSignal.timeout(2000) });
      if (!response.ok) continue;
      const data = await response.json();
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        for (const [k, v] of Object.entries(data)) merged.set(k, v);
        break;
      }
    } catch { /* Try another local OpenCode endpoint. */ }
  }
  return merged;
}
function opencodeStatuses(processes) {
  const pids = [...processes].filter(([, name]) => name === 'opencode').map(([pid]) => pid);
  if (!pids.length) { opencodeState = { key:'', at:0, statuses:new Map(), busy:false }; return new Map(); }
  const key = pids.join(',');
  if (!opencodeState.busy && (opencodeState.key !== key || Date.now() - opencodeState.at > 2000)) {
    opencodeState.busy = true;
    fetchOpencodeStatuses(pids)
      .then(statuses => { opencodeState = { key, at:Date.now(), statuses, busy:false }; })
      .catch(() => { opencodeState.busy = false; });
  }
  return opencodeState.key === key ? opencodeState.statuses : new Map();
}

export function liveSessionStates(sessions) {
  const processes = agentPids();
  const files = openFiles([...processes.keys()]);
  const statuses = opencodeStatuses(processes);
  const claude = claudeLiveSessions();
  const hasAntigravity = [...processes.values()].includes('antigravity');
  const agPids = antigravityLivePids(files, processes, hasAntigravity ? antigravityArgsPids() : null);
  const states = new Map();
  for (const session of sessions) {
    const pid = session.file && files.get(session.file);
    const claudeLive = session.harness === 'claude' && claude.get(session.nativeId);
    const agPid = session.harness === 'antigravity' && !session.agAppOnly ? agPids.get(session.nativeId) : null;
    if (claudeLive) {
      const mode = terminalState(claudeLive.tty, 'claude').mode;
      states.set(session.id, { liveState:claudeLiveState(claudeLive), livePid:claudeLive.pid, tty:claudeLive.tty, ...(mode ? { permissions:mode } : {}) });
    } else if (agPid) {
      const tty = ttyOf(agPid);
      const dbState = antigravityLiveState(session, true);
      if (tty) {
        const screen = terminalState(tty, 'antigravity');
        const liveState = screen.asking ? 'asking' : dbState || (screen.active ? 'working' : 'open');
        const cliMode = cliPermissionMode(agPid);
        const permissions = cliMode === 'skip' ? 'skip' : screen.mode || cliMode || '';
        states.set(session.id, { liveState, livePid:agPid, tty, ...(permissions ? { permissions } : {}) });
      } else {
        states.set(session.id, { liveState:dbState || 'working', livePid:agPid, tty:'' });
      }
    } else if (pid && processes.get(pid) === session.harness) {
      const tty = ttyOf(pid);
      const screen = session.harness === 'codex' ? terminalState(tty, 'codex') : null;
      const liveState = session.harness === 'codex' ? (screen.asking ? 'asking' : screen.active ? 'working' : codexWorkState(session.file))
        : session.harness === 'antigravity' ? (antigravityLiveState(session, true) || (Date.now() - Date.parse(session.updatedAt) < 90000 ? 'working' : 'open'))
        : Date.now() - Date.parse(session.updatedAt) < 90000 ? 'working' : 'open';
      states.set(session.id, { liveState, livePid:pid, tty });
    } else if (session.harness === 'opencode' && statuses.has(session.nativeId)) {
      const status = statuses.get(session.nativeId);
      states.set(session.id, { liveState:status?.type === 'busy' ? 'working' : 'open' });
    } else if (session.harness === 'antigravity') {
      const liveState = antigravityLiveState(session, hasAntigravity);
      if (liveState) states.set(session.id, { liveState });
    }
  }
  return states;
}
