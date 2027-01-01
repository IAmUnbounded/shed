import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { terminalCall } from './terminal-worker.js';
import { procs } from './procs.js';

// Claude Code writes ~/.claude/sessions/<pid>.json for each running interactive session, with its session ID and busy/idle status.
export function claudeLiveSessions() {
  const dir = path.join(os.homedir(), '.claude', 'sessions');
  const live = new Map();
  let names = [];
  try { names = fs.readdirSync(dir).filter(name => /^\d+\.json$/.test(name)); } catch { return live; }
  for (const name of names) {
    try {
      const record = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      if (!record.sessionId || !Number.isInteger(record.pid) || !processAlive(record.pid)) continue;
      live.set(record.sessionId, { pid:record.pid, status:record.status || '', statusUpdatedAt:record.statusUpdatedAt || 0, tty:ttyOf(record.pid) });
    } catch { /* A session may be writing its record. */ }
  }
  return live;
}

function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// A process keeps its terminal for life, so the answer is cached (briefly, in case the PID is reused).
const ttyCache = new Map();
function pruneCache(map) {
  if (map.size <= 200) return;
  const cutoff = Date.now() - 60000;
  for (const [k, v] of map) if (v.at < cutoff) map.delete(k);
}
export function ttyOf(pid) {
  pruneCache(ttyCache);
  const hit = ttyCache.get(pid);
  if (hit && Date.now() - hit.at < 60000) return hit.tty;
  const cached = procs()?.byPid.get(pid);
  if (cached) { ttyCache.set(pid, { at:Date.now(), tty:cached.tty }); return cached.tty; }
  const result = spawnSync('/bin/ps', ['-o', 'tty=', '-p', String(pid)], { encoding:'utf8', timeout:2000 });
  const name = (result.stdout || '').trim();
  const tty = /^ttys\d+$/.test(name) ? `/dev/${name}` : '';
  ttyCache.set(pid, { at:Date.now(), tty });
  return tty;
}

// When a PID started (epoch ms), used to tell whether a recycled TTY now belongs to a newer process.
const startCache = new Map();
export function processStartMs(pid) {
  if (!pid) return 0;
  pruneCache(startCache);
  const hit = startCache.get(pid);
  if (hit && Date.now() - hit.at < 60000) return hit.ms;
  const cached = procs()?.byPid.get(pid);
  if (cached?.startMs) { startCache.set(pid, { at:Date.now(), ms:cached.startMs }); return cached.startMs; }
  const result = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding:'utf8', timeout:2000 });
  const ms = Date.parse((result.stdout || '').trim()) || 0;
  startCache.set(pid, { at:Date.now(), ms });
  return ms;
}

// True when `command` is the foreground program in that terminal, so typed text goes to it and not to the shell.
export function agentInForeground(tty, command) {
  if (!tty) return false;
  const names = Array.isArray(command) ? command : [command];
  const result = spawnSync('/bin/ps', ['-t', tty.replace('/dev/', ''), '-o', 'stat=,comm='], { encoding:'utf8', timeout:2000 });
  return (result.stdout || '').split('\n').some(line => {
    const match = line.trim().match(/^(\S+)\s+(.+)$/);
    return match && match[1].includes('+') && names.includes(path.basename(match[2]));
  });
}

export function pidOnTty(tty, command, { fresh = false } = {}) {
  if (!tty) return null;
  const names = Array.isArray(command) ? command : [command];
  const snap = fresh ? null : procs();
  if (snap) {
    for (const row of snap.byPid.values()) if (row.tty === tty && names.includes(path.basename(row.comm))) return row.pid;
    return null;
  }
  const result = spawnSync('/bin/ps', ['-t', tty.replace('/dev/', ''), '-o', 'pid=,comm='], { encoding:'utf8', timeout:2000 });
  for (const line of (result.stdout || '').split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(.+)$/);
    if (match && names.includes(path.basename(match[2]))) return Number(match[1]);
  }
  return null;
}

// Arguments go through argv so prompt text is never parsed as AppleScript.
function osascript(script, args) {
  const result = spawnSync('/usr/bin/osascript', ['-', ...args], { input:script, encoding:'utf8', timeout:15000, maxBuffer:8 * 1024 * 1024 });
  if (result.error) throw new Error(`Terminal could not be reached: ${result.error.message}`);
  if (result.status !== 0) {
    const detail = (result.stderr || '').trim();
    if (/-1743|not allowed|Not authorized/i.test(detail)) throw new Error('macOS has not allowed the task plane to control Terminal. Approve it on the Mac under System Settings → Privacy & Security → Automation.');
    throw new Error(detail || 'Terminal did not respond.');
  }
  return result.stdout.replace(/\n$/, '');
}

const findTab = `
on findTab(ttyName)
  tell application "Terminal"
    -- Some non-terminal windows have no id or tabs. Window positions also change as windows close.
    set windowIDs to id of every window
    repeat with wid in windowIDs
      if contents of wid is not missing value then
        try
          set w to window id (contents of wid)
          repeat with t in tabs of w
            try
              -- Finished tabs keep their old tty name, which macOS reuses for new windows.
              if tty of t is ttyName and (count of processes of t) > 0 then return contents of t
            on error msg number code
              if code is not -1728 then error msg number code
            end try
          end repeat
        on error msg number code
          if code is not -1728 then error msg number code
        end try
      end if
    end repeat
  end tell
  return missing value
end findTab
`;

// `do script ... in tab` types into whatever program holds the tab, then presses Return.
// Claude Code treats a fast burst of text as a paste, so that Return can land inside the input instead of submitting it.
// Prompts are therefore sent as one bracketed paste, followed by a separate Return a moment later.
// With `agent`, text is only typed while that agent is the terminal's foreground program, checked again before Return:
// if the agent has exited, Return would run the text as a shell command, so the line is wiped instead.
// Strips ANSI escape sequences (including bracketed-paste end markers) so untrusted prompt text cannot inject keystrokes.
const sanitizePromptForPaste = text => String(text || '')
  .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
  .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
  .replace(/\u001b/g, '');

export function typeIntoTerminal(tty, text, { prompt = false, agent = '' } = {}) {
  const agentName = Array.isArray(agent) ? agent[0] : agent;
  if (agent && !agentInForeground(tty, agent)) throw new Error(`${agentName} is no longer running in that Terminal tab.`);
  const send = value => {
    const result = osascript(`${findTab}
on run argv
  set t to findTab(item 1 of argv)
  if t is missing value then return "missing"
  tell application "Terminal" to do script (item 2 of argv) in t
  return "ok"
end run`, [tty, value]);
    if (result !== 'ok') throw new Error('That Terminal tab is no longer open.');
  };
  if (!prompt) return send(text);
  // do script always ends with Return; inside a bracketed paste that Return stays part of the text, and a separate Return submits it.
  if (agent && !agentInForeground(tty, agent)) throw new Error(`${agentName} is no longer running in that Terminal tab.`);
  send(`\u001b[200~${sanitizePromptForPaste(text)}\u001b[201~`);
  spawnSync('/bin/sleep', ['0.6']);
  if (agent && !agentInForeground(tty, agent)) { send('\u0003'); throw new Error(`${agentName} exited while the message was being typed.`); }
  send('');
}

export function readTerminal(tty, maxLines = 400) {
  const text = osascript(`${findTab}
on run argv
  set t to findTab(item 1 of argv)
  if t is missing value then return "__TAB_MISSING__"
  tell application "Terminal" to return history of t
end run`, [tty]);
  if (text === '__TAB_MISSING__') return null;
  return text.replace(/\s+$/, '').split('\n').slice(-maxLines).join('\n');
}

function shellQuote(value) { return `'${String(value).replace(/'/g, `'\\''`)}'`; }

// Opens a new Terminal window running the command in cwd. The prompt is read from a private file so it needs no shell quoting.
export function openTerminal(cwd, argv, promptFile) {
  const command = `cd ${shellQuote(cwd)} && ${argv.map(shellQuote).join(' ')}${promptFile ? ` "$(cat ${shellQuote(promptFile)}; rm -f ${shellQuote(promptFile)})"` : ''}`;
  const tty = osascript(`on run argv
  tell application "Terminal"
    set t to do script (item 1 of argv)
    return tty of t
  end tell
end run`, [command]);
  if (!/^\/dev\/ttys\d+$/.test(tty)) throw new Error('Terminal did not open a new window.');
  return tty;
}

// Non-blocking versions: AppleScript takes 0.1-0.3 seconds per call, and the synchronous calls above stop the whole
// server (and every phone request) while they run. Anything on a request path or a timer uses these instead.
function osascriptAsync(script, args, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/osascript', ['-', ...args], { stdio:['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', () => {});
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', error => { clearTimeout(timer); reject(new Error(`Terminal could not be reached: ${error.message}`)); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0) return resolve(out.replace(/\n$/, ''));
      if (/-1743|not allowed|Not authorized/i.test(err)) return reject(new Error('macOS has not allowed the task plane to control Terminal. Approve it on the Mac under System Settings → Privacy & Security → Automation.'));
      reject(new Error(err.trim() || 'Terminal did not respond.'));
    });
    child.stdin.end(script);
  });
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// Background terminal reads use the long-lived helper in terminal-worker.js (~20 ms a read instead of ~150 ms).
// Opening windows and typing messages always use isolated osascriptAsync calls so a timed-out background read
// poll can never kill an in-flight open/type with "The Terminal helper stopped.".
const useWorker = process.env.SHED_TERMINAL_WORKER !== '0';
export async function readTerminalAsync(tty, maxLines = 400) {
  if (useWorker) {
    try {
      const text = await terminalCall('read', { tty });
      return text === null ? null : String(text).replace(/\s+$/, '').split('\n').slice(-maxLines).join('\n');
    } catch { /* Fall back to osascript below. */ }
  }
  const text = await osascriptAsync(`${findTab}
on run argv
  set t to findTab(item 1 of argv)
  if t is missing value then return "__TAB_MISSING__"
  tell application "Terminal" to return history of t
end run`, [tty]);
  if (text === '__TAB_MISSING__') return null;
  return text.replace(/\s+$/, '').split('\n').slice(-maxLines).join('\n');
}

export async function typeIntoTerminalAsync(tty, text, { prompt = false, agent = '' } = {}) {
  const agentName = Array.isArray(agent) ? agent[0] : agent;
  if (agent && !agentInForeground(tty, agent)) throw new Error(`${agentName} is no longer running in that Terminal tab.`);
  const send = async value => {
    const result = await osascriptAsync(`${findTab}
on run argv
  set t to findTab(item 1 of argv)
  if t is missing value then return "missing"
  tell application "Terminal" to do script (item 2 of argv) in t
  return "ok"
end run`, [tty, value], 25000);
    if (result !== 'ok') throw new Error('That Terminal tab is no longer open.');
  };
  if (!prompt) return send(text);
  if (agent && !agentInForeground(tty, agent)) throw new Error(`${agentName} is no longer running in that Terminal tab.`);
  await send(`\u001b[200~${sanitizePromptForPaste(text)}\u001b[201~`);
  await pause(600);
  if (agent && !agentInForeground(tty, agent)) { await send('\u0003'); throw new Error(`${agentName} exited while the message was being typed.`); }
  await send('');
}

export async function openTerminalAsync(cwd, argv, promptFile) {
  const command = `cd ${shellQuote(cwd)} && ${argv.map(shellQuote).join(' ')}${promptFile ? ` "$(cat ${shellQuote(promptFile)}; rm -f ${shellQuote(promptFile)})"` : ''}`;
  const tty = await osascriptAsync(`on run argv
  tell application "Terminal"
    set t to do script (item 1 of argv)
    return tty of t
  end tell
end run`, [command], 25000);
  if (!/^\/dev\/ttys\d+$/.test(tty)) throw new Error('Terminal did not open a new window.');
  return tty;
}

// Ends an agent process (and the tool commands it is running) without touching the shell around it.
// The PID must still belong to `command` (PIDs get reused). In a Terminal tab the agent leads its own foreground
// process group, so the whole group is signalled; otherwise only the agent itself. SIGTERM first, SIGKILL after a grace period.
export function processInfo(pid) {
  const result = spawnSync('/bin/ps', ['-o', 'pgid=,tpgid=,comm=', '-p', String(pid)], { encoding:'utf8', timeout:2000 });
  const match = (result.stdout || '').trim().match(/^(\d+)\s+(-?\d+)\s+(.+)$/);
  return match ? { pgid:Number(match[1]), tpgid:Number(match[2]), command:path.basename(match[3]) } : null;
}
const SHELLS = new Set(['login', 'zsh', '-zsh', 'bash', '-bash', 'sh', '-sh', 'fish', '-fish', 'tmux', 'screen']);
// The process group to signal: the agent's own, or the foreground job it belongs to when a launcher started it
// (npm's `codex` is a node wrapper leading the group). Never a group led by a shell, which would close the tab.
function groupFor(pid, info) {
  if (info.pgid === pid) return -pid;
  if (info.pgid !== info.tpgid || info.pgid <= 1) return pid;
  const leader = processInfo(info.pgid);
  return leader && !SHELLS.has(leader.command) ? -info.pgid : pid;
}
// True when only shells are left in the tab (the agent has exited), so typing goes to the shell and closing loses nothing.
export function onlyShellsOnTty(tty) {
  if (!/^\/dev\/ttys\d+$/.test(tty)) return false;
  const result = spawnSync('/bin/ps', ['-t', tty.replace('/dev/', ''), '-o', 'comm='], { encoding:'utf8', timeout:2000 });
  const names = (result.stdout || '').split('\n').map(line => path.basename(line.trim())).filter(Boolean);
  return names.length > 0 && names.every(name => SHELLS.has(name));
}
// Closes a tab whose agent has ended: the shell is told to exit, then a window left holding only that finished tab is
// closed. A window with other tabs keeps them; the finished tab stays (or Terminal closes it, depending on the profile).
export async function closeTerminalTab(tty) {
  if (!onlyShellsOnTty(tty)) return { closed:false, reason:'busy' };
  await typeIntoTerminalAsync(tty, 'exit');
  await pause(1500);
  const result = await osascriptAsync(`on run argv
  set found to false
  tell application "Terminal"
    set windowIDs to id of every window
    repeat with wid in windowIDs
      if contents of wid is not missing value then
        try
          set w to window id (contents of wid)
          repeat with t in tabs of w
            try
              if tty of t is (item 1 of argv) then set found to true
            on error msg number code
              if code is not -1728 then error msg number code
            end try
          end repeat
          if (count of tabs of w) is 1 then
            set t to tab 1 of w
            if tty of t is (item 1 of argv) and (count of processes of t) is 0 then
              close w
              return "closed"
            end if
          end if
        on error msg number code
          if code is not -1728 then error msg number code
        end try
      end if
    end repeat
  end tell
  if found then return "left"
  return "closed"
end run`, [tty]);
  // "closed" also covers a profile that closes the tab by itself once its shell exits.
  return { closed:result === 'closed', reason:result === 'closed' ? '' : 'other-tabs' };
}
// Whether a running CLI was started with skipping permissions on, or offered in its Shift+Tab cycle.
export function canSkipPermissions(pid, { fresh = false } = {}) {
  if (!pid) return false;
  const cached = fresh ? null : procs()?.byPid.get(pid);
  const args = cached ? cached.args : spawnSync('/bin/ps', ['-o', 'args=', '-p', String(pid)], { encoding:'utf8', timeout:2000 }).stdout || '';
  return /(^|\s)--(allow-)?dangerously-skip-permissions(\s|$)/.test(args);
}
// Permission mode passed on the CLI command line (used for Antigravity, where --dangerously-skip-permissions and --mode are startup flags).
export function cliPermissionMode(pid, { fresh = false } = {}) {
  if (!pid) return '';
  const cached = fresh ? null : procs()?.byPid.get(pid);
  const args = cached ? cached.args : spawnSync('/bin/ps', ['-o', 'args=', '-p', String(pid)], { encoding:'utf8', timeout:2000 }).stdout || '';
  if (/(^|\s)--dangerously-skip-permissions(\s|$)/.test(args)) return 'skip';
  const mode = args.match(/(?:^|\s)--mode(?:=|\s+)(auto|accept-edits|plan)(?:\s|$)/i)?.[1]?.toLowerCase();
  if (mode === 'accept-edits') return 'edits';
  if (mode === 'auto' || mode === 'plan') return mode;
  return '';
}
// Starts a command in a tab whose agent has just ended (to restart it with other flags). Typed only while nothing but
// the shell is left on the tab, so it never lands in a running program.
export async function runInTab(tty, cwd, argv) {
  for (let waited = 0; !onlyShellsOnTty(tty); waited += 250) {
    if (waited >= 3000) throw new Error('Something is still running in that Terminal tab.');
    await pause(250);
  }
  await typeIntoTerminalAsync(tty, `cd ${shellQuote(cwd)} && ${argv.map(shellQuote).join(' ')}`);
}
export async function stopAgent(pid, command, { graceMs = 5000 } = {}) {
  const names = Array.isArray(command) ? command : [command];
  const owned = () => { const info = processInfo(pid); return info && names.includes(info.command) ? info : null; };
  const info = owned();
  if (!info) return { stopped:false, reason:'not-running' };
  const target = groupFor(pid, info);
  const signal = name => { try { process.kill(target, name); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
  signal('SIGTERM');
  for (let waited = 0; waited < graceMs; waited += 250) {
    await new Promise(resolve => setTimeout(resolve, 250));
    if (!owned()) return { stopped:true, forced:false };
  }
  if (owned()) signal('SIGKILL');
  await new Promise(resolve => setTimeout(resolve, 300));
  return { stopped:!owned(), forced:true };
}
