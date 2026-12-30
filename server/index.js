import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { discoverSessions, sessionSourcesVersion, publicSession, sessionMessages, codexQueuedProgress, claudeTerminalProgress, findCodexTranscript, antigravityCliTranscriptPath, antigravityRunStatus, antigravityTerminalProgress, findAntigravityTranscript } from './sessions.js';
import { codexWorkState, terminalIsAsking, terminalState, parseTerminalScreen, claudeLiveState, footerMode, activeOnScreen, antigravityLiveState, antigravityConversationForPid } from './live.js';
import { claudeLiveSessions, typeIntoTerminal, readTerminal, openTerminal, pidOnTty, agentInForeground, typeIntoTerminalAsync, readTerminalAsync, openTerminalAsync, stopAgent, closeTerminalTab, ttyOf, processStartMs, runInTab, canSkipPermissions, cliPermissionMode } from './terminal.js';
import { autoClosePrefs, idleSessions } from './idle.js';
import { exchangeStore, exchangeSummary, refusal, depthFor, messagePrompt, introductionPrompt, describe } from './exchanges.js';
import { rankSessions, autoRoutePrefs, routableHarnesses, decideRoute, decideFollowup, decideModel } from './router.js';
import { harnesses, cliCommand, cliProcessNames, modelConfig, validateModelConfig, offeredModels } from './models.js';
import { harnessHealth, refreshHarnessHealth } from './health.js';
import { initPush, pushPublicKey, subscribe, unsubscribe, notify, isSubscribed, pushCount } from './notify.js';
import { contentDisposition, listArtifacts, mimeFor, resolveInside, sendFile } from './files.js';
import { repoRoot, changes as gitChanges, fileDiff, branchChanges, branchFileDiff, commitAll, discardFile, push as gitPush, pullRequest, createPullRequest, failedCheckLogs, sessionWorktree, worktreeProject, listWorktrees, removeWorktree, mergeWorktree, listIssues } from './git.js';
import { compareStore, compareSummary, buildReviewPrompt } from './compare.js';
import { checkpointStore, captureCheckpoint, revertToCheckpoint, checkpointChanges, checkpointFileDiff, pruneWorktreeCheckpointRefs } from './checkpoints.js';
import { queueStore, queueSummary, planModePrompt, steerPrompt } from './queue.js';
import { discoverScripts, scriptResultsFor, runProjectScript } from './scripts.js';
import { remoteStore, probeTailscale } from './remote.js';
import { interruptCodexThread } from './codex-app.js';
import { inlinePrompt, MAX_INLINE_PROMPT } from './long-prompt.js';
import { uploadStore, attachmentNote, UPLOAD_ID, MAX_UPLOAD_BYTES } from './uploads.js';
import { parseMenu, keysToChoose, antigravityAsking, readQuestion } from './menu.js';
import { answerQuestion, QUESTION_LINES } from './answer.js';
import { extractUrl, fetchShared, sharePrompt, signedShortcut } from './share.js';
import { cleanupSuggestions } from './cleanup.js';
import { trustShedWorkspace } from './trust.js';
import { meshStore, tailnet, whois, isTailnetIp, deviceName as tailnetName } from './mesh.js';
import { createMesh } from './mesh-api.js';
import { deviceSwitch } from './device-switch.js';
import { factoryRemote } from './factory-remote.js';
import { factoryStore, factorySummary, runSummary, findFactoryAgent, applyAgentSetup, buildOrchestratorPrompt, buildWorkerPrompt, ROLE_PRESETS, STARTER_TEMPLATES } from './factories.js';

process.on('unhandledRejection', err => console.error('Unhandled rejection:', err));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(root, 'public');
const dataDir = process.env.SHED_DATA_DIR || process.env.JEV_DATA_DIR || path.join(root, '.jev-data');
const taskFile = path.join(dataDir, 'tasks.json');
const settingsFile = path.join(dataDir, 'settings.json');
const tokenFile = path.join(root, '.shed-token');
const legacyTokenFile = path.join(root, '.jev-token');
const port = Number(process.env.PORT || 4378);
// Only the Mac itself (and the https tunnel, which connects locally) can reach Shed unless Wi-Fi access is turned on.
// Wi-Fi access is plain http, so passwords and cookies would cross the network unencrypted.
const lanEnabled = process.env.SHED_LAN === '1';
const host = process.env.HOST || (lanEnabled ? '0.0.0.0' : '127.0.0.1');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
fs.chmodSync(dataDir, 0o700);
const token = process.env.SHED_TOKEN || process.env.JEV_TOKEN || getToken();
const available = Object.fromEntries(harnesses.map(name => [name, commandExists(cliCommand(name))]));
const active = new Map();
let cached = { at: 0, sessions: [] };
let tasks = loadTasks();
let settings = loadSettings();
initPush(dataDir);
const remote = remoteStore(dataDir);
const uploads = uploadStore(dataDir);
const attempts = new Map();
const exchanges = exchangeStore(dataDir);
const comparisons = compareStore(dataDir);
const checkpoints = checkpointStore(dataDir);
const queue = queueStore(dataDir);
const factoriesDir = process.env.SHED_FACTORIES_DIR || path.join(os.homedir(), 'Shed Workspaces', 'Factories');
const factories = factoryStore(dataDir, factoriesDir);
// The `shed` command agents run (bin/shed) finds Shed through agent.json: this port and a key that only works from this Mac.
const agentKey = crypto.randomBytes(24).toString('base64url');
fs.writeFileSync(path.join(dataDir, 'agent.json'), JSON.stringify({ port, key:agentKey }), { mode:0o600 });
const shedCli = (cli => /^[\w./-]+$/.test(cli) ? cli : `'${cli.replace(/'/g, `'\\''`)}'`)(path.join(root, 'bin', 'shed'));

// Reflect CLIs installed or removed after Shed started as soon as the next health check runs.
function syncAvailable(health = harnessHealth()) {
  for (const name of harnesses) {
    if (health?.[name]?.checkedAt) available[name] = Boolean(health[name].installed);
  }
  return available;
}
function checkHealth(force = false) {
  return refreshHarnessHealth(force).then(health => { syncAvailable(health); return health; });
}
function getToken() {
  if (fs.existsSync(tokenFile)) return fs.readFileSync(tokenFile, 'utf8').trim();
  if (fs.existsSync(legacyTokenFile)) {
    fs.renameSync(legacyTokenFile, tokenFile);
    fs.chmodSync(tokenFile, 0o600);
    return fs.readFileSync(tokenFile, 'utf8').trim();
  }
  const value = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(tokenFile, value + '\n', { mode: 0o600, flag: 'wx' });
  return value;
}
function remoteStatus() {
  return remote.readStatus();
}
function remoteUrl() {
  return remote.url();
}
function commandExists(command) {
  return spawnSync('which', [command], { encoding: 'utf8' }).status === 0;
}
function loadTasks() {
  try {
    return JSON.parse(fs.readFileSync(taskFile, 'utf8')).map(t => {
      if (!t.delivery && ['running', 'queued', 'cancelling'].includes(t.status)) return { ...t, status: 'interrupted' };
      if (t.delivery === 'terminal' && t.starting) {
        if (!t.tty) return { ...t, starting: false, status: 'interrupted', error: 'Shed restarted before opening the terminal.' };
        const { starting, ...rest } = t;
        return rest;
      }
      return t;
    });
  } catch { return []; }
}
function loadSettings() {
  try {
    const loaded = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    if (Object.hasOwn(loaded, 'typesafeApiKey')) {
      delete loaded.typesafeApiKey;
      fs.writeFileSync(settingsFile, JSON.stringify(loaded), { mode:0o600 });
    }
    return loaded;
  } catch { return {}; }
}
function lanAddress() { return Object.values(os.networkInterfaces()).flat().find(address => address?.family === 'IPv4' && !address.internal)?.address || 'localhost'; }
function saveTasks() {
  fs.writeFileSync(taskFile, JSON.stringify(tasks.slice(0, 200), null, 2), { mode: 0o600 });
  fs.chmodSync(taskFile, 0o600);
}
function passwordConfigured() { return typeof settings.passwordHash === 'string' && settings.passwordHash.startsWith('scrypt$'); }
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('base64url');
  const derived = crypto.scryptSync(password, salt, 32).toString('base64url');
  return `scrypt$${salt}$${derived}`;
}
function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const [, salt, encoded] = stored.split('$');
  if (!salt || !encoded) return false;
  try {
    const expected = Buffer.from(encoded, 'base64url');
    const actual = crypto.scryptSync(password, salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}
const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const PROXY_HEADERS = ['cf-connecting-ip', 'cf-ray', 'tailscale-user-login', 'x-forwarded-for', 'x-forwarded-proto', 'x-forwarded-host', 'forwarded'];
// A request typed on this Mac: loopback, and not relayed by a tunnel or reverse proxy (which also connect over loopback).
function isDirectLocal(req) {
  return LOOPBACK.includes(req.socket.remoteAddress) && !PROXY_HEADERS.some(h => req.headers[h] !== undefined);
}
// The visitor's real address: Tailscale and reverse proxies append X-Forwarded-For on the right.
function clientIp(req) {
  if (LOOPBACK.includes(req.socket.remoteAddress)) {
    if (typeof req.headers['cf-connecting-ip'] === 'string') return req.headers['cf-connecting-ip'].slice(0, 64);
    if (typeof req.headers['x-forwarded-for'] === 'string') {
      const last = req.headers['x-forwarded-for'].split(',').at(-1)?.trim();
      if (last) return last.slice(0, 64);
    }
    if (typeof req.headers['tailscale-user-login'] === 'string') return req.headers['tailscale-user-login'].slice(0, 64);
  }
  return req.socket.remoteAddress || 'unknown';
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a || '')), bb = Buffer.from(String(b || ''));
  return ba.length > 0 && ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function isLocalRequest(req) {
  if (!isDirectLocal(req)) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
  } catch { return false; }
}
function saveSettings() {
  fs.writeFileSync(settingsFile, JSON.stringify(settings), { mode:0o600 });
  fs.chmodSync(settingsFile, 0o600);
}
// Every session, with whether it was cleared from the list and, if not, why it looks like clutter. Clearing only hides a
// session in Shed; one that comes back to life (resumed on the Mac or from Shed) is back in the list.
function sessions(force = false) {
  if (force || Date.now() - cached.at > 10000 || cached.sources !== sessionSourcesVersion()) {
    const list = withTrackedTerminals(discoverSessions());
    const hidden = new Set(settings.hiddenSessions || []);
    const revived = list.filter(s => s.liveState !== 'history' && hidden.has(s.id));
    if (revived.length) { for (const s of revived) hidden.delete(s.id); settings = { ...settings, hiddenSessions:[...hidden] }; saveSettings(); }
    const clutter = cleanupSuggestions(list.filter(s => !hidden.has(s.id)));
    const prevAgLive = cached.sessions.filter(s => s.harness === 'antigravity' && s.liveState !== 'history').length;
    const nextAgLive = list.filter(s => s.harness === 'antigravity' && s.liveState !== 'history').length;
    if (prevAgLive >= 3 && prevAgLive - nextAgLive >= 3) {
      console.log(`Live Antigravity drop: ${prevAgLive} -> ${nextAgLive} (total agy=${list.filter(s => s.harness === 'antigravity').length}, force=${force})`);
    }
    cached = { at: Date.now(), sources:sessionSourcesVersion(), sessions: list.map(s => { const project = worktreeProject(s.cwd); return { ...s, ...(project ? { project, worktree:true } : {}), hidden:hidden.has(s.id), cleanup:clutter.get(s.id) || '' }; }) };
  }
  return cached.sessions;
}
function hideSessions(ids, hide) {
  const known = new Set(sessions().map(s => s.id));
  const hidden = new Set(settings.hiddenSessions || []);
  for (const id of ids) { if (!hide) hidden.delete(id); else if (known.has(id)) hidden.add(id); }
  settings = { ...settings, hiddenSessions:[...hidden].slice(-5000) }; saveSettings();
  return sessions(true);
}
// Codex runs through a background service and Antigravity can switch or reopen files in its Terminal tab.
// Shed remembers the Terminal windows it opened (on the task) and treats a session as live while its agent still runs there.
// macOS reuses TTY names once a tab closes, so we never hijack a TTY already owned by another live session, never let
// two tasks claim the same TTY, and verify both conversation identity (for Antigravity) and process start time.
function trackedTerminals(claimedTtys = new Set()) {
  const found = new Map();
  const seenTty = new Set(claimedTtys);
  for (const task of tasks) {
    if (!['codex', 'antigravity'].includes(task.harness) || task.delivery !== 'terminal' || !task.nativeSessionId || !task.tty) continue;
    const key = `${task.harness}:${task.nativeSessionId}`;
    // Tasks are newest-first: the newest task that used a TTY owns it; an older task on a recycled TTY is ignored.
    if (seenTty.has(task.tty) || found.has(key)) continue;
    seenTty.add(task.tty);
    found.set(key, { harness:task.harness, nativeId:task.nativeSessionId, tty:task.tty, taskAt:Math.max(Date.parse(task.updatedAt) || 0, Date.parse(task.createdAt) || 0) });
  }
  for (const [key, info] of found) {
    const pid = pidOnTty(info.tty, cliProcessNames(info.harness));
    if (!pid) { found.delete(key); continue; }
    // If the process currently on that TTY belongs to a different Antigravity conversation, this TTY was recycled.
    if (info.harness === 'antigravity') {
      const liveConv = antigravityConversationForPid(pid);
      if (liveConv && liveConv !== info.nativeId) { found.delete(key); continue; }
    }
    // If the process on this TTY started well after the task ended, macOS recycled the TTY for a newer tab.
    const started = processStartMs(pid);
    if (started && info.taskAt && started > info.taskAt + 2 * 60 * 1000) { found.delete(key); continue; }
    info.pid = pid;
  }
  return found;
}
function withTrackedTerminals(list) {
  const claimedTtys = new Set(list.filter(s => s.tty && s.liveState !== 'history').map(s => s.tty));
  const terminals = trackedTerminals(claimedTtys);
  if (!terminals.size) return list;
  return list.map(session => {
    const info = ['codex', 'antigravity'].includes(session.harness) && !session.tty && !session.agAppOnly && terminals.get(session.id);
    if (!info) return session;
    const { tty, pid } = info;
    if (session.harness === 'codex') {
      const screen = terminalState(tty, 'codex');
      return { ...session, tty, liveState:screen.asking ? 'asking' : screen.active ? 'working' : codexWorkState(session.file) };
    }
    const screen = terminalState(tty, 'antigravity');
    const run = antigravityRunStatus(session.nativeId);
    const dbState = antigravityLiveState({ agStatus:run.status || session.agStatus, updatedAt:run.updatedAt || session.updatedAt }, true);
    const cliMode = cliPermissionMode(pid);
    const permissions = cliMode === 'skip' ? 'skip' : screen.mode || cliMode || session.permissions || '';
    return { ...session, tty, livePid:pid, liveState:screen.asking ? 'asking' : dbState || (screen.active ? 'working' : 'open'), ...(permissions ? { permissions } : {}) };
  });
}
// A new Claude, Codex or Antigravity window can stop at a startup question (trust this folder, onboarding, update, pick an option)
// before it takes the message. Shed reads the window, keeps the task open while it waits, and tells the person once.
const STARTUP_PROMPT = /trust|Update available|update now|Press enter|Enter to confirm|Esc to cancel|enter Confirm|enter Toggle|Terms of Service|Choose your color scheme|Allow .*\?|\(y\/n\)|\[y\/n\]|❯\s*1\.|›\s*1\.\s|Would you like|Do you want/i;
// A new window takes a few seconds to start its agent, so no agent there only means "closed" after this long.
const WINDOW_START_MS = 30000;
const startupScreens = new Map(); // task id -> last background reading of its window
function startupPrompt(task) {
  if (!task.tty || Date.now() - Date.parse(task.createdAt) < 12000) return '';
  const reading = startupScreens.get(task.id) || { at:0, text:'', pending:false };
  startupScreens.set(task.id, reading);
  if (!reading.pending && Date.now() - reading.at > 8000) {
    reading.pending = true;
    readTerminalAsync(task.tty, 16).then(text => { reading.text = text || ''; }).catch(() => {}).finally(() => { reading.at = Date.now(); reading.pending = false; });
  }
  if (!reading.at) return 'Reading its window'; // not read yet (Shed just restarted): too early to give up on it
  const screen = reading.text;
  if (!(task.harness === 'antigravity' ? antigravityAsking(screen) : STARTUP_PROMPT.test(screen))) return '';
  const waiting = screen.split('\n').map(l => l.trim()).filter(Boolean).slice(-4).join(' · ').slice(0, 220);
  if (!task.waitNotified) {
    task.waitNotified = true;
    notify({ title:`${label[task.harness] || task.harness} is waiting for an answer`, body:waiting, url:`/?task=${encodeURIComponent(task.id)}`, tag:`task-${task.id}` }).catch(() => {});
  }
  task.waitingOn = waiting;
  return waiting;
}
function refreshCodexTerminalTask(task) {
  const age = Date.now() - Date.parse(task.createdAt);
  if (!task.transcriptFile) {
    const found = findCodexTranscript(task);
    if (!found) {
      if (startupPrompt(task)) return null;
      if (age > 120000) return { status:'failed', undelivered:true, error:pidOnTty(task.tty, 'codex') ? 'Codex has not recorded this message after two minutes. Check the Terminal window on the Mac.' : 'Codex did not start in the new Terminal window. Check that window on the Mac.' };
      return null;
    }
    task.waitingOn = '';
    Object.assign(task, { transcriptFile:found.file, nativeSessionId:found.id, sessionId:`codex:${found.id}` });
  }
  const progress = codexQueuedProgress(task);
  if (progress) return { status:progress.status, output:progress.output || task.output, error:progress.error || '' };
  // Typed but not in the transcript yet: if Codex is idle, the message is probably sitting unsent in its input box.
  const alive = pidOnTty(task.tty, 'codex');
  if (!alive && age < WINDOW_START_MS) return null;
  if (!alive) return { status:'failed', undelivered:true, error:'The Codex window closed before it received this message.' };
  if (age > 8000 && codexWorkState(task.transcriptFile) !== 'working' && (task.submitRetries || 0) < 3 && Date.now() - (task.lastSubmitRetry || 0) > 6000) {
    typeIntoTerminalAsync(task.tty, '', { agent:'codex' }).catch(() => {});
    task.submitRetries = (task.submitRetries || 0) + 1; task.lastSubmitRetry = Date.now();
  }
  if (age > 300000 && !startupPrompt(task)) return { status:'failed', undelivered:true, error:'Codex has not recorded this message after five minutes. Check the Terminal window on the Mac.' };
  return null;
}
function refreshAntigravityTerminalTask(task) {
  const age = Date.now() - Date.parse(task.createdAt);
  const procNames = cliProcessNames('antigravity');
  const pid = pidOnTty(task.tty, procNames);
  if (!task.nativeSessionId) {
    const liveId = pid ? antigravityConversationForPid(pid) : '';
    const found = liveId ? { id:liveId, file:antigravityCliTranscriptPath(liveId) } : findAntigravityTranscript(task);
    if (!found) {
      if (startupPrompt(task)) return null;
      if (age > 120000) return { status:'failed', undelivered:true, error:pid ? 'Antigravity has not started this conversation after two minutes. Check the Terminal window on the Mac.' : 'Antigravity did not start in the new Terminal window. Check that window on the Mac.' };
      return null;
    }
    task.waitingOn = '';
    Object.assign(task, { nativeSessionId:found.id, sessionId:`antigravity:${found.id}`, transcriptFile:found.file || antigravityCliTranscriptPath(found.id) });
  }
  if (!task.transcriptFile && task.nativeSessionId) task.transcriptFile = antigravityCliTranscriptPath(task.nativeSessionId);
  const progress = antigravityTerminalProgress(task);
  const run = antigravityRunStatus(task.nativeSessionId);
  const dbRunning = run.status === 'CASCADE_RUN_STATUS_RUNNING';
  const dbWaiting = /WAITING/i.test(run.status || '');
  const dbIdle = run.status === 'CASCADE_RUN_STATUS_IDLE' && (!run.updatedAt || !progress.foundAt || Date.parse(run.updatedAt) >= progress.foundAt - 2000);
  if (progress.found) {
    task.waitingOn = '';
    const done = (progress.finalReply && !dbRunning && !dbWaiting) || (Boolean(progress.output) && dbIdle) || !pid;
    return { status:done ? 'completed' : 'running', output:progress.output || task.output, error:'' };
  }
  if (!pid && age < WINDOW_START_MS) return null;
  if (!pid) return { status:'failed', undelivered:true, error:'The Antigravity window closed before it received this message.' };
  if (startupPrompt(task)) return null;
  if (task.permissions === 'terminal' && age > 8000 && !dbRunning && !dbWaiting && (task.submitRetries || 0) < 3 && Date.now() - (task.lastSubmitRetry || 0) > 6000) {
    typeIntoTerminalAsync(task.tty, '', { agent:procNames }).catch(() => {});
    task.submitRetries = (task.submitRetries || 0) + 1; task.lastSubmitRetry = Date.now();
  }
  if (age > 300000 && !startupPrompt(task)) return { status:'failed', undelivered:true, error:'Antigravity has not recorded this message after five minutes. Check the Terminal window on the Mac.' };
  return null;
}
function refreshTerminalTasks() {
  const running = tasks.filter(task => task.delivery === 'terminal' && task.status === 'running' && !task.starting);
  if (!running.length) return;
  const live = claudeLiveSessions();
  let changed = false;
  let sessionsChanged = false;
  for (const task of running) {
    if (task.harness === 'codex') {
      const before = JSON.stringify([task.transcriptFile, task.submitRetries]);
      const result = refreshCodexTerminalTask(task);
      if (before !== JSON.stringify([task.transcriptFile, task.submitRetries])) changed = true;
      if (result && (result.status !== task.status || (result.output ?? task.output) !== task.output || (result.error || '') !== task.error)) {
        Object.assign(task, { status:result.status, output:result.output ?? task.output, error:result.error || '', undelivered:Boolean(result.undelivered), updatedAt:new Date().toISOString() });
        changed = true;
        if (result.status === 'completed') recordPostTurnCheckpoint(task);
        if (result.status !== 'running') startupScreens.delete(task.id);
      }
      continue;
    }
    if (task.harness === 'antigravity') {
      const before = JSON.stringify([task.nativeSessionId, task.transcriptFile, task.submitRetries, task.waitingOn]);
      const result = refreshAntigravityTerminalTask(task);
      if (before !== JSON.stringify([task.nativeSessionId, task.transcriptFile, task.submitRetries, task.waitingOn])) { changed = true; sessionsChanged = true; }
      if (result && (result.status !== task.status || (result.output ?? task.output) !== task.output || (result.error || '') !== task.error)) {
        Object.assign(task, { status:result.status, output:result.output ?? task.output, error:result.error || '', undelivered:Boolean(result.undelivered), updatedAt:new Date().toISOString() });
        changed = true;
        if (result.status === 'completed') recordPostTurnCheckpoint(task);
        if (result.status !== 'running') { sessionsChanged = true; startupScreens.delete(task.id); }
      }
      continue;
    }
    // A new window's session ID is only known once Claude starts and records its PID.
    if (!task.claudeSessionId) {
      const pid = pidOnTty(task.tty, 'claude');
      const record = pid && [...live].find(([, info]) => info.pid === pid);
      if (!record) {
        if (startupPrompt(task)) { changed = true; continue; }
        if (Date.now() - Date.parse(task.createdAt) > 120000) { Object.assign(task, { status:'failed', undelivered:true, error:'Claude did not start in the new Terminal window. Check that window on the Mac.', updatedAt:new Date().toISOString() }); startupScreens.delete(task.id); changed = true; }
        continue;
      }
      task.claudeSessionId = record[0];
      task.sessionId = `claude:${record[0]}`;
      changed = true;
    }
    if (!task.transcriptFile) {
      task.transcriptFile = sessions(true).find(session => session.harness === 'claude' && session.nativeId === task.claudeSessionId)?.file || '';
      if (!task.transcriptFile) {
        const info = live.get(task.claudeSessionId);
        if (!info) {
          Object.assign(task, { status:'failed', undelivered:true, error:'The Claude session closed before creating its transcript.', updatedAt:new Date().toISOString() });
          startupScreens.delete(task.id);
          changed = true;
        } else if (startupPrompt(task)) {
          changed = true;
        } else if (Date.now() - Date.parse(task.createdAt) > 300000) {
          Object.assign(task, { status:'failed', undelivered:true, error:'Claude has not recorded this message after five minutes. Check the terminal on the Mac.', updatedAt:new Date().toISOString() });
          startupScreens.delete(task.id);
          changed = true;
        }
        continue;
      }
      changed = true;
    }
    const progress = claudeTerminalProgress(task);
    const info = live.get(task.claudeSessionId);
    let status = 'running', error = '';
    if (progress.found && (!info || (info.status === 'idle' && info.statusUpdatedAt > progress.foundAt))) status = 'completed';
    else if (!progress.found && !info) { status = 'failed'; error = 'The Claude session closed before it received this message.'; task.undelivered = true; }
    else if (!progress.found && Date.now() - Date.parse(task.createdAt) > 300000 && !startupPrompt(task)) { status = 'failed'; error = 'Claude has not recorded this message after five minutes. Check the terminal on the Mac.'; task.undelivered = true; }
    // An idle session that still has not recorded the message is most likely holding it unsent in its input box.
    else if (!progress.found && info?.status === 'idle' && task.tty && Date.now() - Date.parse(task.createdAt) > 8000 && (task.submitRetries || 0) < 3 && Date.now() - (task.lastSubmitRetry || 0) > 6000) {
      typeIntoTerminalAsync(task.tty, '', { agent:'claude' }).catch(() => {});
      task.submitRetries = (task.submitRetries || 0) + 1; task.lastSubmitRetry = Date.now(); changed = true;
    }
    const output = progress.output || task.output;
    if (status !== task.status || output !== task.output || error !== task.error) {
      Object.assign(task, { status, output, error, updatedAt:new Date().toISOString() });
      changed = true;
      if (status === 'completed') recordPostTurnCheckpoint(task);
      if (status !== 'running') startupScreens.delete(task.id);
    }
  }
  if (changed) saveTasks();
  if (sessionsChanged) { sessions(true); broadcast('sessions', {}); }
  for (const task of running) if (task.status === 'failed' && task.undelivered && task.handoffFrom) returnToOrigin(task);
}
// Live status: every 2 seconds Shed re-reads each live agent's state (Claude's status files, Codex's transcript,
// Antigravity's DB status, and a background reading of each Terminal footer, none of which blocks) and pushes changes.
const eventClients = new Set();
function broadcast(event, data) {
  const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of eventClients) {
    try { res.write(message); } catch { eventClients.delete(res); }
  }
}
setInterval(() => broadcast('ping', {}), 15000).unref();
const announcedLive = new Set();
let lastListedLive = new Set();
function refreshLiveStatus() {
  const list = sessions();
  const byId = new Map(list.map(session => [session.id, session]));
  const now = new Map();
  for (const [id, info] of claudeLiveSessions()) now.set(`claude:${id}`, claudeLiveState(info));
  for (const session of list) {
    if (session.liveState === 'history' || !session.tty) continue;
    if (session.harness === 'codex') {
      if (!pidOnTty(session.tty, 'codex')) continue;
      const screen = terminalState(session.tty, 'codex');
      now.set(session.id, screen.asking ? 'asking' : screen.active ? 'working' : codexWorkState(session.file));
    } else if (session.harness === 'antigravity') {
      const pid = pidOnTty(session.tty, cliProcessNames('antigravity'));
      if (!pid) continue;
      const liveConv = antigravityConversationForPid(pid);
      if (liveConv && liveConv !== session.nativeId) continue;
      const screen = terminalState(session.tty, 'antigravity');
      const run = antigravityRunStatus(session.nativeId);
      const dbState = antigravityLiveState({ agStatus:run.status || session.agStatus, updatedAt:run.updatedAt || session.updatedAt }, true);
      const hasRunningTask = tasks.some(t => t.sessionId === session.id && t.status === 'running');
      now.set(session.id, screen.asking ? 'asking' : dbState || (screen.active || hasRunningTask ? 'working' : 'open'));
    }
  }
  // A live session that started or closed changes the list itself, so pages fetch it again.
  // Each new one is announced once (its transcript may not exist yet, so it can stay missing from the list for a while).
  const appeared = [...now.keys()].filter(id => !byId.has(id) && !announcedLive.has(id));
  appeared.forEach(id => announcedLive.add(id));
  for (const id of announcedLive) if (!now.has(id)) announcedLive.delete(id);
  const closed = list.some(s => (s.harness === 'claude' || (['codex', 'antigravity'].includes(s.harness) && s.tty)) && s.liveState !== 'history' && !now.has(s.id));
  // A live session whose transcript has just appeared in the list is news for open pages too.
  const listedLive = new Set(list.filter(s => now.has(s.id)).map(s => s.id));
  const newlyListed = [...listedLive].some(id => !lastListedLive.has(id));
  lastListedLive = listedLive;
  if (appeared.length || closed || newlyListed) { sessions(true); return broadcast('sessions', {}); }
  const changes = [];
  for (const [id, liveState] of now) {
    const session = byId.get(id);
    if (session && session.liveState !== liveState) { session.liveState = liveState; changes.push({ id, liveState }); }
  }
  if (changes.length) broadcast('status', changes);
}
setInterval(() => { try { refreshLiveStatus(); } catch (error) { console.error(`Live status failed: ${error.message}`); } }, 2000).unref();
// Runs whether or not anyone has Shed open: keeps task progress current and sends push notifications for
// finished tasks and for agents that start waiting on a permission prompt.
const seen = { tasks:null, asking:null, at:0 };
const label = { claude:'Claude', codex:'Codex', gemini:'Gemini', pi:'Pi', opencode:'OpenCode', antigravity:'Antigravity' };
const notifyPrefs = () => ({ finished:true, asking:true, ...(settings.notify || {}) });
function firstLine(text) { return String(text || '').replace(/[#*`>_]/g, '').split('\n').map(l => l.trim()).find(Boolean)?.slice(0, 140) || ''; }
async function watchAndNotify() {
  try { refreshQueuedTasks(); } catch (error) { console.error(`Task refresh failed: ${error.message}`); }
  syncExchanges();
  const statuses = new Map(tasks.map(t => [t.id, t.status]));
  const sessionList = sessions();
  const asking = new Set(sessionList.filter(s => s.liveState === 'asking').map(s => s.id));
  const first = !seen.tasks;
  const prefs = notifyPrefs();
  if (!first && pushCount()) {
    for (const task of tasks) {
      // A task created since the last check counts as running, so one that finishes within a single interval still notifies.
      const before = seen.tasks.get(task.id) ?? (Date.parse(task.createdAt) >= seen.at ? 'running' : undefined);
      if (!['running', 'queued'].includes(before) || !['completed', 'failed'].includes(task.status) || !prefs.finished || task.exchangeKind === 'ask') continue;
      const done = task.status === 'completed';
      notify({ title:`${label[task.harness] || task.harness} ${done ? 'finished' : 'stopped'}: ${task.title}`, body:done ? firstLine(task.output) || 'Tap to see the reply.' : firstLine(task.error) || 'Tap to see what happened.', url:`/?task=${encodeURIComponent(task.id)}`, tag:`task-${task.id}` }).catch(() => {});
    }
    if (prefs.asking) for (const id of asking) {
      if (seen.asking.has(id)) continue;
      const session = sessionList.find(s => s.id === id);
      if (!session) continue;
      notify({ title:`${label[session.harness] || session.harness} needs your OK`, body:`${projectLabel(session.cwd)}: ${session.title}`.slice(0, 160), url:`/?session=${encodeURIComponent(id)}`, tag:`ask-${id}` }).catch(() => {});
    }
  }
  seen.tasks = statuses; seen.asking = asking; seen.at = Date.now() - 1000;
}
function projectLabel(cwd) { return cwd ? path.basename(cwd) : 'A session'; }
function refreshQueuedTasks() {
  refreshTerminalTasks();
  const queued = tasks.filter(task => task.delivery === 'queue' && ['queued', 'running'].includes(task.status));
  if (!queued.length) return;
  let changed = false;
  for (const task of queued) {
    const progress = codexQueuedProgress(task);
    if (!progress) continue;
    if (task.status !== progress.status || task.output !== progress.output || task.error !== (progress.error || '')) {
      Object.assign(task, { status:progress.status, output:progress.output, error:progress.error || '', updatedAt:new Date().toISOString() });
      changed = true;
      if (progress.status === 'completed') recordPostTurnCheckpoint(task);
    }
  }
  if (changed) saveTasks();
}
// A model picked for an open Claude terminal: only an enabled model from Settings, and only a name safe to type after /model.
const terminalModel = id => typeof id === 'string' && /^[\w.\-\[\]]{1,80}$/.test(id) ? modelConfig('claude', settings.modelRouting).models.find(m => m.enabled && m.id === id) : null;

// Shared by sending and the drawer preview, so the preview shows exactly what a send would do.
async function planTask(input) {
  let { route, cwd, healthyHarnesses, health } = await routeInput(input);
  let modelSession = route.session;
  if (input.sessionId) {
    const origin = route.session;
    modelSession = origin;
    const currentReady = healthyHarnesses.includes(origin.harness) && available[origin.harness];
    const followup = await decideFollowup(input.prompt, origin, { mode:input.followup || 'auto', availableHarnesses:healthyHarnesses.filter(name => available[name]), currentReady, currentDetail:health[origin.harness]?.detail });
    if (followup.handoff) {
      route = { ...followup, handoffFrom:origin.id };
      cwd = origin.cwd;
      modelSession = null;
      input = { ...input, agentPrompt:handoffPrompt(origin, input.prompt), model:followup.source === 'selected' ? input.model : '' };
    } else if (origin.harness === 'antigravity' && origin.agAppOnly) {
      // Antigravity App trajectories live in ~/.gemini/antigravity, while `agy --conversation` only resumes
      // CLI trajectories in ~/.gemini/antigravity-cli. Continue in a new CLI session with its recent context.
      route = { session:null, harness:'antigravity', handoff:true, handoffFrom:origin.id, reason:'Continuing this Antigravity App conversation in a new Antigravity CLI session with its recent context', source:'selected' };
      cwd = origin.cwd;
      input = { ...input, agentPrompt:handoffPrompt(origin, input.prompt) };
    } else route = { ...followup, session:origin };
  }
  const selectedHarness = route.session?.harness || route.harness;
  const model = selectedHarness === 'codex' && route.session?.liveState !== 'history' && route.session && !route.session.tty
    ? { model:'', reason:'The open Codex session keeps its current model.', source:'session' }
    : selectedHarness === 'claude' && route.session?.tty && terminalModel(input.model)
    ? { model:input.model, reason:`Switches the open terminal to ${terminalModel(input.model).label || input.model} with /model, then types your message.`, source:'selected' }
    : ['claude', 'codex', 'antigravity'].includes(selectedHarness) && route.session?.tty
    ? { model:'', reason:'Typed into the open terminal, so the session keeps its own model and permissions.', source:'session' }
    : await decideModel(input.prompt, selectedHarness, modelConfig(selectedHarness, settings.modelRouting), { override:input.model || '', session:modelSession });
  return { input, route, cwd, model };
}

const FILLER = new Set(['a', 'an', 'the', 'to', 'for', 'my', 'me', 'of', 'and', 'in', 'on', 'with', 'please', 'can', 'you', 'i', 'it', 'this', 'that', 'is', 'are', 'be', 'some', 'our', 'we', 'us', 'hey', 'hi', 'could', 'would', 'should', 'let', 'lets']);
function autoWorkspace(prompt, preview) {
  const words = String(prompt || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/).filter(w => w && !FILLER.has(w));
  const slug = words.slice(0, 4).join('-').replace(/-+/g, '-').slice(0, 40).replace(/^-|-$/g, '') || 'session';
  const root = path.join(os.homedir(), 'Shed Workspaces');
  let name = slug;
  for (let n = 2; fs.existsSync(path.join(root, name)); n++) name = `${slug}-${n}`;
  const folder = path.join(root, name);
  if (!preview) fs.mkdirSync(folder, { recursive:true });
  return folder;
}
async function routeInput(input, preview = false) {
  const cachedHealth = harnessHealth();
  const hasCheckedHealth = Object.values(cachedHealth || {}).some(h => h?.checkedAt);
  const health = hasCheckedHealth ? cachedHealth : await checkHealth();
  if (hasCheckedHealth) checkHealth().catch(() => {});
  const healthyHarnesses = Object.entries(health).filter(([, status]) => status.state === 'ready').map(([name]) => name);
  if (input.harness && input.harness !== 'auto' && !healthyHarnesses.includes(input.harness)) throw new Error(health[input.harness]?.detail || `${input.harness} is not ready.`);
  const chosen = input.harness && input.harness !== 'auto';
  const pickable = chosen ? healthyHarnesses : routableHarnesses(healthyHarnesses, autoRoutePrefs(settings.autoRoute, harnesses));
  const all = sessions();
  // anyCwd: a folder another device of the tailnet asked for, already checked against the shared folders (mesh-api.js).
  let requestedCwd = typeof input.cwd === 'string' && (all.some(s => s.cwd === input.cwd || s.project === input.cwd) || (input.anyCwd === true && path.isAbsolute(input.cwd) && fs.existsSync(input.cwd))) ? input.cwd : '';
  if (input.newWorkspace) {
    const name = String(input.newWorkspace).trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,59}$/.test(name) || name === '.' || name === '..') throw new Error('Workspace names must be 1–60 letters, numbers, spaces, dots, dashes, or underscores.');
    const workspaceRoot = path.join(os.homedir(), 'Shed Workspaces');
    requestedCwd = path.join(workspaceRoot, name);
    if (!preview) fs.mkdirSync(requestedCwd, { recursive:true });
  }
  // A new session with no project gets a folder of its own, named from the message, never Shed's own code folder.
  if (!requestedCwd && !input.sessionId && input.newSession) requestedCwd = autoWorkspace(input.prompt, preview);
  const candidates = input.newSession ? [] : all.filter(s => s.liveState !== 'working' && !s.hidden && (!requestedCwd || s.cwd === requestedCwd || s.project === requestedCwd) && (s.harness !== 'gemini' || Boolean(s.cwd)) && (chosen ? s.harness === input.harness : pickable.includes(s.harness)));
  const fallback = chosen ? input.harness : pickable[0];
  if (!fallback && !input.sessionId) throw new Error(healthyHarnesses.length ? 'Every ready harness is switched off for Auto routing. Pick one, or turn one back on in Settings.' : 'No coding harness is ready. Check the harness status in the sidebar.');
  // The task planner checks follow-up health and permits only explicit handoffs.
  if (input.sessionId && preview) {
    const selected = all.find(s => s.id === input.sessionId);
    if (selected && !healthyHarnesses.includes(selected.harness)) throw new Error(health[selected.harness]?.detail || `${selected.harness} is not ready.`);
  }
  const route = await decideRoute(input.prompt, input.sessionId ? all : candidates, input.harness || 'auto', input.sessionId || null, { preview, availableHarnesses:pickable });
  if (!route.session && !pickable.includes(route.harness)) route.harness = fallback;
  return { route, cwd: requestedCwd, healthyHarnesses, health };
}
// The version of the web app being served (a hash of public/). Every response carries it, so an open page, such as
// a Home Screen app that resumes without reloading, can tell that Shed was updated and reload itself.
const appVersion = (() => {
  const hash = crypto.createHash('sha1');
  for (const name of fs.readdirSync(publicDir).sort()) { const file = path.join(publicDir, name); if (fs.statSync(file).isFile()) hash.update(name).update(fs.readFileSync(file)); }
  return hash.digest('base64url').slice(0, 12);
})();
// Sent with every response: no framing (stops tap-jacking of approve buttons), no referrer leaks, scripts only from Shed.
const SECURITY_HEADERS = {
  'X-Shed-Version':appVersion,
  'X-Frame-Options':'DENY',
  'Referrer-Policy':'no-referrer',
  'X-Content-Type-Options':'nosniff',
  'Permissions-Policy':'camera=(), microphone=(self), geolocation=()',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
};
// Polled data carries a short version tag. When the page already has that version, the reply is just {"same":true},
// so a phone re-downloads and re-renders only what changed.
const versionOf = body => crypto.createHash('sha1').update(body).digest('base64url').slice(0, 16);
function sendVersioned(req, res, value) {
  const body = JSON.stringify(value);
  const v = versionOf(body);
  if (new URL(req.url, 'http://x').searchParams.get('v') === v) return send(res, 200, { same:true, v });
  writeJson(res, 200, `${body.slice(0, -1)},"v":"${v}"}`);
}
// Large answers are compressed here, on the Mac: a home connection's upload speed, not the server, is what limits a
// phone on the tunnel. Brotli at a low quality costs ~1 ms for the 160 KB session list and makes it ~10× smaller.
function compressFor(req, text) {
  const accepts = String(req?.headers['accept-encoding'] || '');
  if (text.length < 2048) return null;
  if (/\bbr\b/.test(accepts)) return { encoding:'br', data:zlib.brotliCompressSync(text, { params:{ [zlib.constants.BROTLI_PARAM_QUALITY]:4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]:Buffer.byteLength(text) } }) };
  if (/\bgzip\b/.test(accepts)) return { encoding:'gzip', data:zlib.gzipSync(text, { level:4 }) };
  return null;
}
function writeJson(res, status, text, headers = {}) {
  const packed = compressFor(res.req, text);
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', Vary:'Accept-Encoding', ...headers, ...(packed ? { 'Content-Encoding':packed.encoding } : {}) });
  res.end(packed ? packed.data : text);
}
// Lists only need what a row shows; the full task (reply text and all) loads when one is opened.
const taskSummary = t => ({ id:t.id, title:t.title, status:t.status, harness:t.harness, mode:t.mode || 'build', sessionId:t.sessionId, cwd:t.cwd, project:t.project || '', branch:t.branch || '', createdAt:t.createdAt, updatedAt:t.updatedAt, delivery:t.delivery, tty:t.tty, waitingOn:t.waitingOn, handoffFrom:t.handoffFrom, returnedTo:t.returnedTo, model:t.model, modelSource:t.modelSource, routeSource:t.routeSource, error:(t.error || '').slice(0, 300) });
const publicTask = ({ agentPrompt, transcriptFile, transcriptOffset, claudeSessionId, nativeSessionId, submitRetries, lastSubmitRetry, waitNotified, remote, ...rest }) => remote ? { ...rest, device:remote.device, remoteSessionId:remote.sessionId || null } : rest;
function sendText(res, status, text) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type':'text/plain; charset=utf-8', 'Cache-Control':'no-store' });
  res.end(text);
}
function send(res, status, value, headers = {}) {
  writeJson(res, status, JSON.stringify(value), headers);
}
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const rawKey = trimmed.slice(0, eq).trim(), rawVal = trimmed.slice(eq + 1);
    let key = rawKey, val = rawVal;
    try { key = decodeURIComponent(rawKey); } catch {}
    try { val = decodeURIComponent(rawVal); } catch {}
    out[key] = val;
  }
  return out;
}
// Devices: every browser that signs in gets its own random session key (stored only as a hash), so one device can be
// signed out without touching the others. A device signing in from outside the Mac must be approved on the Mac, or
// carry a one-time pairing code from the QR code shown on the Mac.
const SESSION_IDLE_MS = 30 * 24 * 3600 * 1000;
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const devices = () => (settings.devices ||= []);
const pairingCodes = new Map(); // QR token -> expiry time; single use
const shortPairingCodes = new Map(); // 6-digit code -> expiry time; single use
const PAIRING_TTL_MS = 10 * 60 * 1000;
function prunePairingCodes() {
  const now = Date.now();
  for (const [code, expires] of pairingCodes) if (expires < now) pairingCodes.delete(code);
  for (const [code, expires] of shortPairingCodes) if (expires < now) shortPairingCodes.delete(code);
}
function newPairingCode() {
  prunePairingCodes();
  const code = crypto.randomBytes(18).toString('base64url');
  pairingCodes.set(code, Date.now() + PAIRING_TTL_MS);
  return code;
}
function newShortPairingCode() {
  prunePairingCodes();
  const digits = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  shortPairingCodes.set(digits, Date.now() + PAIRING_TTL_MS);
  return `${digits.slice(0, 3)}-${digits.slice(3)}`;
}
let shortPairFails = 0;
function usePairingCode(code) {
  if (typeof code !== 'string') return false;
  const trimmed = code.trim();
  if (!trimmed) return false;
  prunePairingCodes();
  if (pairingCodes.has(trimmed)) {
    const valid = pairingCodes.get(trimmed) > Date.now();
    pairingCodes.delete(trimmed);
    return valid;
  }
  const digits = trimmed.replace(/[\s-]+/g, '');
  if (/^\d{6}$/.test(digits) && shortPairingCodes.has(digits)) {
    const valid = shortPairingCodes.get(digits) > Date.now();
    shortPairingCodes.delete(digits);
    if (valid) shortPairFails = 0;
    return valid;
  }
  if (/^\d{6}$/.test(digits) && shortPairingCodes.size) {
    shortPairFails++;
    if (shortPairFails >= 5) { shortPairingCodes.clear(); shortPairFails = 0; }
  }
  return false;
}
function deviceName(req) {
  const ua = String(req.headers['user-agent'] || '');
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Browser';
  const app = /CriOS|Chrome/.test(ua) ? 'Chrome' : /FxiOS|Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) ? 'Safari' : 'browser';
  return `${os} · ${app}`;
}
function createDevice(req, status) {
  const key = crypto.randomBytes(32).toString('base64url');
  const device = { id:crypto.randomUUID(), hash:sha256(key), name:deviceName(req), status, createdAt:new Date().toISOString(), lastSeenAt:new Date().toISOString(), lastIp:clientIp(req), local:isDirectLocal(req) };
  settings = { ...settings, devices:[...devices().filter(d => Date.now() - Date.parse(d.lastSeenAt) < SESSION_IDLE_MS), device] };
  saveSettings();
  return { device, key };
}
function sessionCookie(req, key, maxAge = SESSION_IDLE_MS / 1000) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted;
  return `shed_session=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
function deviceFor(req) {
  const key = cookies(req).shed_session;
  if (!key) return null;
  const hash = sha256(key);
  const device = devices().find(d => d.hash === hash);
  if (!device || Date.now() - Date.parse(device.lastSeenAt) > SESSION_IDLE_MS) return null;
  return device;
}
function isAuthorized(req) {
  // The master token (and the old shared cookie that carried it) only works typed on this Mac, never through the tunnel.
  const legacy = cookies(req).jev_auth || (req.headers.authorization || '').replace(/^Bearer /i, '');
  if (legacy && isDirectLocal(req) && safeEqual(legacy, token)) return true;
  const device = deviceFor(req);
  if (!device || device.status !== 'approved') return false;
  if (Date.now() - Date.parse(device.lastSeenAt) > 5 * 60 * 1000 || device.lastIp !== clientIp(req)) { device.lastSeenAt = new Date().toISOString(); device.lastIp = clientIp(req); saveSettings(); }
  return true;
}
// New devices are approved on the Mac, or from another device that is already signed in and reaches Shed through
// Tailscale from a machine your Tailscale account owns. A session used through a public proxy (or a stolen
// cookie used from anywhere else) still cannot let more devices in.
async function canApproveFrom(req) {
  if (isLocalRequest(req)) return true;
  if (!LOOPBACK.includes(req.socket.remoteAddress) || req.headers['cf-connecting-ip'] !== undefined || req.headers['cf-ray'] !== undefined) return false;
  const device = deviceFor(req);
  if (!device || device.status !== 'approved') return false;
  const ip = String(req.headers['x-forwarded-for'] || '').split(',').at(-1)?.trim() || '';
  if (!isTailnetIp(ip)) return false;
  const [net, who] = await Promise.all([tailnet().catch(() => null), whois(ip).catch(() => null)]);
  return Boolean(net?.self && who && who.userId !== undefined && who.userId === net.self.userId && !(who.tags || []).length);
}
const publicDevice = (d, current) => ({ id:d.id, name:d.name, status:d.status, createdAt:d.createdAt, lastSeenAt:d.lastSeenAt, lastIp:d.lastIp, local:Boolean(d.local), current:d.id === current?.id });
function checkOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}
// Prompts have no length limit of their own; a request carrying one only has to stay under what an upload may be.
const PROMPT_BODY = MAX_UPLOAD_BYTES;
async function body(req, limit = 64 * 1024) {
  let data = '';
  req.setEncoding('utf8'); // a character split across two chunks stays whole
  for await (const chunk of req) {
    data += chunk;
    if (data.length > limit) throw new Error('Request is too large.');
  }
  try { return data ? JSON.parse(data) : {}; } catch { throw new Error('Invalid JSON.'); }
}
// A cross-harness handoff cannot resume natively, so the new agent gets the recent transcript as context.
function handoffPrompt(session, prompt) {
  const lines = [];
  let budget = 12000;
  for (const message of sessionMessages(session).slice(-16).reverse()) {
    const text = message.text.slice(0, 2000);
    if (budget - text.length < 0) break;
    budget -= text.length;
    lines.unshift(`[${message.role === 'user' ? 'user' : session.harness}] ${text}`);
  }
  const changes = uncommittedChanges(session.cwd);
  return [
    `You are continuing work that began in a ${session.harness} session${session.currentModel ? ` using ${session.currentModel}` : ''} in this project.`,
    `Session topic: ${session.title}`,
    lines.length ? `Recent conversation:\n${lines.join('\n\n')}` : 'The earlier transcript is unavailable.',
    // The summary above is partial; the full record lets the new agent look up anything it needs.
    session.file ? `The complete earlier transcript (JSON Lines, one event per line) is at:\n${session.file}\nRead it if you need details that are not above, such as commands run, files read or earlier decisions.` : '',
    changes ? `Uncommitted changes in the project right now:\n${changes}` : '',
    `New request:\n${prompt.trim()}`,
  ].filter(Boolean).join('\n\n');
}
// A short `git status` plus diff summary, so a handoff knows what the earlier agent changed but did not commit.
function uncommittedChanges(cwd) {
  if (!cwd || !fs.existsSync(path.join(cwd, '.git'))) return '';
  const run = args => spawnSync('git', args, { cwd, encoding:'utf8', timeout:4000, maxBuffer:1024 * 1024 }).stdout || '';
  const status = run(['status', '--short']).trim();
  if (!status) return '';
  const stat = run(['diff', '--stat', 'HEAD']).trim().split('\n').slice(-25).join('\n');
  return [status.split('\n').slice(0, 40).join('\n'), stat].filter(Boolean).join('\n\n').slice(0, 3000);
}
// A handoff whose new window never took the message goes back to the original session, so the message is never lost.
async function returnToOrigin(task) {
  if (!task.handoffFrom || task.returnedTo || task.returnedAt) return;
  task.returnedAt = new Date().toISOString(); saveTasks();
  try {
    const { input, route, cwd, model } = await planTask({ prompt:task.prompt, attachmentPaths:task.attachments || [], sessionId:task.handoffFrom, followup:'stay', harness:'auto', model:'', newSession:false });
    const back = startTask(input, route, model, cwd);
    Object.assign(task, { returnedTo:back.id, error:`${task.error} Shed sent your message back to the original ${back.harness} session instead.`.trim() }); saveTasks();
    notify({ title:`Handoff to ${label[task.harness] || task.harness} did not start`, body:`Your message went back to the original ${label[back.harness] || back.harness} session.`, url:`/?task=${encodeURIComponent(back.id)}`, tag:`task-${task.id}` }).catch(() => {});
  } catch (error) {
    Object.assign(task, { error:`${task.error} Shed could not send it back to the original session either: ${error.message}`.trim() }); saveTasks();
  }
}
// Ending a session: the agent process that holds it (in its Terminal tab, or a background run Shed started).
// The Terminal window stays open at its shell prompt, so the person can still read what happened.
function endTarget(session) {
  if (!session || session.liveState === 'history') return null;
  if (session.harness === 'claude') {
    const pid = claudeLiveSessions().get(session.nativeId)?.pid;
    if (pid) return { pid, command:'claude' };
  }
  if (session.harness === 'codex' && session.tty) {
    const pid = pidOnTty(session.tty, 'codex');
    if (pid) return { pid, command:'codex', codexThread:session.nativeId };
  }
  // Open in the Codex desktop app: no process of its own, so Shed asks the Codex app to stop the running turn.
  if (session.harness === 'codex' && !session.tty) return { codexThread:session.nativeId };
  if (session.harness === 'antigravity' && session.tty) {
    const command = cliProcessNames('antigravity');
    const pid = pidOnTty(session.tty, command);
    if (pid) return { pid, command };
  }
  const task = tasks.find(t => t.sessionId === session.id && active.has(t.id));
  return task ? { task } : null;
}
function cancelSessionTasks(sessionId, error) {
  let changed = false;
  for (const task of tasks) if (task.sessionId === sessionId && ['running', 'queued', 'cancelling'].includes(task.status) && task.delivery !== 'queue') {
    Object.assign(task, { status:'cancelled', error, updatedAt:new Date().toISOString() }); changed = true;
  }
  if (changed) saveTasks();
}
async function endAgent(target) {
  // Codex in Terminal runs its turn in the shared Codex daemon: stop the turn there first, then end the process.
  if (target.codexThread && target.pid) {
    await interruptCodexThread(target.codexThread).catch(() => {});
    return stopAgent(target.pid, target.command);
  }
  if (target.codexThread) {
    const { interrupted, commandsStopped } = await interruptCodexThread(target.codexThread);
    return { stopped:true, forced:false, mode:interrupted || commandsStopped ? 'interrupted' : 'idle' };
  }
  if (target.task) {
    updateTask(target.task, { status:'cancelling' });
    active.get(target.task.id)?.kill('SIGTERM');
    return { stopped:true, forced:false };
  }
  return stopAgent(target.pid, target.command);
}
// Auto-close: every 10 minutes, live Terminal sessions with no activity for settings.autoClose.hours (12 by default)
// are ended the same way as "End session", then their Terminal tab is closed. They stay in the list and can be resumed.
let autoClosing = false;
async function autoCloseIdle() {
  const prefs = autoClosePrefs(settings.autoClose);
  if (!prefs.enabled || autoClosing) return;
  autoClosing = true;
  try {
    const claudeLive = claudeLiveSessions();
    const idle = idleSessions(sessions(true), {
      hours:prefs.hours,
      tasks,
      statusOf:s => {
        const procStart = s.tty ? processStartMs(pidOnTty(s.tty, cliProcessNames(s.harness))) : 0;
        if (s.harness === 'claude') return Math.max(claudeLive.get(s.nativeId)?.statusUpdatedAt || 0, procStart);
        if (s.harness === 'antigravity' && s.file) { try { return Math.max(fs.statSync(s.file).mtimeMs, procStart); } catch {} }
        return procStart;
      },
    });
    for (const session of idle) {
      const target = endTarget(session);
      if (!target?.pid) continue;
      // Defense-in-depth: never kill an Antigravity process that belongs to a different conversation or is actively running.
      if (session.harness === 'antigravity') {
        const liveConv = antigravityConversationForPid(target.pid);
        if (liveConv && liveConv !== session.nativeId) continue;
        const screen = parseTerminalScreen(await readTerminalAsync(session.tty, 18).catch(() => ''), 'antigravity');
        if (screen.active) continue;
      }
      const result = await endAgent(target).catch(error => ({ stopped:false, error }));
      if (!result.stopped) { console.error(`Auto-close: ${session.id} did not stop${result.error ? `: ${result.error.message}` : ''}`); continue; }
      cancelSessionTasks(session.id, `Closed after ${prefs.hours} hours without activity.`);
      const tab = await closeTerminalTab(session.tty).catch(error => ({ closed:false, reason:error.message }));
      console.log(`Auto-close: ended ${session.id} (${projectLabel(session.cwd)}), idle over ${prefs.hours}h; tab ${tab.closed ? 'closed' : `left open (${tab.reason})`}.`);
    }
    if (idle.length) { sessions(true); broadcast('sessions', {}); }
  } finally { autoClosing = false; }
}
// Sessions talking to each other. An agent runs `shed ask`; Shed finds which session it is from the command's parent
// processes, then sends the message to the other session as a task, whose reply goes back to the asking agent.
const TALKERS = ['claude', 'codex', 'antigravity'];
const canTalk = s => Boolean(s && s.liveState !== 'history' && TALKERS.includes(s.harness) && !s.agAppOnly);
function syncExchanges() { if (exchanges.sync(id => tasks.find(t => t.id === id))) broadcast('exchanges', {}); }
function syncComparisons() { const list = sessions(); if (comparisons.sync(id => tasks.find(t => t.id === id), id => list.find(s => s.id === id))) broadcast('comparisons', {}); }
function syncFactories() { const list = sessions(); if (factories.sync(id => tasks.find(t => t.id === id), id => list.find(s => s.id === id))) broadcast('factories', {}); }

async function launchFactoryRun(factory, input) {
  const standby = Boolean(input.standby);
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt && !standby) throw Object.assign(new Error('Describe the task for this factory first.'), { status: 400 });
  const effectivePrompt = prompt || `${factory.name} control room — ready for orchestrator or direct subagent instructions.`;
  const attachmentIds = Array.isArray(input.attachments) ? input.attachments.filter(id => typeof id === 'string' && UPLOAD_ID.test(id)).slice(0, 10) : [];
  const requestedCwd = typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd.trim() : (factory.defaultCwd || '');
  let baseCwd = requestedCwd && (
    sessions().some(s => s.cwd === requestedCwd || s.project === requestedCwd) ||
    (factory.defaultCwd && requestedCwd === factory.defaultCwd && fs.existsSync(requestedCwd)) ||
    (input.anyCwd === true && path.isAbsolute(requestedCwd) && fs.existsSync(requestedCwd))
  ) ? requestedCwd : '';
  if (input.newWorkspace) {
    const name = String(input.newWorkspace).trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,59}$/.test(name) || name === '.' || name === '..') throw Object.assign(new Error('Workspace names must be 1–60 letters, numbers, spaces, dots, dashes, or underscores.'), { status: 400 });
    baseCwd = path.join(os.homedir(), 'Shed Workspaces', name);
    fs.mkdirSync(baseCwd, { recursive: true });
  }
  if (!baseCwd) baseCwd = autoWorkspace(`${factory.name} ${effectivePrompt}`, false);
  let runCwd = baseCwd;
  let branch = '';
  let project = baseCwd;
  const wantOwnBranch = input.ownBranch !== undefined ? Boolean(input.ownBranch) : factory.ownBranch !== false;
  const isGitRepo = Boolean(await repoRoot(baseCwd).catch(() => null));
  if (isGitRepo && wantOwnBranch && settings.ownBranch !== false) {
    const wt = await sessionWorktree(baseCwd, `${factory.name} ${effectivePrompt}`).catch(() => null);
    if (wt) { runCwd = wt.path; branch = wt.branch; project = wt.project; }
  }

  const runId = `run-${crypto.randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  // Device, harness, model and permissions can be picked per agent for this run, and kept for the next ones.
  const setups = input.agents && typeof input.agents === 'object' ? input.agents : {};
  const nodes = (factory.nodes || []).map(n => applyAgentSetup({ ...n }, Object.hasOwn(setups, n.id) ? setups[n.id] || {} : {}));
  if (input.saveAgents) factories.update(factory.id, { nodes });
  const edges = (factory.edges || []).map(e => ({ ...e }));
  const orch = nodes.find(n => n.isOrchestrator) || nodes[0];
  if (!orch) throw Object.assign(new Error('This factory has no agents configured.'), { status: 400 });

  const agents = Object.fromEntries(nodes.map(n => [n.id, {
    nodeId: n.id,
    name: n.name,
    role: n.role,
    harness: n.harness || 'auto',
    model: n.model || '',
    device: n.device || '',
    isOrchestrator: n.id === orch.id,
    status: !standby && n.id === orch.id ? 'running' : 'standby',
    liveState: !standby && n.id === orch.id ? 'working' : 'standby',
    taskId: null,
    sessionId: null,
    tty: null,
    output: '',
    error: '',
    delegationCount: 0,
    updatedAt: now,
  }]));

  const run = {
    id: runId,
    factoryId: factory.id,
    factoryName: factory.name,
    title: titleFor(effectivePrompt),
    prompt: effectivePrompt,
    cwd: runCwd,
    project,
    branch,
    storageDir: '',
    runStorageDir: '',
    skipPermissions: Boolean(input.skipPermissions),
    standby,
    status: standby ? 'open' : 'running',
    orchestratorNodeId: orch.id,
    orchestratorSessionId: null,
    orchestratorTaskId: null,
    nodes,
    edges,
    agents,
    delegations: [],
    logs: [{ id: `log-${crypto.randomUUID().slice(0, 8)}`, at: now, fromNodeId: orch.id, fromName: orch.name, text: standby ? `Opened "${factory.name}" control room on ${projectLabel(runCwd)} (all agents ready on standby).` : `Started factory "${factory.name}" on ${projectLabel(runCwd)}${branch ? ` (${branch})` : ''}.` }],
    createdAt: now,
    updatedAt: now,
  };

  const dirs = factories.initRunStorage(factory, run);
  run.storageDir = dirs.storageDir;
  run.runStorageDir = dirs.runStorageDir;

  if (standby) {
    factories.addRun(run);
    broadcast('factories', { runId });
    return run;
  }

  const orchPrompt = buildOrchestratorPrompt({ factory, run, shedCli });
  const planned = await planTask({
    prompt: `[${factory.name}] ${effectivePrompt}`,
    agentPrompt: orchPrompt,
    harness: orch.harness || 'auto',
    model: orch.model || '',
    cwd: runCwd,
    anyCwd: true,
    newSession: true,
    sessionId: null,
    followup: 'auto',
    attachments: attachmentIds,
    attachmentPaths: [],
    skipPermissions: (input.skipPermissions || orch.skipPermissions) ? true : undefined,
  });
  const task = startTask({ ...planned.input, agentPrompt: orchPrompt }, planned.route, planned.model, runCwd);
  Object.assign(task, { factoryRunId: runId, factoryAgentId: orch.id, ...(branch ? { branch, project } : {}) });
  saveTasks();

  run.orchestratorTaskId = task.id;
  run.orchestratorSessionId = task.sessionId || null;
  Object.assign(run.agents[orch.id], { taskId: task.id, sessionId: task.sessionId || null, harness: task.harness, model: task.model || '', status: task.status, liveState: 'working' });
  factories.addRun(run);

  if (input.startAllWorkers) {
    for (const worker of nodes.filter(n => n.id !== orch.id)) {
      try {
        await delegateFactoryAgent(run, {
          to: worker.id,
          fromNode: orch,
          message: `Stand up for this factory run. Inspect the project (${projectLabel(runCwd)}), read TASK.md and BOARD.md in ${run.runStorageDir}, review your role responsibilities, and reply confirming you are ready with any initial observations.`,
        });
      } catch (err) {
        factories.addLog(run.id, { fromNodeId: worker.id, fromName: worker.name, text: `Could not pre-start worker: ${err.message}` });
      }
    }
  }

  broadcast('factories', { runId });
  return run;
}

async function delegateFactoryAgent(run, { to, message, from = '', fromNode = null, fromUser = false, steer = false, pid = 0 }) {
  const cleanMsg = String(message || '').trim();
  if (!cleanMsg) throw Object.assign(new Error('Provide instructions or a message to delegate.'), { status: 400 });
  const targetNode = findFactoryAgent(run, to);
  if (!targetNode) {
    const names = (run.nodes || []).map(n => `${n.id} (${n.name} · ${n.role})`).join(', ');
    throw Object.assign(new Error(`No agent "${to}" in this factory. Available: ${names}`), { status: 404 });
  }
  if (fromUser && targetNode.id === run.orchestratorNodeId) {
    const { value } = await messageFactoryOrchestrator(run, { prompt: cleanMsg, steer });
    return { delegation: null, task: value.task || null, agent: run.agents[targetNode.id] };
  }

  let sender = fromUser ? { id: 'user', name: 'You', role: 'Owner' } : (fromNode || (from ? findFactoryAgent(run, from) : null));
  if (!sender && pid) {
    const caller = callerSession(Number(pid));
    if (caller) {
      const matched = Object.values(run.agents || {}).find(a => a.sessionId === caller.id);
      if (matched) sender = run.nodes.find(n => n.id === matched.nodeId) || null;
    }
  }
  if (!sender) sender = run.nodes.find(n => n.id === run.orchestratorNodeId) || run.nodes[0];
  if (!fromUser && sender && targetNode.id === sender.id) throw Object.assign(new Error('An agent cannot delegate to itself.'), { status: 409 });

  const factory = factories.get(run.factoryId) || { id: run.factoryId, name: run.factoryName, nodes: run.nodes, edges: run.edges };
  const ag = run.agents[targetNode.id] || (run.agents[targetNode.id] = {
    nodeId: targetNode.id, name: targetNode.name, role: targetNode.role, harness: targetNode.harness || 'auto', model: targetNode.model || '',
    isOrchestrator: targetNode.id === run.orchestratorNodeId, status: 'standby', liveState: 'standby', taskId: null, sessionId: null, tty: null, output: '', error: '', delegationCount: 0, updatedAt: new Date().toISOString(),
  });

  if (targetNode.device) return delegateToDevice(run, { factory, targetNode, ag, sender, message:cleanMsg, fromUser, steer });
  const liveList = sessions(true);
  const existingSession = ag.sessionId ? liveList.find(s => s.id === ag.sessionId) : null;
  if (steer && existingSession && (existingSession.liveState === 'working' || ag.status === 'running')) {
    await stopFactoryAgent(run, targetNode.id, { silentLog: true });
  } else if (ag.permissionsChanged && existingSession?.tty && existingSession.liveState !== 'working') {
    // Permissions are set when the agent starts, so it is closed here and resumed with the new ones.
    await stopFactoryAgent(run, targetNode.id, { silentLog: true });
  }
  delete ag.permissionsChanged;
  const isFollowup = Boolean(existingSession);
  const workerPrompt = buildWorkerPrompt({ factory, run, node: targetNode, fromAgent: sender, message: steer ? steerPrompt(cleanMsg) : cleanMsg, shedCli, isFollowup });

  const planned = await planTask({
    prompt: `[${run.factoryName} · ${targetNode.name}] ${cleanMsg}`,
    agentPrompt: workerPrompt,
    harness: isFollowup ? 'auto' : (targetNode.harness || 'auto'),
    model: targetNode.model || '',
    cwd: run.cwd,
    anyCwd: true,
    newSession: !isFollowup,
    sessionId: isFollowup ? existingSession.id : null,
    followup: isFollowup ? 'stay' : 'auto',
    attachments: [],
    attachmentPaths: [],
    skipPermissions: (run.skipPermissions || targetNode.skipPermissions) ? true : undefined,
  });
  const task = startTask({ ...planned.input, agentPrompt: workerPrompt }, planned.route, planned.model, isFollowup ? planned.cwd : run.cwd);
  Object.assign(task, { factoryRunId: run.id, factoryAgentId: targetNode.id });
  saveTasks();

  return recordDelegation(run, { targetNode, ag, sender, task, message:cleanMsg, fromUser, steer });
}

// The same, for an agent set to run on another device: Shed there runs it, and a task here follows it.
async function delegateToDevice(run, { factory, targetNode, ag, sender, message, fromUser, steer }) {
  const target = await remoteAgents.device(targetNode.device, targetNode.harness || 'auto');
  if (!target) throw Object.assign(new Error(`${targetNode.device} is this device. Set ${targetNode.name} to run on this Mac.`), { status: 409 });
  const current = tasks.find(t => t.id === ag.taskId && t.delivery === 'remote' && t.status === 'running');
  if (current && !steer) throw Object.assign(new Error(`${targetNode.name} is still working on ${targetNode.device}. Wait for it, or steer it.`), { status: 409 });
  if (current) await stopFactoryAgent(run, targetNode.id, { silentLog: true });
  const sessionId = ag.remoteSessionId || '';
  const harness = targetNode.harness || 'auto';
  const text = steer ? steerPrompt(message) : message;
  const task = remoteAgents.start({
    run, target, harness, model: targetNode.model || '', sessionId, ownBranch: Boolean(run.branch),
    prompt: `[${run.factoryName} · ${targetNode.name}] ${message}`, title: titleFor(`[${run.factoryName} · ${targetNode.name}] ${message}`),
    skipPermissions: Boolean(run.skipPermissions || targetNode.skipPermissions || defaultSkipPrefs(settings.defaultSkip)[harness]),
    buildPrompt: there => buildWorkerPrompt({ factory, run: { ...run, runStorageDir: there.runStorageDir, storageDir: there.storageDir }, node: { ...targetNode, instructions: there.localize(targetNode.instructions || '') }, fromAgent: sender, message: there.localize(text), shedCli, isFollowup: Boolean(sessionId), remote: there }),
  });
  Object.assign(task, { factoryRunId: run.id, factoryAgentId: targetNode.id });
  saveTasks();
  return recordDelegation(run, { targetNode, ag, sender, task, message, fromUser, steer });
}

function recordDelegation(run, { targetNode, ag, sender, task, message:cleanMsg, fromUser, steer }) {
  const now = new Date().toISOString();
  const delegation = {
    id: `del-${crypto.randomUUID().slice(0, 8)}`,
    fromNodeId: sender?.id || '',
    toNodeId: targetNode.id,
    fromName: sender?.name || 'Orchestrator',
    toName: targetNode.name,
    toRole: targetNode.role,
    message: cleanMsg.slice(0, 4000),
    taskId: task.id,
    status: 'running',
    reply: '',
    error: '',
    createdAt: now,
    finishedAt: null,
  };
  Object.assign(ag, {
    taskId: task.id,
    sessionId: task.sessionId || ag.sessionId || null,
    harness: task.harness,
    model: task.model || ag.model || '',
    status: 'running',
    liveState: 'working',
    error: '',
    delegationCount: (ag.delegationCount || 0) + 1,
    updatedAt: now,
  });
  run.status = 'running';
  if (fromUser) factories.addLog(run.id, { fromNodeId: 'user', fromName: 'You', text: `${steer ? 'Steered' : 'Directed'} ${targetNode.name}: ${cleanMsg.slice(0, 160)}` });
  factories.addDelegation(run.id, delegation);
  broadcast('factories', { runId: run.id });
  return { delegation, task, agent: ag };
}

async function stopFactoryAgent(run, nodeId, { silentLog = false } = {}) {
  const node = findFactoryAgent(run, nodeId);
  if (!node) throw Object.assign(new Error('Agent not found in this factory run.'), { status: 404 });
  const ag = run.agents?.[node.id];
  if (!ag) return { stopped: false };
  const remoteTask = tasks.find(t => t.id === ag.taskId && t.delivery === 'remote' && t.status === 'running');
  if (remoteTask) await remoteAgents.cancel(remoteTask);
  const list = sessions(true);
  const session = ag.sessionId ? list.find(s => s.id === ag.sessionId) : null;
  const target = session ? endTarget(session) : null;
  let stopped = Boolean(remoteTask);
  if (target) { await endAgent(target).catch(() => {}); stopped = true; }
  if (ag.taskId && active.has(ag.taskId)) {
    const task = tasks.find(t => t.id === ag.taskId);
    if (task) updateTask(task, { status: 'cancelling' });
    active.get(ag.taskId)?.kill('SIGTERM');
    stopped = true;
  }
  if (ag.sessionId) cancelSessionTasks(ag.sessionId, `Stopped ${node.name} from Factory Control.`);
  ag.status = 'cancelled';
  ag.liveState = 'history';
  ag.updatedAt = new Date().toISOString();
  for (const del of run.delegations || []) {
    if (del.toNodeId === node.id && del.status === 'running') {
      del.status = 'cancelled';
      del.error = `Stopped ${node.name} from Factory Control.`;
      del.finishedAt = ag.updatedAt;
    }
  }
  if (!silentLog) factories.addLog(run.id, { fromNodeId: 'user', fromName: 'You', text: `Stopped ${node.name}.` });
  sessions(true);
  factories.saveRuns();
  syncFactories();
  broadcast('factories', { runId: run.id });
  broadcast('sessions', {});
  return { stopped };
}

function updateFactoryRunAgent(run, nodeId, input) {
  const node = findFactoryAgent(run, nodeId);
  if (!node) throw Object.assign(new Error('Agent not found in this factory run.'), { status: 404 });
  const ag = run.agents?.[node.id];
  if (typeof input.name === 'string' && input.name.trim()) node.name = input.name.trim().slice(0, 60);
  if (typeof input.role === 'string' && input.role.trim()) node.role = input.role.trim().slice(0, 48);
  const next = applyAgentSetup({ ...node }, input);
  const moved = (next.device || '') !== (node.device || '') || (next.harness || 'auto') !== (node.harness || 'auto');
  if (moved && ag && (['running', 'asking'].includes(ag.status) || ['working', 'asking'].includes(ag.liveState))) throw Object.assign(new Error(`${node.name} is working. Stop it first, then change its device or harness.`), { status: 409 });
  // "Skip for everyone" on the run becomes each agent's own setting, so one agent can be switched back.
  if (input.skipPermissions === false && run.skipPermissions) {
    for (const n of run.nodes) n.skipPermissions = true;
    run.skipPermissions = false;
  }
  if (input.skipPermissions !== undefined && ag && Boolean(node.skipPermissions) !== next.skipPermissions) ag.permissionsChanged = true;
  Object.assign(node, { device: next.device || '', harness: next.harness, model: next.model, skipPermissions: next.skipPermissions });
  if (typeof input.instructions === 'string') node.instructions = input.instructions.trim().slice(0, 8000);
  if (ag) {
    ag.name = node.name;
    ag.role = node.role;
    // Another device or harness cannot continue the old session, so the next instruction starts a new one.
    if (moved) {
      Object.assign(ag, { taskId: null, sessionId: null, remoteSessionId: null, tty: null, status: 'standby', liveState: 'standby', output: '', error: '' });
      delete ag.permissionsChanged;
      if (node.id === run.orchestratorNodeId) Object.assign(run, { orchestratorSessionId: null, orchestratorTaskId: null });
    }
    if (!ag.sessionId) ag.harness = node.harness;
    ag.device = node.device;
    ag.model = node.model;
    ag.updatedAt = new Date().toISOString();
  }
  if (input.saveToBlueprint !== false) {
    const bp = factories.get(run.factoryId);
    const bpNode = bp?.nodes?.find(n => n.id === node.id);
    if (bp && bpNode) {
      Object.assign(bpNode, { name: node.name, role: node.role, device: node.device, harness: node.harness, model: node.model, instructions: node.instructions, skipPermissions: node.skipPermissions });
      factories.update(bp.id, bp);
    }
  }
  factories.addLog(run.id, { fromNodeId: 'user', fromName: 'You', text: `Updated ${node.name} settings (${node.role} · ${node.harness}${node.device ? ` on ${node.device}` : ''}).` });
  factories.saveRuns();
  broadcast('factories', { runId: run.id });
  return node;
}

async function messageFactoryOrchestrator(run, input) {
  refreshQueuedTasks(); syncFactories();
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  const attachmentIds = Array.isArray(input.attachments) ? input.attachments.filter(id => typeof id === 'string' && UPLOAD_ID.test(id)).slice(0, 10) : [];
  if (!prompt && !attachmentIds.length) throw Object.assign(new Error('Write a message to the orchestrator first.'), { status: 400 });
  const orch = run.nodes.find(n => n.id === run.orchestratorNodeId) || run.nodes[0];
  const ag = run.agents[orch.id];
  const list = sessions(true);
  const existing = run.orchestratorSessionId ? list.find(s => s.id === run.orchestratorSessionId) : null;
  const userText = prompt || (attachmentIds.length > 1 ? 'Review these attached files.' : 'Review this attached file.');
  const mode = input.mode === 'plan' ? 'plan' : 'build';

  if (existing) {
    // Steer if requested and busy
    if (input.steer && (existing.liveState === 'working' || tasks.some(t => t.sessionId === existing.id && ['running', 'queued'].includes(t.status)))) {
      const target = endTarget(existing);
      if (target) await endAgent(target).catch(() => {});
      cancelSessionTasks(existing.id, 'Steered by user.');
      sessions(true);
    } else if (ag.permissionsChanged && existing.tty && existing.liveState !== 'working') {
      const target = endTarget(existing);
      if (target) await endAgent(target).catch(() => {});
      sessions(true);
    }
    delete ag.permissionsChanged;
    const { status, value } = await createTask({
      prompt: input.steer ? steerPrompt(userText) : userText,
      mode,
      queueIfBusy: !input.steer,
      harness: 'auto',
      model: input.model || '',
      cwd: existing.cwd,
      newSession: false,
      sessionId: existing.id,
      followup: 'stay',
      attachments: attachmentIds,
      skipPermissions: (run.skipPermissions || orch.skipPermissions) ? true : undefined,
    });
    if (status >= 400) throw Object.assign(new Error(value.error || 'Could not message orchestrator.'), { status });
    if (value.task) {
      Object.assign(value.task, { factoryRunId: run.id, factoryAgentId: orch.id });
      saveTasks();
      run.orchestratorTaskId = value.task.id;
      Object.assign(ag, { taskId: value.task.id, status: 'running', liveState: 'working', updatedAt: new Date().toISOString() });
      run.status = 'running';
      factories.saveRuns();
    }
    factories.addLog(run.id, { fromNodeId: 'user', fromName: 'You', text: `Messaged ${orch.name}: ${userText.slice(0, 160)}` });
    broadcast('factories', { runId: run.id });
    return { status, value: { ...value, ...(value.task ? { task: publicTask(value.task) } : {}), run: runSummary(run) } };
  }

  // Fallback: no discovered orchestrator session yet (e.g. headless CLI without session_id) — start a continuation turn in the same run workspace.
  const factory = factories.get(run.factoryId) || { id: run.factoryId, name: run.factoryName, nodes: run.nodes, edges: run.edges };
  const followPrompt = `${buildOrchestratorPrompt({ factory, run, shedCli })}\n\n## Follow-up from User\n${userText}`;
  const planned = await planTask({
    prompt: `[${run.factoryName}] ${userText}`,
    agentPrompt: followPrompt,
    harness: orch.harness || 'auto',
    model: orch.model || '',
    cwd: run.cwd,
    anyCwd: true,
    newSession: true,
    sessionId: null,
    followup: 'auto',
    attachments: attachmentIds,
    attachmentPaths: [],
    skipPermissions: (run.skipPermissions || orch.skipPermissions) ? true : undefined,
  });
  const task = startTask({ ...planned.input, agentPrompt: followPrompt }, planned.route, planned.model, run.cwd);
  Object.assign(task, { factoryRunId: run.id, factoryAgentId: orch.id });
  saveTasks();
  run.orchestratorTaskId = task.id;
  Object.assign(ag, { taskId: task.id, harness: task.harness, status: 'running', liveState: 'working', error: '', updatedAt: new Date().toISOString() });
  run.status = 'running';
  factories.addLog(run.id, { fromNodeId: 'user', fromName: 'You', text: `Messaged ${orch.name}: ${userText.slice(0, 160)}` });
  broadcast('factories', { runId: run.id });
  return { status: 201, value: { task: publicTask(task), run: runSummary(run) } };
}

async function stopFactoryRun(run) {
  const list = sessions(true);
  let stoppedCount = 0;
  for (const ag of Object.values(run.agents || {})) {
    const remoteTask = tasks.find(t => t.id === ag.taskId && t.delivery === 'remote' && t.status === 'running');
    if (remoteTask) {
      try { await remoteAgents.cancel(remoteTask); stoppedCount++; }
      catch (error) { factories.addLog(run.id, { fromName: ag.name, text: `Could not stop ${ag.name} on ${remoteTask.remote.device}: ${error.message}` }); continue; }
    }
    const session = ag.sessionId ? list.find(s => s.id === ag.sessionId) : null;
    const target = session ? endTarget(session) : null;
    if (target) { await endAgent(target).catch(() => {}); stoppedCount++; }
    if (ag.taskId && active.has(ag.taskId)) {
      const task = tasks.find(t => t.id === ag.taskId);
      if (task) updateTask(task, { status: 'cancelling' });
      active.get(ag.taskId)?.kill('SIGTERM');
      stoppedCount++;
    }
    if (ag.sessionId) cancelSessionTasks(ag.sessionId, 'Factory run stopped.');
    if (['running', 'asking'].includes(ag.status)) {
      ag.status = 'cancelled';
      ag.liveState = 'history';
      ag.updatedAt = new Date().toISOString();
    }
  }
  for (const del of run.delegations || []) {
    if (del.status === 'running') { del.status = 'cancelled'; del.error = 'Factory run stopped.'; del.finishedAt = new Date().toISOString(); }
  }
  run.status = 'stopped';
  factories.addLog(run.id, { fromNodeId: 'user', fromName: 'You', text: 'Stopped factory run.' });
  factories.saveRuns();
  sessions(true);
  broadcast('factories', { runId: run.id });
  broadcast('sessions', {});
  return { stoppedCount };
}
// Automatically dispatches the next queued follow-up for any session that has become idle.
const drainingSessions = new Set();
async function drainQueue(targetSessionId = '') {
  const ids = targetSessionId ? [targetSessionId] : queue.sessionsWithQueued();
  if (!ids.length) return;
  const list = sessions();
  for (const sid of ids) {
    if (drainingSessions.has(sid)) continue;
    const session = list.find(s => s.id === sid);
    if (!session) continue;
    const busyProcess = [...active.values()].some(child => child.shedSessionId === sid);
    const busyTask = tasks.some(t => t.sessionId === sid && ['running', 'queued', 'cancelling'].includes(t.status));
    if (busyProcess || busyTask || session.liveState === 'working' || session.liveState === 'asking') continue;
    const next = queue.takeNext(sid);
    if (!next) continue;
    drainingSessions.add(sid);
    try {
      const { input:planned, route, cwd, model } = await planTask({
        prompt: next.prompt, mode: next.mode, harness: 'auto', model: next.model || '',
        sessionId: sid, followup: next.followup || 'stay', newSession: false,
        attachments: next.attachments || [], attachmentPaths: [], ...(next.skipPermissions !== undefined ? { skipPermissions: Boolean(next.skipPermissions) } : {}),
      });
      const targetCwd = route.session?.cwd || cwd;
      if (next.mode !== 'plan' && targetCwd) {
        const cp = await captureCheckpoint(targetCwd, { sessionId:sid, label:`Before: ${titleFor(next.prompt)}`, kind:'pre-turn' }).catch(() => null);
        if (cp) checkpoints.add(cp);
      }
      const task = startTask({ ...planned, mode:next.mode }, route, model, cwd);
      if (active.has(task.id)) active.get(task.id).shedSessionId = sid;
      broadcast('queue', { sessionId:sid });
      broadcast('sessions', {});
    } catch (error) {
      queue.requeueFront(next);
      console.error(`Queue dispatch failed for ${sid}: ${error.message}`);
    } finally {
      drainingSessions.delete(sid);
    }
  }
}
function recordPostTurnCheckpoint(task) {
  if (!task || task.mode === 'plan' || task.status !== 'completed' || !task.cwd || task.postCheckpointRecorded) return;
  task.postCheckpointRecorded = true;
  if (task.sessionId) checkpoints.attachSession(task.id, task.sessionId);
  captureCheckpoint(task.cwd, { sessionId:task.sessionId || '', taskId:task.id, label:`After: ${task.title}`, kind:'post-turn' })
    .then(cp => { if (cp) checkpoints.add(cp); })
    .catch(() => {});
}
function parentOf(pid) {
  const result = spawnSync('/bin/ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { encoding:'utf8', timeout:2000 });
  const match = (result.stdout || '').trim().match(/^(\d+)\s+(.+)$/);
  return match ? { ppid:Number(match[1]), command:path.basename(match[2]) } : null;
}
function callerSession(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return null;
  const list = sessions();
  const claudeByPid = new Map([...claudeLiveSessions()].map(([id, info]) => [info.pid, id]));
  const agNames = cliProcessNames('antigravity');
  for (let current = pid, hops = 0; current > 1 && hops < 20; hops++) {
    if (claudeByPid.has(current)) return list.find(s => s.id === `claude:${claudeByPid.get(current)}`) || null;
    const byAgPid = list.find(s => s.harness === 'antigravity' && !s.agAppOnly && s.livePid === current);
    if (byAgPid) return byAgPid;
    const info = parentOf(current);
    if (!info) return null;
    if (info.command === 'codex') {
      const tty = ttyOf(current);
      const session = tty && list.find(s => s.harness === 'codex' && s.tty === tty);
      if (session) return session;
    }
    if (agNames.includes(info.command)) {
      const conv = antigravityConversationForPid(current);
      const byConv = conv && list.find(s => s.id === `antigravity:${conv}` && !s.agAppOnly);
      if (byConv) return byConv;
      const tty = ttyOf(current);
      const byTty = tty && list.find(s => s.harness === 'antigravity' && !s.agAppOnly && s.tty === tty);
      if (byTty) return byTty;
    }
    current = info.ppid;
  }
  return null;
}
async function sendExchange({ kind, from, to, message, prompt, agentPrompt, target, depth = 0 }) {
  const { input, route, cwd, model } = await planTask({ prompt, agentPrompt, sessionId:target.id, followup:'stay', harness:'auto', model:'', newSession:false });
  const task = startTask({ ...input, agentPrompt }, route, model, cwd);
  Object.assign(task, { exchangeKind:kind }); saveTasks();
  const exchange = exchanges.add({ id:crypto.randomUUID().slice(0, 8), kind, from:from.id, to:to.id, message, taskId:task.id, depth, status:'sending', createdAt:new Date().toISOString() });
  task.exchangeId = exchange.id; saveTasks();
  broadcast('exchanges', {});
  return { exchange, task };
}
const sessionState = s => s.liveState === 'working' ? 'working' : s.liveState === 'asking' ? 'waiting for its person to answer a question' : 'open, idle';
async function agentRoute(req, res, pathname) {
  if (pathname === '/api/agent/sessions' && req.method === 'POST') {
    const input = await body(req);
    const me = callerSession(Number(input.pid));
    const list = sessions(true).filter(canTalk);
    return send(res, 200, { sessions:list.map(s => ({ id:s.id, you:s.id === me?.id, label:label[s.harness] || s.harness, project:projectLabel(s.cwd), title:s.title, state:sessionState(s) })) });
  }
  if (pathname === '/api/agent/ask' && req.method === 'POST') {
    const input = await body(req, PROMPT_BODY);
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (!message) return send(res, 400, { error:'Say what to send.' });
    const list = sessions(true);
    const from = callerSession(Number(input.pid));
    // "<device>:<session id>": a session on another device of the tailnet.
    if (mesh.splitDevice(input.to).device) {
      if (!from) return send(res, 409, { error:refusal({ from }) });
      const forwarded = await mesh.forwardAsk({ from, to:input.to, message, depth:depthFor(from.id, exchanges.open()) }).catch(error => ({ error }));
      if (forwarded?.error) return send(res, forwarded.error.status || 400, { error:forwarded.error.message });
      if (forwarded) return send(res, 201, { exchange:forwarded });
      input.to = mesh.splitDevice(input.to).id;
    }
    const to = list.find(s => s.id === input.to);
    const open = exchanges.open();
    const why = refusal({ from, to, open, recent:from ? exchanges.sentWithin(from.id, 3600000) : 0 }) || (canTalk(to) ? '' : 'Only Claude, Codex and Antigravity CLI sessions can take messages for now.');
    if (why) return send(res, 409, { error:why });
    const { exchange } = await sendExchange({ kind:'ask', from, to, message, prompt:`↔ From ${label[from.harness] || from.harness} · ${projectLabel(from.cwd)}: ${message}`, agentPrompt:messagePrompt(from, message, shedCli), target:to, depth:depthFor(from.id, open) });
    return send(res, 201, { exchange:{ id:exchange.id, toLabel:describe(to) } });
  }
  const match = pathname.match(/^\/api\/agent\/exchanges\/([\w:-]{1,110})$/);
  if (match && match[1].includes(':') && req.method === 'GET') {
    try { const remote = await mesh.forwardExchange(match[1]); if (remote) return send(res, 200, remote); match[1] = mesh.splitDevice(match[1]).id; }
    catch (error) { return send(res, error.status || 400, { error:error.message }); }
  }
  if (match && req.method === 'GET') {
    refreshQueuedTasks(); syncExchanges();
    const exchange = exchanges.get(match[1]);
    if (!exchange) return send(res, 404, { error:'There is no exchange with that id.' });
    const to = sessions().find(s => s.id === exchange.to);
    return send(res, 200, { exchange:{ id:exchange.id, status:exchange.status, reply:exchange.reply || '', error:exchange.error || '', toLabel:to ? describe(to) : 'the other session' } });
  }
  if (['/api/agent/devices', '/api/agent/remote-sessions', '/api/agent/run', '/api/agent/transfer', '/api/agent/files', '/api/agent/pipes'].includes(pathname) && req.method === 'POST') {
    const input = await body(req, PROMPT_BODY);
    return mesh.agentRoute(req, res, pathname, input, send, callerSession(Number(input.pid)));
  }
  // Software Factory agent CLI endpoints (`shed factory ...`)
  if (pathname === '/api/agent/factory/team' && req.method === 'POST') {
    const input = await body(req);
    refreshQueuedTasks(); syncFactories();
    const run = factories.getRun(String(input.runId || ''));
    if (!run) return send(res, 404, { error:'Factory run not found.' });
    return send(res, 200, { run:{ ...runSummary(run), storageDir:run.storageDir, runStorageDir:run.runStorageDir } });
  }
  if (pathname === '/api/agent/factory/delegate' && req.method === 'POST') {
    const input = await body(req, PROMPT_BODY);
    refreshQueuedTasks(); syncFactories();
    const run = factories.getRun(String(input.runId || ''));
    if (!run) return send(res, 404, { error:'Factory run not found.' });
    try {
      const { delegation } = await delegateFactoryAgent(run, { to:input.to, message:input.message, from:input.from, pid:input.pid });
      return send(res, 201, { delegation });
    } catch (error) {
      return send(res, error.status || 400, { error:error.message });
    }
  }
  const facDelOne = pathname.match(/^\/api\/agent\/factory\/delegations\/([\w-]+)\/([\w-]+)$/);
  if (facDelOne && req.method === 'GET') {
    refreshQueuedTasks(); syncFactories();
    const run = factories.getRun(facDelOne[1]);
    if (!run) return send(res, 404, { error:'Factory run not found.' });
    const delegation = (run.delegations || []).find(d => d.id === facDelOne[2]);
    if (!delegation) return send(res, 404, { error:'Delegation not found.' });
    return send(res, 200, { delegation });
  }
  const facDelAll = pathname.match(/^\/api\/agent\/factory\/delegations\/([\w-]+)$/);
  if (facDelAll && req.method === 'GET') {
    refreshQueuedTasks(); syncFactories();
    const run = factories.getRun(facDelAll[1]);
    if (!run) return send(res, 404, { error:'Factory run not found.' });
    return send(res, 200, { delegations:(run.delegations || []).slice(0, 50) });
  }
  if (pathname === '/api/agent/factory/log' && req.method === 'POST') {
    const input = await body(req);
    const run = factories.getRun(String(input.runId || ''));
    if (!run) return send(res, 404, { error:'Factory run not found.' });
    let sender = input.from ? findFactoryAgent(run, input.from) : null;
    if (!sender && input.pid) {
      const caller = callerSession(Number(input.pid));
      const matched = caller && Object.values(run.agents || {}).find(a => a.sessionId === caller.id);
      if (matched) sender = run.nodes.find(n => n.id === matched.nodeId) || null;
    }
    if (!sender) sender = run.nodes.find(n => n.id === run.orchestratorNodeId) || null;
    const entry = factories.addLog(run.id, { fromNodeId:sender?.id || '', fromName:sender?.name || 'Orchestrator', text:input.message });
    if (!entry) return send(res, 400, { error:'Provide a log message.' });
    broadcast('factories', { runId:run.id });
    return send(res, 201, { entry });
  }
  if (pathname === '/api/agent/factory/storage' && req.method === 'POST') {
    const input = await body(req);
    const run = factories.getRun(String(input.runId || ''));
    if (!run) return send(res, 404, { error:'Factory run not found.' });
    const shared = factories.listStorage(run.factoryId) || { dir:run.storageDir, files:[] };
    const runSt = factories.listStorage(run.factoryId, run.id) || { dir:run.runStorageDir, files:[] };
    return send(res, 200, { storageDir:shared.dir, runStorageDir:runSt.dir, sharedFiles:shared.files, runFiles:runSt.files });
  }
  return send(res, 404, { error:'Unknown command.' });
}
// Shed on the other devices of your tailnet (server/mesh-api.js).
const meshSettings = meshStore(dataDir);
const endOwnLocal = async session => {
  const target = endTarget(session);
  if (!target) return { ok:true, ended:false };
  const result = await endAgent(target);
  cancelSessionTasks(session.id, 'Ended from another device.');
  sessions(true); broadcast('sessions', {});
  if (!result.stopped) throw new Error('close its Terminal window on the Mac.');
  return { ok:true, ended:true };
};
const canEndSession = session => Boolean(session && session.liveState !== 'history' && (session.tty || ['claude', 'codex'].includes(session.harness) || tasks.some(t => t.sessionId === session.id && active.has(t.id))));
const mesh = createMesh({
  store:meshSettings, label, shedCli, talkers:TALKERS, exchanges,
  sessions, publicSession, canEnd:canEndSession, sessionMessages, endSession:endOwnLocal, createTask, sendExchange, refreshQueuedTasks, syncExchanges, broadcast,
  readSessionTerminal:readLocalSessionTerminal, writeSessionTerminal:writeLocalSessionTerminal,
  task:id => tasks.find(t => t.id === id), publicTask, markTask:(id, patch) => { const t = tasks.find(x => x.id === id); if (t) updateTask(t, patch); },
  cancelTask,
  readyHarnesses:() => Object.entries(harnessHealth() || {}).filter(([name, h]) => h.state === 'ready' && available[name]).map(([name]) => name),
});
// Factory agents that run on another device (server/factory-remote.js).
const remoteAgents = factoryRemote({ mesh, tasks:() => tasks, save:saveTasks, onChange:task => { if (task.factoryRunId) syncFactories(); } });
setInterval(() => remoteAgents.poll().catch(error => console.error(`Remote agents: ${error.message}`)), 4000).unref();
const moves = deviceSwitch({
  mesh, sessions:() => sessions(true), roots:() => meshSettings.roots(),
  endOwn:endOwnLocal,
});
function transcriptSize(file) { try { return fs.statSync(file).size; } catch { return 0; } }
function titleFor(prompt) { return prompt.replace(/\s+/g, ' ').trim().slice(0, 90); }
function updateTask(task, patch) { Object.assign(task, patch); saveTasks(); }

function queueCodexTask(task, session) {
  Object.assign(task, { status:'queued', delivery:'queue', transcriptFile:session.file, model:'', modelReason:'The open Codex session keeps its current model.', modelSource:'session', error:'', output:'Waiting for the open Codex session to accept this message.', updatedAt:new Date().toISOString() });
  saveTasks();
  const child = spawn('codex', ['queue', '--thread', session.nativeId, '--message', task.agentPrompt || task.prompt], { cwd:task.cwd, env:{ ...process.env, NO_COLOR:'1' }, stdio:['ignore', 'pipe', 'pipe'] });
  active.set(task.id, child);
  let result = '';
  child.stdout.on('data', chunk => { result += chunk.toString(); });
  child.stderr.on('data', chunk => { task.error = (task.error + chunk.toString()).slice(-12000); saveTasks(); });
  child.on('error', error => { updateTask(task, { status:'failed', error:error.message, updatedAt:new Date().toISOString() }); active.delete(task.id); });
  child.on('close', code => {
    active.delete(task.id);
    if (task.status === 'failed') return;
    if (code !== 0) updateTask(task, { status:'failed', error:task.error || result.trim() || 'Codex could not queue this message.', updatedAt:new Date().toISOString() });
    else {
      if (task.status === 'queued') task.output = result.trim() || 'Queued for this Codex session.';
      task.error = '';
      saveTasks();
      refreshQueuedTasks();
    }
  });
}

// Sign-in runs each CLI's own login flow in a Terminal window on the Mac; the drawer mirrors it so it can be followed from a phone.
const CONTROL_KEYS = ['\u0003', '\u001b[Z', '1', '2', '3', 'y', 'n', ''];
const loginCommands = { codex:['codex', 'login'], claude:['claude', 'auth', 'login'], gemini:['gemini'], opencode:['opencode', 'auth', 'login'], pi:['pi'], antigravity:['agy'] };
const loginTerminals = new Map();
// What a chat needs to answer an agent: its question, or the end of the screen when it waits on something Shed can't read.
function questionReading(text, harness) {
  const question = readQuestion(text.split('\n').slice(-QUESTION_LINES).join('\n'));
  const waiting = !question && parseTerminalScreen(text.split('\n').slice(-18).join('\n'), harness).asking;
  return { question, ...(waiting ? { tail:text.split('\n').map(line => line.trim()).filter(line => line && !/^[─━╌▔]+$/.test(line)).slice(-6).join('\n') } : {}) };
}
// A terminal reading: the screen text and the question on it. `?ask=1` leaves the text out, for the chat's frequent checks.
const terminalReading = (req, tty, text, harness) => ({ tty, terminalKind:'tty', interactive:true, canStop:true, ...(new URL(req.url, 'http://x').searchParams.get('ask') ? {} : { text }), ...questionReading(text, harness) });
async function readLocalSessionTerminal(session, { askOnly = false } = {}) {
  if (!session?.tty) throw Object.assign(new Error('This session is not open in a Terminal tab.'), { status:404 });
  const text = await readTerminalAsync(session.tty);
  if (text === null) throw Object.assign(new Error('That Terminal tab is no longer open.'), { status:404 });
  return { tty:session.tty, terminalKind:'tty', interactive:true, canStop:true, ...(askOnly ? {} : { text }), ...questionReading(text, session.harness) };
}
async function writeLocalSessionTerminal(session, input) {
  if (!session?.tty) throw Object.assign(new Error('This session is not open in a Terminal tab.'), { status:404 });
  if (!agentInForeground(session.tty, cliProcessNames(session.harness))) {
    return { status:409, value:{ error:`${session.harness} is no longer running in that Terminal tab.` } };
  }
  if (input.key !== undefined || input.option !== undefined) {
    const result = input.key !== undefined ? await answerQuestion(session.tty, input, { agent:cliProcessNames(session.harness) }) : await chooseOption(session.tty, input);
    if (result.status === 200) sessions(true);
    return { status:result.status, value:{ ...(result.error ? { error:result.error } : { ok:true }), question:result.question ?? null } };
  }
  if (!CONTROL_KEYS.includes(input.text)) {
    return { status:400, value:{ error:'Only the terminal control keys can be sent here. Send messages from the message box.' } };
  }
  await typeIntoTerminalAsync(session.tty, input.text);
  return { status:200, value:{ ok:true } };
}
// Types an answer or an option from the chat; null when the request is something else (a control key).
async function answerTerminal(res, tty, input, agent) {
  if (input.key === undefined && input.option === undefined) return false;
  const result = input.key !== undefined ? await answerQuestion(tty, input, { agent }) : await chooseOption(tty, input);
  if (result.status === 200) sessions(true);
  send(res, result.status, { ...(result.error ? { error:result.error } : { ok:true }), question:result.question ?? null });
  return true;
}
// Choosing an option: the screen is read again and the option must still be there with the same text, so a tap made
// while the question changed cannot land on something else. The pointer moves with arrow keys, then Return chooses.
async function chooseOption(tty, input) {
  const index = Number(input.option);
  const menu = parseMenu(((await readTerminalAsync(tty, 40)) || '').split('\n').slice(-40).join('\n'));
  if (!menu || !Number.isInteger(index) || menu.options[index] !== input.label) return { status:409, error:'The question on the Mac has changed. Look at the terminal again, then choose.' };
  await typeIntoTerminalAsync(tty, keysToChoose(menu, index));
  return { status:200 };
}

// Claude, Codex and Antigravity run in a visible Terminal: typed into the tab that already holds the session, or a new window that resumes it.
// The request returns as soon as the task exists; typing into Terminal (about a second of AppleScript and a pause)
// runs in the background, so sending feels instant and the server keeps answering other requests meanwhile.
function startTerminalTask(task, route, modelDecision, cwd, agentPrompt, skipPermissions) {
  Object.assign(task, { delivery:'terminal', agentPrompt, starting:true, output:'Sending to the terminal…' });
  saveTasks();
  deliverToTerminal(task, route, modelDecision, cwd, agentPrompt, skipPermissions).finally(() => { delete task.starting; saveTasks(); });
}
async function deliverToTerminal(task, route, modelDecision, cwd, agentPrompt, skipPermissions) {
  const session = route.session;
  const harnessName = label[task.harness] || task.harness;
  const procNames = cliProcessNames(task.harness);
  try {
    // Only type into a session's window while the agent is still running there; otherwise resume it in a new window.
    if (session?.tty && agentInForeground(session.tty, procNames)) {
      Object.assign(task, { tty:session.tty });
      // Never type a message while the agent shows a question: the Return would pick whatever option is highlighted
      // (for example "No, exit" on a folder-trust question).
      const fullScreen = await readTerminalAsync(session.tty, QUESTION_LINES) || '', liveScreen = fullScreen.split('\n').slice(-18).join('\n');
      const screenParsed = parseTerminalScreen(liveScreen, task.harness);
      const isAsking = Boolean(readQuestion(fullScreen)) || (task.harness === 'antigravity'
        ? screenParsed.asking
        : screenParsed.asking || Boolean(parseMenu(liveScreen)) || (!footerMode(liveScreen) && /Terms of Service|Choose your color scheme|trust this folder/i.test(liveScreen)));
      if (isAsking) throw new Error(`${harnessName} is waiting for your answer. Answer its question in this chat, then send your message again.`);
      // A model picked in the drawer: Claude switches with /model first, and the message follows once it's done.
      if (task.harness === 'claude' && modelDecision.source === 'selected' && terminalModel(modelDecision.model)) {
        await typeIntoTerminalAsync(session.tty, `/model ${modelDecision.model}`, { prompt:true, agent:'claude' });
        await new Promise(resolve => setTimeout(resolve, 1500));
        const afterModel = await readTerminalAsync(session.tty, 14) || '';
        const modelParsed = parseTerminalScreen(afterModel, 'claude');
        if (modelParsed.asking || Boolean(parseMenu(afterModel))) throw new Error(`Claude asked something after /model ${modelDecision.model}. Answer it in this chat, then send your message again.`);
      }
      // Where the transcript ends now: Shed looks for the message (and the reply) from here on.
      const transcriptFile = session.file || (task.harness === 'antigravity' ? antigravityCliTranscriptPath(session.nativeId) : '');
      task.transcriptOffset = transcriptSize(transcriptFile);
      await typeIntoTerminalAsync(session.tty, agentPrompt, { prompt:true, agent:procNames });
      Object.assign(task, { tty:session.tty, transcriptFile, [task.harness === 'claude' ? 'claudeSessionId' : 'nativeSessionId']:session.nativeId, permissions:'terminal', output:`Typed into the open Terminal tab. Waiting for ${harnessName} to pick it up.` });
    } else if (task.harness === 'codex') {
      const promptDir = path.join(dataDir, 'prompts');
      fs.mkdirSync(promptDir, { recursive:true, mode:0o700 });
      const promptFile = path.join(promptDir, `${task.id}.txt`);
      fs.writeFileSync(promptFile, agentPrompt, { mode:0o600 });
      // --no-alt-screen keeps Codex's output in Terminal's scrollback, which is what the drawer's terminal view reads.
      const argv = ['codex', ...(session ? ['resume', session.nativeId] : []), '--no-alt-screen', ...(modelDecision.model ? ['--model', modelDecision.model] : []), ...(skipPermissions ? ['--dangerously-bypass-approvals-and-sandbox'] : []), '--'];
      trustShedWorkspace(task.harness, cwd);
      const tty = await openTerminalAsync(cwd, argv, promptFile);
      Object.assign(task, { tty, permissions:skipPermissions ? 'skip' : 'default', ...(session ? { transcriptFile:session.file, nativeSessionId:session.nativeId } : {}), output:`Opened a new Terminal window on the Mac (${tty.replace('/dev/', '')}).${skipPermissions ? '' : ' Codex will ask there before running commands; answer in this chat.'}` });
    } else if (task.harness === 'antigravity') {
      const promptDir = path.join(dataDir, 'prompts');
      fs.mkdirSync(promptDir, { recursive:true, mode:0o700 });
      const promptFile = path.join(promptDir, `${task.id}.txt`);
      fs.writeFileSync(promptFile, agentPrompt, { mode:0o600 });
      const transcriptFile = session ? session.file || antigravityCliTranscriptPath(session.nativeId) : '';
      if (session) task.transcriptOffset = transcriptSize(transcriptFile);
      // altScreenMode:"never" keeps Antigravity's TUI in Terminal's scrollback for Shed's Terminal view, and -i keeps the session open after responding.
      const argv = ['agy', ...(session ? ['--conversation', session.nativeId] : []), '--settings', '{"altScreenMode":"never"}', ...(modelDecision.model ? ['--model', modelDecision.model] : []), ...(skipPermissions ? ['--dangerously-skip-permissions'] : []), '-i'];
      trustShedWorkspace(task.harness, cwd);
      const tty = await openTerminalAsync(cwd, argv, promptFile);
      Object.assign(task, { tty, permissions:skipPermissions ? 'skip' : 'default', ...(session ? { transcriptFile, nativeSessionId:session.nativeId } : {}), output:`Opened a new Terminal window on the Mac (${tty.replace('/dev/', '')}).${skipPermissions ? '' : ' Antigravity will ask there before running commands; answer in this chat.'}` });
    } else {
      const promptDir = path.join(dataDir, 'prompts');
      fs.mkdirSync(promptDir, { recursive:true, mode:0o700 });
      const promptFile = path.join(promptDir, `${task.id}.txt`);
      fs.writeFileSync(promptFile, agentPrompt, { mode:0o600 });
      if (session) task.transcriptOffset = transcriptSize(session.file);
      const argv = ['claude', ...(session ? ['--resume', session.nativeId] : []), ...(modelDecision.model ? ['--model', modelDecision.model] : []), ...(skipPermissions ? ['--dangerously-skip-permissions'] : ['--allow-dangerously-skip-permissions']), '--'];
      trustShedWorkspace(task.harness, cwd);
      const tty = await openTerminalAsync(cwd, argv, promptFile);
      Object.assign(task, { tty, permissions:skipPermissions ? 'skip' : 'default', output:`Opened a new Terminal window on the Mac (${tty.replace('/dev/', '')}).${skipPermissions ? '' : ' Claude will ask there before using tools; answer in this chat.'}` });
    }
    task.updatedAt = new Date().toISOString();
    saveTasks();
  } catch (error) {
    updateTask(task, { status:'failed', error:error.message, updatedAt:new Date().toISOString() });
  }
}

// Pi is missing on purpose: it never asks for permission.
const SKIPPABLE_HARNESSES = ['antigravity', 'claude', 'codex', 'gemini', 'opencode'];
function defaultSkipPrefs(saved = {}) {
  const out = {};
  for (const h of SKIPPABLE_HARNESSES) out[h] = Boolean(saved && saved[h]);
  return out;
}

function startTask(input, route, modelDecision, requestedCwd = '') {
  const mode = input.mode === 'plan' ? 'plan' : 'build';
  let agentPrompt = (input.agentPrompt || input.prompt).trim();
  if (mode === 'plan' && !input.agentPrompt) agentPrompt = planModePrompt(agentPrompt);
  const harness = route.session?.harness || route.harness;
  if (!available[harness]) throw new Error(`${harness} CLI is not installed on this desktop.`);
  if (harness === 'gemini' && route.session && !route.session.cwd && !requestedCwd) throw new Error('This Gemini record does not include its original project path, so it cannot be resumed safely.');
  const skip = input.skipPermissions === true || (input.skipPermissions !== false && Boolean(defaultSkipPrefs(settings.defaultSkip)[harness]));
  const cwd = route.session?.cwd && fs.existsSync(route.session.cwd) ? route.session.cwd :
    requestedCwd && fs.existsSync(requestedCwd) && fs.statSync(requestedCwd).isDirectory() ? requestedCwd : root;
  // Attached files move into the project, and the agent is told where they are.
  const attachments = [...(input.attachmentPaths || []), ...uploads.place(input.attachments || [], cwd === root ? '' : cwd)];
  const longPrompt = agentPrompt.length > MAX_INLINE_PROMPT;
  agentPrompt = inlinePrompt(agentPrompt, cwd === root ? '' : cwd, dataDir) + attachmentNote(attachments);
  const task = {
    id: crypto.randomUUID(), prompt: input.prompt.trim(), title: titleFor(input.prompt), mode,
    status: 'running', harness, sessionId: route.session?.id || null,
    handoffFrom: route.handoffFrom || null,
    routeReason: route.reason, routeSource: route.source || 'local', routeFallbackReason:route.fallbackReason || '',
    model:modelDecision.model, modelReason:modelDecision.reason, modelSource:modelDecision.source, modelFallbackReason:modelDecision.fallbackReason || '', cwd, output: '', error: '',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    ...(attachments.length ? { attachments } : {}), ...(attachments.length || longPrompt || agentPrompt !== input.prompt.trim() ? { agentPrompt } : {}),
  };
  tasks.unshift(task); saveTasks();
  // Codex open in the desktop app (no terminal) takes queued messages; everything else runs in a visible Terminal.
  if (harness === 'codex' && route.session && !route.session.tty && route.session.liveState !== 'history') {
    queueCodexTask(task, route.session);
    return task;
  }
  if ((harness === 'claude' && process.env.SHED_HEADLESS_CLAUDE !== '1') || (harness === 'codex' && process.env.SHED_HEADLESS_CODEX !== '1') || (harness === 'antigravity' && process.env.SHED_HEADLESS_ANTIGRAVITY !== '1')) {
    startTerminalTask(task, route, modelDecision, cwd, agentPrompt, skip);
    return task;
  }
  let command = cliCommand(harness);
  const modelArgs = modelDecision.model ? ['--model', modelDecision.model] : [];
  function buildArgs(resumeSession, promptText) {
    if (harness === 'codex') return resumeSession ? ['exec', 'resume', '--json', '--skip-git-repo-check', ...modelArgs, ...(skip ? ['--dangerously-bypass-approvals-and-sandbox'] : []), resumeSession.nativeId, '-'] : ['exec', '--json', '--skip-git-repo-check', ...modelArgs, ...(skip ? ['--dangerously-bypass-approvals-and-sandbox'] : []), '-C', cwd, '-'];
    if (harness === 'claude') return ['-p', '--output-format', 'stream-json', '--verbose', ...(mode === 'plan' ? ['--permission-mode', 'plan'] : []), ...modelArgs, ...(skip ? ['--dangerously-skip-permissions'] : []), ...(resumeSession ? ['--resume', resumeSession.nativeId] : []), '--', promptText];
    if (harness === 'gemini') return ['-p', promptText, '-o', 'stream-json', ...modelArgs, ...(skip ? ['--yolo'] : []), ...(resumeSession ? ['--resume', resumeSession.nativeId] : [])];
    if (harness === 'pi') return ['-p', '--mode', 'json', ...modelArgs, ...(resumeSession ? ['--session', resumeSession.file] : []), '--', promptText];
    if (harness === 'antigravity') {
      trustShedWorkspace('antigravity', cwd);
      return ['-p', promptText, '--output-format', 'stream-json', ...modelArgs, ...(resumeSession ? ['--conversation', resumeSession.nativeId] : []), ...(skip ? ['--dangerously-skip-permissions'] : [])];
    }
    return ['run', '--format', 'json', ...modelArgs, ...(skip ? ['--auto'] : []), ...(resumeSession ? ['--session', resumeSession.nativeId] : []), '--', promptText];
  }
  function launch(resumeSession, promptText, retried = false) {
    const args = buildArgs(resumeSession, promptText);
    const child = spawn(command, args, { cwd, env: { ...process.env, NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
    active.set(task.id, child);
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    if (harness === 'codex') child.stdin.end(promptText); else child.stdin.end();
    let pending = '';
    let agStreamed = '';
    let agResultStatus = '';
    function acceptLine(line) {
      let item;
      try { item = JSON.parse(line); } catch { if (line.trim()) task.output += line + '\n'; return; }
      if (harness === 'antigravity') {
        const cid = item.conversation_id || item.step_update?.conversation_id || item.result?.conversation_id;
        if (cid && !task.sessionId) task.sessionId = `antigravity:${cid}`;
        if (item.event === 'step_update' && item.step_update?.text_delta) {
          agStreamed += item.step_update.text_delta;
          task.output = agStreamed.slice(-120000);
        } else if (item.event === 'result' && item.result) {
          agResultStatus = String(item.result.status || '');
          if (item.result.response) task.output = String(item.result.response).slice(-120000);
          if (item.result.error) task.error = (task.error + item.result.error + '\n').slice(-12000);
          else if (agResultStatus && agResultStatus !== 'SUCCESS' && !task.error) task.error = `Antigravity ended with status ${agResultStatus}.\n`;
        } else if (!item.event) {
          if (item.status) agResultStatus = String(item.status);
          if (item.response) task.output = String(item.response).slice(-120000);
          if (item.error) task.error = (task.error + item.error + '\n').slice(-12000);
        }
        task.updatedAt = new Date().toISOString();
        return;
      }
      if (item.type === 'thread.started' && item.thread_id) task.sessionId = `codex:${item.thread_id}`;
      if (item.session_id && !task.sessionId) task.sessionId = `${harness}:${item.session_id}`;
      if (item.sessionID && !task.sessionId) task.sessionId = `${harness}:${item.sessionID}`;
      const message = item.type === 'item.completed' && item.item?.type === 'agent_message' ? item.item.text :
        item.type === 'message' && (item.role === 'assistant' || item.message?.role === 'assistant') ? (item.content || item.message?.content) :
        item.type === 'result' ? (item.result || item.content) :
        item.type === 'message_end' && item.message?.role === 'assistant' ? item.message.content?.map?.(part => part.text || '').join(' ') :
        item.type === 'text' ? item.part?.text : null;
      if (message) task.output += (typeof message === 'string' ? message : JSON.stringify(message)) + '\n\n';
      if (item.type === 'error') task.error += (item.message || JSON.stringify(item)) + '\n';
      task.output = task.output.slice(-120000);
      task.updatedAt = new Date().toISOString();
    }
    child.stdout.on('data', chunk => {
      pending += chunk.toString();
      const lines = pending.split('\n'); pending = lines.pop() || '';
      for (const line of lines) acceptLine(line);
      saveTasks();
    });
    child.stderr.on('data', chunk => {
      task.error = (task.error + chunk.toString()).slice(-12000);
      task.updatedAt = new Date().toISOString();
      saveTasks();
    });
    child.on('error', err => { updateTask(task, { status: 'failed', error: err.message, updatedAt: new Date().toISOString() }); active.delete(task.id); });
    child.on('close', code => {
      if (pending.trim()) acceptLine(pending);
      if (harness === 'codex' && resumeSession && task.status !== 'cancelling' && code !== 0 && /already has an active writer|thread-store conflict/i.test(task.error)) {
        active.delete(task.id);
        queueCodexTask(task, resumeSession);
        return;
      }
      if (harness === 'antigravity' && resumeSession && !retried && task.status !== 'cancelling' && code !== 0 && /trajectory not found/i.test(task.error)) {
        active.delete(task.id);
        updateTask(task, { sessionId:null, handoffFrom:resumeSession.id, routeReason:'Continuing this Antigravity conversation in a new CLI session with its recent context', output:'', error:'', updatedAt:new Date().toISOString() });
        launch(null, inlinePrompt(handoffPrompt(resumeSession, input.prompt), cwd, dataDir) + attachmentNote(attachments), true);
        return;
      }
      const agFailed = harness === 'antigravity' && ['ERROR', 'INVALID'].includes(agResultStatus);
      updateTask(task, { status: ['cancelling', 'cancelled'].includes(task.status) ? 'cancelled' : code === 0 && !agFailed ? 'completed' : 'failed', exitCode: code, updatedAt: new Date().toISOString() });
      active.delete(task.id); sessions(true);
      if (task.factoryRunId) syncFactories();
      recordPostTurnCheckpoint(task);
      if (task.sessionId) drainQueue(task.sessionId).catch(() => {});
    });
  }
  launch(route.session, agentPrompt);
  return task;
}

async function cancelTask(id) {
  const task = tasks.find(t => t.id === id), child = active.get(id);
  if (task && child) { updateTask(task, { status:'cancelling' }); child.kill('SIGTERM'); return { status:200, value:{ task:publicTask(task) } }; }
  if (task?.delivery === 'remote' && task.status === 'running') { await remoteAgents.cancel(task); return { status:200, value:{ task:publicTask(task) } }; }
  if (task?.delivery === 'queue' && ['queued', 'running'].includes(task.status)) {
    const thread = task.sessionId?.startsWith('codex:') ? task.sessionId.slice('codex:'.length) : '';
    if (thread) await interruptCodexThread(thread).catch(() => {});
    updateTask(task, { status:'cancelled', error:'Cancelled from Shed.', updatedAt:new Date().toISOString() });
    return { status:200, value:{ task:publicTask(task) } };
  }
  // A task running in a Terminal window: end the agent in that window.
  if (task?.delivery === 'terminal' && task.tty && ['running', 'cancelling'].includes(task.status)) {
    const command = cliProcessNames(task.harness);
    const pid = pidOnTty(task.tty, command);
    const thread = task.harness === 'codex' && task.sessionId?.startsWith('codex:') ? task.sessionId.slice('codex:'.length) : '';
    const result = pid ? await endAgent({ pid, command, codexThread:thread }) : { stopped:true };
    if (!result.stopped) return { status:409, value:{ error:`${label[task.harness] || task.harness} did not stop. Close its Terminal window on the Mac.` } };
    updateTask(task, { status:'cancelled', error:'Cancelled from Shed.', updatedAt:new Date().toISOString() });
    if (task.sessionId) cancelSessionTasks(task.sessionId, 'Session ended from Shed.');
    sessions(true); broadcast('sessions', {});
    return { status:200, value:{ task:publicTask(task) } };
  }
  return { status:404, value:{ error:'Running task not found.' } };
}

// Who is asking and what this Mac offers: the first thing the app reads.
// Starts a new session or a follow-up: from this device's pages (/api/tasks) or from another device of the tailnet (mesh).
async function createTask(input) {
  const attachmentIds = Array.isArray(input.attachments) ? input.attachments.filter(id => typeof id === 'string' && UPLOAD_ID.test(id)).slice(0, 10) : [];
  input = { ...input, attachments:attachmentIds, attachmentPaths:[] };
  if (attachmentIds.length && typeof input.prompt === 'string' && !input.prompt.trim()) input.prompt = attachmentIds.length > 1 ? 'Take a look at these files.' : 'Take a look at this file.';
  if (typeof input.prompt !== 'string' || !input.prompt.trim()) return { status:400, value:{ error: 'Write a message first.' } };
  let { input:planned, route, cwd, model } = await planTask(input);
  input = planned;
  // A new session in a git project gets an isolated branch worktree under ~/.shed/worktrees (hidden from ~/Shed Workspaces and project pickers).
  const wantBranch = input.ownBranch !== undefined ? Boolean(input.ownBranch) : settings.ownBranch !== false;
  const ownBranch = !route.session && !route.handoffFrom && cwd && wantBranch ? await sessionWorktree(cwd, input.prompt) : null;
  if (ownBranch) cwd = ownBranch.path;
  if (route.session?.liveState === 'working' && !['codex', 'claude'].includes(route.session.harness) && !(route.session.harness === 'antigravity' && route.session.tty)) {
    if (input.queueIfBusy) {
      const item = queue.enqueue({ sessionId:route.session.id, prompt:input.prompt, mode:input.mode, model:input.model, followup:input.followup, attachments:attachmentIds, ...(input.skipPermissions !== undefined ? { skipPermissions:Boolean(input.skipPermissions) } : {}) });
      broadcast('queue', { sessionId:route.session.id });
      return { status:202, value:{ queued:true, item:queueSummary(item), items:queue.forSession(route.session.id).map(queueSummary) } };
    }
    return { status:409, value:{ error: 'This desktop session is still working. Wait for it to finish before sending a follow-up.' } };
  }
  if (route.session && [...active.values()].some(child => child.shedSessionId === route.session.id)) {
    if (input.queueIfBusy) {
      const item = queue.enqueue({ sessionId:route.session.id, prompt:input.prompt, mode:input.mode, model:input.model, followup:input.followup, attachments:attachmentIds, ...(input.skipPermissions !== undefined ? { skipPermissions:Boolean(input.skipPermissions) } : {}) });
      broadcast('queue', { sessionId:route.session.id });
      return { status:202, value:{ queued:true, item:queueSummary(item), items:queue.forSession(route.session.id).map(queueSummary) } };
    }
    return { status:409, value:{ error: 'This session is already running a task.' } };
  }
  // Capture an automatic hidden Git checkpoint before a Build-mode turn so the user can rewind in one tap.
  let preCheckpoint = null;
  const targetCwd = route.session?.cwd || cwd;
  if (input.mode !== 'plan' && targetCwd && !ownBranch) {
    preCheckpoint = await captureCheckpoint(targetCwd, { sessionId:route.session?.id || '', label:`Before: ${titleFor(input.prompt)}`, kind:'pre-turn' }).catch(() => null);
  }
  const task = startTask(input, route, model, cwd);
  if (preCheckpoint) { preCheckpoint.taskId = task.id; checkpoints.add(preCheckpoint); task.preCheckpointId = preCheckpoint.id; saveTasks(); }
  if (ownBranch) { Object.assign(task, { branch:ownBranch.branch, project:ownBranch.project }); saveTasks(); }
  if (route.session && active.has(task.id)) active.get(task.id).shedSessionId = route.session.id;
  return { status:201, value:{ task } };
}
function meInfo(req) {
  const status = remoteStatus();
  return { ok:true, local:isLocalRequest(req), lanEnabled, pendingDevices:isLocalRequest(req) ? devices().filter(d => d.status === 'pending' && Date.now() - Date.parse(d.createdAt) < 86400000).map(d => publicDevice(d)) : [], phoneConnectedAt:settings.phoneConnectedAt || null, available, hostname:os.hostname(), phoneUrl:lanEnabled ? `http://${lanAddress()}:${port}` : '', remoteUrl:status.url, remote:status, defaultSkip:defaultSkipPrefs(settings.defaultSkip), ownBranch:settings.ownBranch !== false };
}
// Static files are kept in memory with an ETag and ready-compressed copies (rebuilt when a file changes on disk), so a
// phone that already has the app gets a 304 with no body, and one that doesn't gets a small download.
const staticCache = new Map();
function staticEntry(file) {
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  if (!stat.isFile()) return null;
  const hit = staticCache.get(file);
  if (hit && hit.mtime === stat.mtimeMs && hit.size === stat.size) return hit;
  let data = fs.readFileSync(file);
  const text = /\.(html|css|js|svg|webmanifest|json)$/.test(file);
  // The page says which version of Shed it is, so a copy cached on the phone knows when it is out of date.
  if (file === path.join(publicDir, 'index.html')) data = Buffer.from(data.toString('utf8').replace('<head>', `<head><meta name="shed-version" content="${appVersion}">`));
  const entry = { mtime:stat.mtimeMs, size:stat.size, data, etag:`"${crypto.createHash('sha1').update(data).digest('base64url').slice(0, 20)}"`,
    br:text ? zlib.brotliCompressSync(data, { params:{ [zlib.constants.BROTLI_PARAM_QUALITY]:11 } }) : null, gzip:text ? zlib.gzipSync(data, { level:9 }) : null };
  staticCache.set(file, entry);
  return entry;
}
function serveStatic(req, res, pathname) {
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.resolve(publicDir, name);
  const entry = file.startsWith(publicDir + path.sep) ? staticEntry(file) : null;
  if (!entry) return send(res, 404, { error: 'Not found' });
  const type = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }[path.extname(file)] || 'application/octet-stream';
  const headers = { ...SECURITY_HEADERS, 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache', ETag:entry.etag, Vary:'Accept-Encoding' };
  if (req.headers['if-none-match'] === entry.etag) { res.writeHead(304, headers); return res.end(); }
  const accepts = String(req.headers['accept-encoding'] || '');
  const [encoding, data] = entry.br && /\bbr\b/.test(accepts) ? ['br', entry.br] : entry.gzip && /\bgzip\b/.test(accepts) ? ['gzip', entry.gzip] : ['', entry.data];
  res.writeHead(200, { ...headers, ...(encoding ? { 'Content-Encoding':encoding } : {}), 'Content-Length':data.length });
  res.end(req.method === 'HEAD' ? undefined : data);
}

// Commit, push and open a pull request, one step at a time or all three ("ship"). One git action per project at a time,
// so a double tap can't commit twice. A pull request's description defaults to the agent's last reply, which is
// usually its own summary of the work.
const gitBusy = new Set();
async function gitAction(session, input) {
  const action = String(input.action || '');
  if (!['commit', 'push', 'pr', 'ship', 'discard', 'merge', 'remove-worktree'].includes(action)) throw new Error('Unknown git action.');
  if (gitBusy.has(session.cwd)) throw new Error('Git is already busy with this project. Try again in a moment.');
  gitBusy.add(session.cwd);
  try {
    const done = {};
    if (action === 'discard') {
      done.discarded = await discardFile(session.cwd, String(input.file || ''));
      return { ok:true, ...done, changes:await gitChanges(session.cwd) };
    }
    if (action === 'merge') {
      done.merge = await mergeWorktree(session.cwd, { targetBranch:String(input.targetBranch || ''), removeAfter:Boolean(input.removeAfter) });
      if (done.merge.removed) { hideSessions([session.id], true); broadcast('sessions', {}); }
      return { ok:true, ...done, changes:done.merge.removed ? { repo:false, removed:true } : await gitChanges(session.cwd) };
    }
    if (action === 'remove-worktree') {
      done.removed = await removeWorktree(session.cwd, { force:Boolean(input.force), deleteBranch:input.deleteBranch !== false });
      hideSessions([session.id], true);
      broadcast('sessions', {});
      return { ok:true, ...done, changes:{ repo:false, removed:true } };
    }
    if (action === 'commit' || action === 'ship') {
      const state = await gitChanges(session.cwd);
      if (state.files.length) done.commit = await commitAll(session.cwd, input.message, { verify:Boolean(input.verify) });
      else if (action === 'commit') throw new Error('There is nothing to commit.');
    }
    if (action === 'push' || action === 'ship') done.push = await gitPush(session.cwd);
    if (action === 'pr' || action === 'ship') {
      const existing = await pullRequest(session.cwd, { fresh:true });
      if (existing?.url) done.pr = { url:existing.url, existing:true };
      else {
        if (action === 'pr') await gitPush(session.cwd);
        const last = [...sessionMessages(session)].reverse().find(m => m.role === 'assistant')?.text || '';
        const bodyText = String(input.body ?? '').trim() || `${last.slice(0, 6000)}\n\n---\nOpened from Shed.`;
        done.pr = await createPullRequest(session.cwd, { title:input.title || input.message || done.commit?.subject || session.title, body:bodyText, draft:Boolean(input.draft) });
      }
    }
    return { ok:true, ...done, changes:await gitChanges(session.cwd) };
  } finally { gitBusy.delete(session.cwd); }
}

// Share keys: what the "Send to Shed" Shortcut carries. A key can only post shares, never read anything, and is
// revoked from Settings. Only its hash is stored.
const shareKeys = () => settings.shareKeys || [];
const SHARE_BROWSERS = ['', 'chrome', 'safari', 'firefox', 'brave', 'edge', 'arc', 'vivaldi', 'opera', 'chromium'];
function shareKeyFor(req) {
  const supplied = (req.headers.authorization || '').replace(/^Bearer /i, '').trim();
  if (!supplied || supplied.length > 200) return null;
  const hash = sha256(supplied);
  return shareKeys().find(k => k.hash.length === hash.length && crypto.timingSafeEqual(Buffer.from(k.hash), Buffer.from(hash))) || null;
}
const publicShareKey = k => ({ id:k.id, name:k.name, createdAt:k.createdAt, lastUsedAt:k.lastUsedAt || null, uses:k.uses || 0 });
const shareUses = new Map(), shortcutDownloads = new Map(), fileDownloadTickets = new Map();
const escHtml = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const fmtBytes = b => !b ? '' : b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`;
function parseDownloadTarget(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s.startsWith('/api/') || s.startsWith('//')) return null;
  let parsed;
  try { parsed = new URL(s, 'http://x'); } catch { return null; }
  if (parsed.origin !== 'http://x') return null;
  const p = parsed.pathname;
  if (/^\/api\/(sessions|tasks)\/.+\/file$/.test(p) || /^\/api\/factories\/[\w-]{1,80}\/storage\/file$/.test(p) || /^\/api\/factory-runs\/[\w-]{1,80}\/file$/.test(p)) {
    return { pathname: p, search: parsed.search };
  }
  return null;
}
function streamFactoryStorageFile(req, res, facId, query, forceDownload = false) {
  const runId = String(query.get('runId') || '');
  const rel = String(query.get('path') || '');
  const info = factories.readStorageFile(facId, rel, runId);
  if (!info) return send(res, 404, { error:'File not found in factory storage.' });
  const isDownload = forceDownload || query.get('download') === '1';
  const stat = fs.statSync(info.full);
  const headers = {
    ...SECURITY_HEADERS,
    'Content-Type': isDownload ? 'application/octet-stream' : info.mime,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Frame-Options': isDownload ? 'DENY' : 'SAMEORIGIN',
    'Content-Disposition': contentDisposition(isDownload ? 'attachment' : 'inline', path.basename(info.rel)),
    ...(isDownload ? {} : { 'Content-Security-Policy': info.mime === 'image/svg+xml' ? "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'" : "frame-ancestors 'self'" }),
  };
  const pipeStream = opts => {
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(info.full, opts);
    stream.on('error', () => { if (!res.headersSent) res.writeHead(404); res.destroy(); });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : stat.size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1;
    start = Math.max(0, start); end = Math.min(end, stat.size - 1);
    if (start > end) { res.writeHead(416, { 'Content-Range':`bytes */${stat.size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range':`bytes ${start}-${end}/${stat.size}`, 'Content-Length':end - start + 1 });
    return pipeStream({ start, end });
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  return pipeStream();
}
function resolveTicketMeta(entry) {
  const query = new URLSearchParams(entry.search.replace(/^\?/, ''));
  const relPath = String(query.get('path') || '');
  const fallbackName = path.basename(String(entry.filename || relPath || 'download')) || 'download';
  const fallbackSize = Math.max(0, Number(entry.size) || 0);
  const facMatch = entry.pathname.match(/^\/api\/factories\/([\w-]{1,80})\/storage\/file$/);
  if (facMatch) {
    const info = factories.readStorageFile(facMatch[1], relPath, String(query.get('runId') || ''));
    if (!info) return null;
    return { filename: path.basename(info.rel), size: fs.statSync(info.full).size, mime: info.mime || mimeFor(info.rel) };
  }
  const facRunFileMatch = entry.pathname.match(/^\/api\/factory-runs\/([\w-]{1,80})\/file$/);
  if (facRunFileMatch) {
    const run = factories.getRun(facRunFileMatch[1]);
    const file = run?.cwd && run.cwd !== '/' && fs.existsSync(run.cwd) ? resolveInside(run.cwd, relPath) : null;
    if (!file) return null;
    return { filename: path.basename(file), size: fs.statSync(file).size, mime: mimeFor(file) };
  }
  const remoteMatch = entry.pathname.match(/^\/api\/sessions\/([^/]+)\/file$/);
  if (remoteMatch && mesh.splitDevice(decodeURIComponent(remoteMatch[1])).device) {
    return { filename: fallbackName, size: fallbackSize, mime: mimeFor(fallbackName) };
  }
  const filesMatch = entry.pathname.match(/^\/api\/(sessions|tasks)\/(.+)\/file$/);
  if (filesMatch) {
    const id = decodeURIComponent(filesMatch[2]);
    const owner = filesMatch[1] === 'sessions' ? sessions().find(s => s.id === id) : tasks.find(t => t.id === id);
    const file = owner?.cwd && owner.cwd !== '/' && fs.existsSync(owner.cwd) ? resolveInside(owner.cwd, relPath) : null;
    if (!file) return null;
    return { filename: path.basename(file), size: fs.statSync(file).size, mime: mimeFor(file) };
  }
  return null;
}
// SFSafariViewController (opened from an iOS Home Screen PWA via target="_blank") stalls on a blank screen when its
// initial URL returns Content-Disposition: attachment. Serving a lightweight HTML page first lets it load immediately,
// preview media inline, Share/Save via Web Share, or trigger Safari's native download from an explicit tap.
function sendDownloadPage(req, res, ticket, meta) {
  const fileUrl = `/api/download/${ticket}/file`;
  const previewUrl = `/api/download/${ticket}/preview`;
  const name = meta.filename || 'download';
  const mime = meta.mime || 'application/octet-stream';
  const sizeLabel = fmtBytes(meta.size);
  const preview = mime.startsWith('video/')
    ? `<video class="preview" controls playsinline preload="metadata" src="${previewUrl}"></video>`
    : mime.startsWith('image/') && mime !== 'image/svg+xml'
      ? `<img class="preview" src="${previewUrl}" alt="${escHtml(name)}">`
      : mime.startsWith('audio/')
        ? `<audio class="preview audio" controls src="${previewUrl}"></audio>`
        : '';
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escHtml(name)} · Shed</title>
<style>
  :root{color-scheme:light dark;--bg:#f8f7f3;--card:#fffdf8;--ink:#1e1c19;--muted:#676258;--line:#e5e1d7;--accent:#2f4a37;--accent-ink:#fff;}
  @media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1d1d1b;--ink:#f4f2ec;--muted:#a39d92;--line:#2d2c28;--accent:#4d7a5b;--accent-ink:#fff;}}
  *{box-sizing:border-box}
  body{margin:0;min-height:100svh;display:flex;align-items:center;justify-content:center;padding:max(20px,env(safe-area-inset-top)) 16px max(24px,env(safe-area-inset-bottom));font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;background:var(--bg);color:var(--ink)}
  main{width:100%;max-width:440px;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:22px 20px;box-shadow:0 10px 30px rgba(0,0,0,.08);display:flex;flex-direction:column;gap:14px}
  .eyebrow{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);font-weight:600}
  h1{margin:0;font-size:18px;line-height:1.3;word-break:break-word}
  .meta{margin:-6px 0 0;font-size:13px;color:var(--muted)}
  .preview{width:100%;max-height:46svh;border-radius:12px;background:#000;object-fit:contain;display:block}
  .preview.audio{background:transparent;height:48px}
  .actions{display:flex;flex-direction:column;gap:10px;margin-top:4px}
  .btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;width:100%;min-height:46px;padding:12px 16px;border-radius:12px;font-size:15px;font-weight:600;text-decoration:none;cursor:pointer;border:1px solid var(--line);background:transparent;color:var(--ink)}
  .btn.primary{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
  .btn:disabled{opacity:.65}
  .status{margin:0;font-size:13px;color:var(--muted);min-height:1.2em}
  .hint{margin:0;font-size:12px;line-height:1.45;color:var(--muted)}
</style>
</head><body>
<main id="dl-root" data-file-url="${fileUrl}" data-filename="${escHtml(name)}" data-mime="${escHtml(mime)}" data-size="${Number(meta.size) || 0}">
  <div class="eyebrow">Shed Download</div>
  <h1>${escHtml(name)}</h1>
  ${sizeLabel ? `<p class="meta">${escHtml(sizeLabel)}</p>` : ''}
  ${preview}
  <div class="actions">
    <a class="btn primary" id="dl-direct" href="${fileUrl}" download="${escHtml(name)}">Download file</a>
    <button class="btn" id="dl-share" type="button">Save / Share</button>
    <button class="btn" id="dl-copy" type="button">Copy link</button>
  </div>
  <p class="status" id="dl-status"></p>
  <p class="hint">Tap <b>Save / Share</b> to save straight to Photos or Files. If <b>Download file</b> does not start here, tap the Safari icon at the bottom-right to open this page in Safari, then tap Download. Tap <b>Done</b> at the top-left to return to Shed.</p>
</main>
<script src="/download.js" defer></script>
</body></html>`;
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type':'text/html; charset=utf-8', 'Content-Length':buf.length, 'Cache-Control':'private, no-store', 'X-Robots-Tag':'noindex' });
  return res.end(req.method === 'HEAD' ? undefined : buf);
}
function sendDownloadExpired(req, res) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Download expired · Shed</title><style>body{margin:0;min-height:100svh;display:flex;align-items:center;justify-content:center;padding:24px;font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;background:#f8f7f3;color:#1e1c19}@media(prefers-color-scheme:dark){body{background:#141413;color:#f4f2ec}}main{max-width:380px;text-align:center}h1{font-size:18px;margin:0 0 8px}p{margin:0;font-size:14px;opacity:.75;line-height:1.5}</style></head><body><main><h1>Download link expired</h1><p>Tap <b>Done</b> at the top-left to go back to Shed, then tap Download again.</p></main></body></html>`;
  const buf = Buffer.from(html, 'utf8');
  res.writeHead(410, { ...SECURITY_HEADERS, 'Content-Type':'text/html; charset=utf-8', 'Content-Length':buf.length, 'Cache-Control':'no-store' });
  return res.end(req.method === 'HEAD' ? undefined : buf);
}
async function serveTicketDownload(req, res, target, forceDownload = true) {
  const query = new URLSearchParams(target.search.replace(/^\?/, ''));
  if (forceDownload) query.set('download', '1');
  else { query.delete('download'); query.set('raw', '1'); }
  const facMatch = target.pathname.match(/^\/api\/factories\/([\w-]{1,80})\/storage\/file$/);
  if (facMatch) return streamFactoryStorageFile(req, res, facMatch[1], query, forceDownload);
  const facRunFileMatch = target.pathname.match(/^\/api\/factory-runs\/([\w-]{1,80})\/file$/);
  if (facRunFileMatch) {
    const run = factories.getRun(facRunFileMatch[1]);
    const root = run?.cwd;
    if (!root || root === '/' || !fs.existsSync(root)) return send(res, 404, { error:'This factory run has no project folder on the Mac.' });
    const file = resolveInside(root, query.get('path'));
    if (!file) return send(res, 404, { error:'That file is not available.' });
    return sendFile(req, res, file, forceDownload);
  }
  const remoteMatch = target.pathname.match(/^\/api\/sessions\/([^/]+)\/file$/);
  if (remoteMatch && mesh.splitDevice(decodeURIComponent(remoteMatch[1])).device) {
    const { device, id } = mesh.splitDevice(decodeURIComponent(remoteMatch[1]));
    try { return await mesh.proxySession(req, res, device, id, 'file', `?${query.toString()}`); }
    catch (error) { return send(res, error.status && error.status < 600 ? error.status : 502, { error:error.message }); }
  }
  const filesMatch = target.pathname.match(/^\/api\/(sessions|tasks)\/(.+)\/file$/);
  if (filesMatch) {
    const id = decodeURIComponent(filesMatch[2]);
    const owner = filesMatch[1] === 'sessions' ? sessions().find(s => s.id === id) : tasks.find(t => t.id === id);
    const root = owner?.cwd;
    if (!root || root === '/' || !fs.existsSync(root)) return send(res, 404, { error:'This session has no project folder on the Mac.' });
    const file = resolveInside(root, query.get('path'));
    if (!file) return send(res, 404, { error:'That file is not available.' });
    return sendFile(req, res, file, forceDownload);
  }
  return send(res, 404, { error:'That file is not available.' });
}
// Fetches the shared post, then starts a new session with its media attached. Runs after the Shortcut has its answer.
async function runShare({ url, text, note }) {
  let fetched = null;
  try {
    fetched = url ? await fetchShared(url, { cookiesBrowser:settings.shareCookiesBrowser || '' }) : null;
    const attachments = (fetched?.files || []).slice(0, 10).map(file => uploads.adopt(file));
    const input = { prompt:sharePrompt({ url, text, note, fetched }), harness:'auto', model:'', cwd:'', newWorkspace:'', newSession:true, sessionId:null, followup:'auto', attachments, attachmentPaths:[] };
    const { input:planned, route, cwd, model } = await planTask(input);
    startTask(planned, route, model, cwd);
  } catch (error) {
    notify({ title:'Shed could not start your share', body:error.message.slice(0, 180), url:'/', tag:'shed-share' }).catch(() => {});
  } finally {
    if (fetched?.dir) fs.rmSync(fetched.dir, { recursive:true, force:true });
  }
}
// The address the Shortcut posts to: the one this phone reached Shed on, or the tunnel when asked from the Mac.
function publicBase(req) {
  const host = String(req.headers.host || '');
  if (req.headers['x-forwarded-proto'] === 'https' && /^[\w.-]+(:\d+)?$/.test(host) && !isDirectLocal(req)) return `https://${host}`;
  return remoteUrl() || '';
}

const server = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    if (!pathname.startsWith('/api/')) return serveStatic(req, res, pathname);
    if (!checkOrigin(req)) return send(res, 403, { error: 'Invalid origin.' });
    if (pathname === '/api/auth/status' && req.method === 'GET') return send(res, 200, { passwordConfigured:passwordConfigured(), canSetup:isLocalRequest(req) && !passwordConfigured() });
    if (pathname === '/api/password/setup' && req.method === 'POST') {
      if (passwordConfigured()) return send(res, 409, { error:'A password is already set. Use it to sign in.' });
      if (!isLocalRequest(req)) return send(res, 403, { error:'Open Shed on the Mac first to create your password.' });
      const input = await body(req);
      const password = typeof input.password === 'string' ? input.password : '';
      if (password.length < 8 || password.length > 128 || !password.trim()) return send(res, 400, { error:'Choose a password between 8 and 128 characters.' });
      settings = { ...settings, passwordHash:hashPassword(password) };
      saveSettings();
      return send(res, 200, { ok:true });
    }
    if (pathname === '/api/auth' && req.method === 'POST') {
      // Failed sign-ins are limited per visitor (their real address, not the tunnel's) and in total per hour.
      const ip = clientIp(req);
      // Prune stale IP buckets so failed probes cannot grow `attempts` unboundedly.
      if (attempts.size > 500) {
        const cutoff = Date.now() - 3600000;
        for (const [k, v] of attempts) if (!v.some(at => at >= cutoff)) attempts.delete(k);
      }
      const recent = (attempts.get(ip) || []).filter(at => Date.now() - at < 60000);
      const hourly = (attempts.get('*') || []).filter(at => Date.now() - at < 3600000);
      if (recent.length >= 8 || hourly.length >= 60) return send(res, 429, { error:'Too many sign-in attempts. Try again later.' });
      const input = await body(req);
      const suppliedToken = typeof input.token === 'string' ? input.token.trim() : '';
      const suppliedPassword = typeof input.password === 'string' ? input.password : '';
      const validToken = isDirectLocal(req) && safeEqual(suppliedToken, token);
      const validPassword = passwordConfigured() && verifyPassword(suppliedPassword, settings.passwordHash);
      if (!validToken && !validPassword) {
        recent.push(Date.now()); hourly.push(Date.now()); attempts.set(ip, recent); attempts.set('*', hourly);
        if (hourly.length === 20) notify({ title:'Repeated failed sign-ins to Shed', body:`20 wrong passwords in the last hour, most recently from ${ip}.`, url:'/?view=settings', tag:'shed-failed-signins' }).catch(() => {});
        return send(res, 401, { error:passwordConfigured() ? 'Incorrect password.' : 'Set a password on the Mac first.' });
      }
      attempts.delete(ip);
      const local = isDirectLocal(req);
      const paired = !local && usePairingCode(input.pairCode);
      if (!local && !paired) {
        const pendingAll = devices().filter(d => d.status === 'pending' && Date.now() - Date.parse(d.createdAt) < 86400000);
        const pendingIp = pendingAll.filter(d => d.lastIp === ip);
        if (pendingAll.length >= 20 || pendingIp.length >= 5) return send(res, 429, { error:'Too many devices waiting for approval. Approve or revoke one on your Mac first.' });
      }
      const { device, key } = createDevice(req, local || paired ? 'approved' : 'pending');
      if (!local && !settings.phoneConnectedAt) { settings = { ...settings, phoneConnectedAt:new Date().toISOString() }; saveSettings(); }
      if (device.status === 'pending') notify({ title:'New device wants to use Shed', body:`${device.name} from ${device.lastIp}. Approve it on your Mac or another signed-in device, or ignore this to keep it out.`, url:'/?view=settings', tag:`device-${device.id}` }).catch(() => {});
      broadcast('devices', {});
      return send(res, device.status === 'approved' ? 200 : 202, { ok:true, status:device.status, device:publicDevice(device, device) }, { 'Set-Cookie':sessionCookie(req, key) });
    }
    // Lets a device that signed in with the password see whether the Mac has approved it yet.
    if (pathname === '/api/auth/device' && req.method === 'GET') {
      const device = deviceFor(req);
      return send(res, 200, { status:device?.status || 'none', name:device?.name || '' });
    }
    // A share from the iPhone Shortcut: answered in plain text, which the Shortcut shows as a notification.
    if (pathname === '/api/share' && req.method === 'POST') {
      const key = shareKeyFor(req);
      if (!key && !isAuthorized(req)) return sendText(res, 401, 'Shed did not accept this Shortcut. Download a new one from Shed → Settings → Share from iPhone.');
      const recent = (shareUses.get(key?.id || 'web') || []).filter(at => Date.now() - at < 3600000);
      if (recent.length >= 30) return sendText(res, 429, 'Too many shares this hour. Try again later.');
      shareUses.set(key?.id || 'web', [...recent, Date.now()]);
      const input = await body(req);
      const flat = value => Array.isArray(value) ? value.map(flat).join('\n') : typeof value === 'string' ? value : value && typeof value === 'object' ? String(value.url || value.link || value.text || '') : '';
      const text = flat(input.shared || input.url || input.text).slice(0, 10000), note = flat(input.note).slice(0, 4000);
      const url = extractUrl(text);
      if (!url && !text.trim()) return sendText(res, 400, 'Nothing came through to share. Share a post or a link.');
      if (key) { key.lastUsedAt = new Date().toISOString(); key.uses = (key.uses || 0) + 1; saveSettings(); }
      runShare({ url, text, note });
      return sendText(res, 202, url ? `Got it. Fetching the ${url.includes('instagram.com') ? 'post' : 'link'}, then an agent gets to work. I'll ping you when it's done.` : "Got it. An agent is on it; I'll ping you when it's done.");
    }
    const downloadMatch = pathname.match(/^\/api\/share\/download\/([\w-]{20,64})$/);
    if (downloadMatch && req.method === 'GET') {
      const pending = shortcutDownloads.get(downloadMatch[1]);
      shortcutDownloads.delete(downloadMatch[1]);
      if (!pending || pending.expires < Date.now()) return sendText(res, 410, 'This link has expired. Go back to Shed → Settings and tap "Get the Shortcut" again.');
      const key = crypto.randomBytes(32).toString('base64url');
      const file = await signedShortcut(pending.base, key);
      const record = { id:crypto.randomUUID(), hash:sha256(key), name:`Send to Shed · ${new Date().toLocaleDateString('en-US', { month:'short', day:'numeric' })}`, createdAt:new Date().toISOString(), base:pending.base };
      settings = { ...settings, shareKeys:[...shareKeys(), record].slice(-10) };
      saveSettings();
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type':'application/octet-stream', 'Content-Disposition':'attachment; filename="Send to Shed.shortcut"', 'Content-Length':file.length, 'Cache-Control':'no-store' });
      return res.end(file);
    }
    // Short-lived download ticket for iOS Home Screen standalone PWAs (SFSafariViewController does not share the PWA cookie jar).
    // GET /api/download/:ticket serves an instant HTML page (SFSafariViewController stalls on a direct attachment navigation);
    // GET /api/download/:ticket/file streams the attachment; GET /api/download/:ticket/preview streams inline with byte ranges.
    const fileTicketMatch = pathname.match(/^\/api\/download\/([\w-]{20,64})(?:\/(file|preview))?$/);
    if (fileTicketMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      const ticket = fileTicketMatch[1];
      const sub = fileTicketMatch[2] || '';
      const entry = fileDownloadTickets.get(ticket);
      if (!entry || entry.expires < Date.now() || entry.uses >= 80) {
        fileDownloadTickets.delete(ticket);
        return sub ? sendText(res, 410, 'This download link has expired. Go back to Shed and tap Download again.') : sendDownloadExpired(req, res);
      }
      entry.uses += 1;
      if (!sub) {
        const meta = resolveTicketMeta(entry);
        if (!meta) return sendDownloadExpired(req, res);
        return sendDownloadPage(req, res, ticket, meta);
      }
      return serveTicketDownload(req, res, entry, sub === 'file');
    }
    if (pathname.startsWith('/api/agent/')) {
      const supplied = (req.headers.authorization || '').replace(/^Bearer /i, '');
      if (!isDirectLocal(req) || !safeEqual(supplied, agentKey)) return send(res, 401, { error:'Shed did not accept this command. Run it from an agent session on the Mac where Shed runs.' });
      return agentRoute(req, res, pathname);
    }
    if (!isAuthorized(req)) return send(res, 401, { error: 'Authentication required.' });
    // Starting on another device, or moving an open conversation there (server/device-switch.js).
    const jobRoute = pathname.match(/^\/api\/mesh\/jobs(?:\/([\w-]+))?$/);
    if (jobRoute) {
      try {
        if (req.method === 'GET' && jobRoute[1]) return send(res, 200, { job:moves.get(jobRoute[1]) });
        if (req.method !== 'POST' || jobRoute[1]) return send(res, 405, { error:'Not allowed.' });
        const input = await body(req, PROMPT_BODY);
        return send(res, 202, { job:moves.view(moves.run(input.kind, input)) });
      } catch (error) { return send(res, error.status || 500, { error:error.message }); }
    }
    if (pathname === '/api/mesh' || pathname.startsWith('/api/mesh/')) return mesh.uiRoute(req, res, pathname, req.method === 'POST' ? await body(req, PROMPT_BODY) : {}, send);
    // Getting the Shortcut takes two steps: a signed-in request makes a one-time link, and opening that link (a plain
    // download, which iOS hands to the Shortcuts app) makes the key and the signed file.
    if (pathname === '/api/download-ticket' && req.method === 'POST') {
      const input = await body(req);
      const target = parseDownloadTarget(input.url);
      if (!target) return send(res, 400, { error:'Invalid download path.' });
      for (const [k, v] of fileDownloadTickets) if (v.expires < Date.now()) fileDownloadTickets.delete(k);
      if (fileDownloadTickets.size >= 50) return send(res, 429, { error:'Too many download links active. Try again in a moment.' });
      const ticket = crypto.randomBytes(24).toString('base64url');
      fileDownloadTickets.set(ticket, {
        ...target,
        filename: typeof input.filename === 'string' ? input.filename.slice(0, 200) : '',
        size: Number.isFinite(Number(input.size)) ? Math.max(0, Number(input.size)) : 0,
        expires: Date.now() + 10 * 60 * 1000,
        uses: 0,
      });
      return send(res, 200, { url: `/api/download/${ticket}` });
    }
    if (pathname === '/api/share/shortcut' && req.method === 'POST') {
      const base = publicBase(req);
      if (!base) return send(res, 409, { error:'Shed has no address the phone can reach yet. Start the tunnel first.' });
      for (const [c, d] of shortcutDownloads) if (d.expires < Date.now()) shortcutDownloads.delete(c);
      if (shortcutDownloads.size > 50) return send(res, 429, { error:'Too many Shortcut links. Try again in a few minutes.' });
      const code = crypto.randomBytes(24).toString('base64url');
      shortcutDownloads.set(code, { base, expires:Date.now() + 5 * 60 * 1000 });
      const full = `${base}/api/share/download/${code}`;
      // On the Mac, a QR code: the iPhone camera opens it in Safari, which hands the file to the Shortcuts app.
      const qr = await QRCode.toString(full, { type:'svg', margin:1, errorCorrectionLevel:'M', color:{ dark:'#1e1c19', light:'#fffdf8' } });
      return send(res, 200, { download:`/api/share/download/${code}`, url:full, qr });
    }
    // On the Mac itself: opens the Shortcut in the Shortcuts app, which syncs it to the iPhone over iCloud.
    if (pathname === '/api/share/install-on-mac' && req.method === 'POST') {
      if (!isLocalRequest(req)) return send(res, 403, { error:'This only works from Shed on the Mac.' });
      const base = publicBase(req);
      if (!base) return send(res, 409, { error:'Shed has no address the phone can reach yet. Start the tunnel first.' });
      const key = crypto.randomBytes(32).toString('base64url');
      const file = await signedShortcut(base, key);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-install-')), target = path.join(dir, 'Send to Shed.shortcut');
      fs.writeFileSync(target, file, { mode:0o600 });
      settings = { ...settings, shareKeys:[...shareKeys(), { id:crypto.randomUUID(), hash:sha256(key), name:`Send to Shed · ${new Date().toLocaleDateString('en-US', { month:'short', day:'numeric' })}`, createdAt:new Date().toISOString(), base }].slice(-10) };
      saveSettings();
      spawn('/usr/bin/open', [target], { stdio:'ignore', detached:true }).unref();
      setTimeout(() => fs.rmSync(dir, { recursive:true, force:true }), 10 * 60 * 1000);
      return send(res, 200, { ok:true });
    }
    // For building the Shortcut by hand on the phone: the address and a new key, shown once.
    if (pathname === '/api/share/manual-key' && req.method === 'POST') {
      const base = publicBase(req);
      if (!base) return send(res, 409, { error:'Shed has no address the phone can reach yet. Start the tunnel first.' });
      const key = crypto.randomBytes(32).toString('base64url');
      settings = { ...settings, shareKeys:[...shareKeys(), { id:crypto.randomUUID(), hash:sha256(key), name:`Send to Shed (built by hand) · ${new Date().toLocaleDateString('en-US', { month:'short', day:'numeric' })}`, createdAt:new Date().toISOString(), base }].slice(-10) };
      saveSettings();
      return send(res, 200, { url:`${base}/api/share`, header:`Bearer ${key}` });
    }
    if (pathname === '/api/share/settings' && req.method === 'GET') return send(res, 200, { keys:shareKeys().map(publicShareKey), cookiesBrowser:settings.shareCookiesBrowser || '', browsers:SHARE_BROWSERS, base:publicBase(req) });
    if (pathname === '/api/share/settings' && req.method === 'POST') {
      const input = await body(req);
      if (!SHARE_BROWSERS.includes(input.cookiesBrowser)) return send(res, 400, { error:'Unknown browser.' });
      settings = { ...settings, shareCookiesBrowser:input.cookiesBrowser };
      saveSettings();
      return send(res, 200, { cookiesBrowser:input.cookiesBrowser });
    }
    const shareKeyMatch = pathname.match(/^\/api\/share\/keys\/([\w-]+)$/);
    if (shareKeyMatch && req.method === 'DELETE') {
      settings = { ...settings, shareKeys:shareKeys().filter(k => k.id !== shareKeyMatch[1]) };
      saveSettings();
      return send(res, 200, { keys:shareKeys().map(publicShareKey) });
    }
    if (pathname === '/api/connect' && req.method === 'GET') {
      const status = remoteStatus();
      const base = status.url || (lanEnabled ? `http://${lanAddress()}:${port}` : '');
      if (!base) return send(res, 200, { url:'', link:'', secure:false, permanent:status.permanent, mode:status.mode, state:status.state, detail:status.detail, qr:'', shortCode:'', phoneConnectedAt:settings.phoneConnectedAt || null });
      // The QR code and 6-digit code both approve one device immediately for 10 minutes (only minted on the Mac).
      const local = isLocalRequest(req);
      const url = local ? `${base}/#pair=${newPairingCode()}` : base;
      const shortCode = local ? newShortPairingCode() : '';
      const svg = await QRCode.toString(url, { type:'svg', margin:1, errorCorrectionLevel:'M', color:{ dark:'#1e1c19', light:'#fffdf8' } });
      return send(res, 200, { url, link:base, secure:Boolean(status.url), permanent:status.permanent, mode:status.mode, state:status.state, detail:status.detail, qr:svg, shortCode, expiresInSec:600, phoneConnectedAt:settings.phoneConnectedAt || null });
    }
    if (pathname === '/api/bootstrap' && req.method === 'GET') {
      // Everything the app needs to open, in one round trip: who you are, sessions, tasks, harness health and models.
      // The list versions match what /api/sessions and /api/tasks give, so the next poll answers "same".
      refreshQueuedTasks(); syncExchanges(); syncComparisons(); syncFactories();
      const sessionList = JSON.stringify({ sessions:sessions().map(publicSession) }), taskList = JSON.stringify({ tasks:tasks.slice(0, 60).map(taskSummary), exchanges:exchanges.all().slice(0, 40).map(exchangeSummary) });
      const cached = harnessHealth(), health = Object.values(cached || {}).some(h => h?.checkedAt) ? cached : await checkHealth();
      const device = (await tailnet().catch(() => null))?.self?.name || tailnetName(os.hostname());
      return writeJson(res, 200, `{"me":${JSON.stringify(meInfo(req))},"device":${JSON.stringify(device)},"sessions":${sessionList.slice(12, -1)},"sessionsV":"${versionOf(sessionList)}","tasks":${taskList.slice(9, taskList.indexOf(',"exchanges":'))},"exchanges":${taskList.slice(taskList.indexOf(',"exchanges":') + 13, -1)},"tasksV":"${versionOf(taskList)}","comparisons":${JSON.stringify(comparisons.all().slice(0, 20).map(compareSummary))},"factoryRuns":${JSON.stringify(factories.allRuns().slice(0, 25).map(runSummary))},"harnesses":${JSON.stringify(health)},"models":${JSON.stringify(Object.fromEntries(harnesses.map(harness => [harness, modelConfig(harness, settings.modelRouting)])))}}`);
    }
    if (pathname === '/api/me' && req.method === 'GET') return send(res, 200, meInfo(req));
    // Remote access (Tailscale private HTTPS, custom reverse proxy URL, or local only).
    // Changing remote access alters how phones reach this Mac, so only the Mac itself can change it.
    if (pathname === '/api/remote' && req.method === 'GET') {
      const fresh = new URL(req.url, 'http://x').searchParams.get('fresh') === '1';
      return send(res, 200, {
        config: remote.publicConfig(),
        status: remoteStatus(),
        capabilities: { tailscale:await probeTailscale({ fresh }) },
        lanUrl: lanEnabled ? `http://${lanAddress()}:${port}` : '',
        canChange: isLocalRequest(req),
      });
    }
    if (pathname === '/api/remote' && req.method === 'POST') {
      if (!isLocalRequest(req)) return send(res, 403, { error:'Change remote access settings on the Mac.' });
      const input = await body(req);
      const config = remote.saveConfig(input);
      const status = remoteStatus();
      broadcast('remote', status);
      return send(res, 200, {
        config,
        status,
        capabilities: { tailscale:await probeTailscale({ fresh:true }) },
        lanUrl: lanEnabled ? `http://${lanAddress()}:${port}` : '',
        canChange: true,
      });
    }
    if (pathname === '/api/harness-health' && req.method === 'GET') return send(res, 200, { harnesses:await checkHealth(new URL(req.url, 'http://x').searchParams.get('force') === '1') });
    if (pathname === '/api/settings' && req.method === 'GET') return send(res, 200, { local:true });
    if (pathname === '/api/models' && req.method === 'GET') return send(res, 200, { configs:Object.fromEntries(harnesses.map(harness => [harness, modelConfig(harness, settings.modelRouting)])) });
    if (pathname === '/api/models' && req.method === 'POST') {
      const input = await body(req);
      const validated = validateModelConfig(input.harness, input);
      settings = { ...settings, modelRouting:{ ...(settings.modelRouting || {}), [input.harness]:{ ...validated, seen:offeredModels(input.harness) } } };
      fs.writeFileSync(settingsFile, JSON.stringify(settings), { mode:0o600 });
      fs.chmodSync(settingsFile, 0o600);
      return send(res, 200, { harness:input.harness, config:validated });
    }
    if (pathname === '/api/logout' && req.method === 'POST') {
      const current = deviceFor(req);
      if (current) { settings = { ...settings, devices:devices().filter(d => d.id !== current.id) }; saveSettings(); }
      return send(res, 200, { ok:true }, { 'Set-Cookie':[sessionCookie(req, '', 0), 'jev_auth=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'] });
    }
    if (pathname === '/api/devices' && req.method === 'GET') {
      const current = deviceFor(req);
      return send(res, 200, { devices:devices().filter(d => Date.now() - Date.parse(d.lastSeenAt) < SESSION_IDLE_MS).map(d => publicDevice(d, current)), canApprove:await canApproveFrom(req) });
    }
    const deviceMatch = pathname.match(/^\/api\/devices\/([\w-]+)\/(approve|revoke)$/);
    if (deviceMatch && req.method === 'POST') {
      const device = devices().find(d => d.id === deviceMatch[1]);
      if (!device) return send(res, 404, { error:'That device is no longer listed.' });
      // Approving needs the Mac, or another signed-in device of yours on Tailscale (see canApproveFrom).
      if (deviceMatch[2] === 'approve') {
        if (!(await canApproveFrom(req))) return send(res, 403, { error:'Approve new devices on the Mac, or from a signed-in device of yours on Tailscale.' });
        device.status = 'approved'; device.approvedAt = new Date().toISOString();
      } else settings = { ...settings, devices:devices().filter(d => d.id !== device.id) };
      saveSettings();
      broadcast('devices', {});
      return send(res, 200, { ok:true });
    }
    if (pathname === '/api/devices/revoke-others' && req.method === 'POST') {
      const current = deviceFor(req);
      settings = { ...settings, devices:devices().filter(d => d.id === current?.id) }; saveSettings();
      broadcast('devices', {});
      return send(res, 200, { ok:true });
    }
    if (pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type':'text/event-stream; charset=utf-8', 'Cache-Control':'no-store', 'Connection':'keep-alive', 'X-Accel-Buffering':'no' });
      res.write('retry: 3000\n: connected\n\n');
      res.flushHeaders?.();
      eventClients.add(res);
      req.on('close', () => eventClients.delete(res));
      return;
    }
    if (pathname === '/api/sessions' && req.method === 'GET') return sendVersioned(req, res, { sessions: sessions().map(publicSession) });
    if (pathname === '/api/sessions/hide' && req.method === 'POST') {
      const input = await body(req);
      if (!Array.isArray(input.ids) || input.ids.length > 2000 || !input.ids.every(id => typeof id === 'string')) throw new Error('Send the sessions to clear as a list.');
      const list = hideSessions(input.ids, input.hidden !== false);
      return send(res, 200, { hidden:list.filter(s => s.hidden).length });
    }
    if (pathname === '/api/push' && req.method === 'GET') {
      const endpoint = new URL(req.url, 'http://x').searchParams.get('endpoint') || '';
      return send(res, 200, { publicKey:pushPublicKey(), subscribed:endpoint ? isSubscribed(endpoint) : false, devices:pushCount(), prefs:notifyPrefs() });
    }
    if (pathname === '/api/push/subscribe' && req.method === 'POST') {
      const input = await body(req);
      subscribe(input.subscription, input.label);
      await notify({ title:'Notifications are on', body:'Shed will tell you when an agent finishes or needs your OK.', url:'/', tag:'shed-welcome' }, input.subscription.endpoint);
      return send(res, 200, { ok:true });
    }
    if (pathname === '/api/push/unsubscribe' && req.method === 'POST') { const input = await body(req); unsubscribe(String(input.endpoint || '')); return send(res, 200, { ok:true }); }
    if (pathname === '/api/autoclose' && req.method === 'GET') return send(res, 200, { prefs:autoClosePrefs(settings.autoClose) });
    if (pathname === '/api/autoclose' && req.method === 'POST') {
      const input = await body(req);
      settings = { ...settings, autoClose:autoClosePrefs({ enabled:input.enabled !== false, hours:input.hours ?? settings.autoClose?.hours }) }; saveSettings();
      autoCloseIdle().catch(error => console.error(`Auto-close failed: ${error.message}`));
      return send(res, 200, { prefs:settings.autoClose });
    }
    if (pathname === '/api/branches' && req.method === 'GET') return send(res, 200, { ownBranch:settings.ownBranch !== false });
    if (pathname === '/api/branches' && req.method === 'POST') { const input = await body(req); settings = { ...settings, ownBranch:input.ownBranch !== false }; saveSettings(); return send(res, 200, { ownBranch:settings.ownBranch }); }
    // Worktree management: list Shed-managed branch worktrees, remove one, or clean up all merged worktrees in one tap.
    if (pathname === '/api/worktrees' && req.method === 'GET') return send(res, 200, { worktrees:await listWorktrees() });
    if (pathname === '/api/worktrees/remove' && req.method === 'POST') {
      const input = await body(req);
      if (typeof input.path !== 'string' || !input.path.trim()) return send(res, 400, { error:'Choose a worktree to remove.' });
      const removed = await removeWorktree(input.path, { force:Boolean(input.force), deleteBranch:input.deleteBranch !== false });
      await pruneWorktreeCheckpointRefs(checkpoints, removed.project, removed.removed);
      const affected = sessions().filter(s => s.cwd === removed.removed).map(s => s.id);
      if (affected.length) hideSessions(affected, true);
      broadcast('sessions', {});
      return send(res, 200, { ok:true, removed, worktrees:await listWorktrees() });
    }
    if (pathname === '/api/worktrees/cleanup' && req.method === 'POST') {
      const input = await body(req);
      const all = await listWorktrees();
      const liveCwds = new Set(sessions().filter(s => s.liveState !== 'history' && s.cwd).map(s => s.cwd));
      const targets = Array.isArray(input.paths) && input.paths.length
        ? all.filter(w => input.paths.includes(w.path))
        : all.filter(w => w.merged && !w.dirty && !liveCwds.has(w.path));
      const removed = [], failed = [];
      for (const wt of targets) {
        try {
          const resWt = await removeWorktree(wt.path, { force:Boolean(input.force), deleteBranch:true });
          await pruneWorktreeCheckpointRefs(checkpoints, resWt.project, resWt.removed);
          removed.push(resWt);
        } catch (error) { failed.push({ path:wt.path, branch:wt.branch, error:error.message }); }
      }
      const removedPaths = new Set(removed.map(r => r.removed));
      const affected = sessions().filter(s => removedPaths.has(s.cwd)).map(s => s.id);
      if (affected.length) hideSessions(affected, true);
      if (removed.length) broadcast('sessions', {});
      return send(res, 200, { ok:true, removed, failed, worktrees:await listWorktrees() });
    }
    // Open GitHub issues for a known session project, so you can start a session straight from an issue.
    if (pathname === '/api/issues' && req.method === 'GET') {
      const query = new URL(req.url, 'http://x').searchParams;
      const cwd = String(query.get('cwd') || '');
      const allowed = cwd && sessions().some(s => s.cwd === cwd || s.project === cwd) && fs.existsSync(cwd);
      if (!allowed) return send(res, 400, { error:'Pick an existing git project first.' });
      return send(res, 200, await listIssues(cwd, { fresh:query.get('fresh') === '1' }));
    }
    // Fan-out & Compare: launch the same prompt across 2–4 harnesses in parallel isolated worktrees and pick a winner.
    if (pathname === '/api/comparisons' && req.method === 'GET') {
      refreshQueuedTasks(); syncComparisons();
      return sendVersioned(req, res, { comparisons:comparisons.all().slice(0, 25).map(compareSummary) });
    }
    const comparePickMatch = pathname.match(/^\/api\/comparisons\/([\w-]{1,40})\/pick$/);
    if (comparePickMatch && req.method === 'POST') {
      const comp = comparisons.get(comparePickMatch[1]);
      if (!comp) return send(res, 404, { error:'Comparison not found.' });
      const input = await body(req);
      const winner = (comp.entries || []).find(e => e.taskId === input.taskId || (input.sessionId && e.sessionId === input.sessionId));
      if (!winner) return send(res, 400, { error:'Choose one of the comparison entries as the winner.' });
      const cleaned = [], errors = [];
      if (input.cleanupOthers !== false) {
        const losers = comp.entries.filter(e => e.taskId !== winner.taskId);
        const loserSessions = [];
        for (const loser of losers) {
          if (loser.sessionId) loserSessions.push(loser.sessionId);
          // End running loser agent if active
          const session = loser.sessionId ? sessions().find(s => s.id === loser.sessionId) : null;
          const target = session ? endTarget(session) : null;
          if (target) await endAgent(target).catch(() => {});
          if (loser.branch && loser.cwd && loser.cwd !== winner.cwd && fs.existsSync(loser.cwd)) {
            try {
              await removeWorktree(loser.cwd, { force:Boolean(input.force), deleteBranch:true });
              loser.cleaned = true;
              cleaned.push(loser.branch);
            } catch (error) { errors.push({ harness:loser.harness, branch:loser.branch, error:error.message }); }
          }
        }
        if (loserSessions.length) hideSessions(loserSessions, true);
      }
      const updated = comparisons.update(comp.id, { status:'decided', winnerTaskId:winner.taskId, winnerHarness:winner.harness, entries:comp.entries });
      broadcast('comparisons', {}); broadcast('sessions', {});
      return send(res, 200, { ok:true, comparison:compareSummary(updated), cleaned, errors });
    }
    const compareDetailMatch = pathname.match(/^\/api\/comparisons\/([\w-]{1,40})$/);
    if (compareDetailMatch && req.method === 'GET') {
      refreshQueuedTasks(); syncComparisons();
      const comp = comparisons.get(compareDetailMatch[1]);
      if (!comp) return send(res, 404, { error:'Comparison not found.' });
      const entries = await Promise.all((comp.entries || []).map(async entry => {
        let diff = null;
        if (entry.cwd && fs.existsSync(entry.cwd)) {
          try {
            const st = await gitChanges(entry.cwd);
            if (st.repo) diff = { branch:st.branch, filesCount:st.files.length, additions:st.additions, deletions:st.deletions, files:st.files.slice(0, 20).map(f => ({ path:f.path, status:f.status, additions:f.additions, deletions:f.deletions })) };
          } catch {}
        }
        const task = tasks.find(t => t.id === entry.taskId);
        return { ...entry, output:String(task?.output || entry.output || '').slice(-4000), error:String(task?.error || entry.error || '').slice(-600), diff };
      }));
      return send(res, 200, { comparison:{ ...compareSummary(comp), prompt:comp.prompt, entries } });
    }
    if (pathname === '/api/comparisons' && req.method === 'POST') {
      const input = await body(req, PROMPT_BODY);
      const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
      if (!prompt) return send(res, 400, { error:'Write a message first.' });
      const chosen = [...new Set((Array.isArray(input.harnesses) ? input.harnesses : []).filter(h => harnesses.includes(h)))].slice(0, 4);
      if (chosen.length < 2) return send(res, 400, { error:'Pick at least 2 harnesses to compare.' });
      const cachedH = harnessHealth();
      const health = Object.values(cachedH || {}).some(h => h?.checkedAt) ? cachedH : await checkHealth();
      const notReady = chosen.filter(h => health[h]?.state !== 'ready');
      if (notReady.length) return send(res, 400, { error:`Not ready: ${notReady.join(', ')}.` });
      const attachmentIds = Array.isArray(input.attachments) ? input.attachments.filter(id => typeof id === 'string' && UPLOAD_ID.test(id)).slice(0, 10) : [];
      const baseCwdInput = typeof input.cwd === 'string' && sessions().some(s => s.cwd === input.cwd || s.project === input.cwd) ? input.cwd : '';
      let baseCwd = baseCwdInput;
      if (input.newWorkspace) {
        const name = String(input.newWorkspace).trim();
        if (!/^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,59}$/.test(name) || name === '.' || name === '..') return send(res, 400, { error:'Workspace names must be 1–60 letters, numbers, spaces, dots, dashes, or underscores.' });
        baseCwd = path.join(os.homedir(), 'Shed Workspaces', name);
        fs.mkdirSync(baseCwd, { recursive:true });
      }
      const isGitRepo = baseCwd ? Boolean(await repoRoot(baseCwd)) : false;
      const sharedAttachments = attachmentIds.length ? uploads.place(attachmentIds, baseCwd || '') : [];
      const compId = crypto.randomUUID().slice(0, 8);
      const entries = [];
      for (const h of chosen) {
        let entryCwd = baseCwd || autoWorkspace(`${prompt} ${h}`, false);
        let branch = '';
        let project = baseCwd || entryCwd;
        if (isGitRepo) {
          const wt = await sessionWorktree(baseCwd, prompt, { suffix:h });
          if (wt) { entryCwd = wt.path; branch = wt.branch; project = wt.project; }
        } else if (baseCwd) {
          entryCwd = autoWorkspace(`${path.basename(baseCwd)}-${h}`, false);
        }
        const planned = await planTask({ prompt, harness:h, model:String(input.models?.[h] || ''), cwd:entryCwd, anyCwd:true, newSession:true, sessionId:null, followup:'auto', attachments:[], attachmentPaths:sharedAttachments, ...(input.skipPermissions !== undefined ? { skipPermissions:Boolean(input.skipPermissions) } : {}) });
        // planTask may normalize cwd only against known sessions, so pass our isolated entryCwd explicitly to startTask
        const task = startTask(planned.input, planned.route, planned.model, entryCwd);
        Object.assign(task, { compareId:compId, ...(branch ? { branch, project } : {}) });
        saveTasks();
        entries.push({ harness:h, model:task.model || '', taskId:task.id, sessionId:task.sessionId || null, cwd:entryCwd, branch, status:task.status, liveState:'working', output:'', error:'' });
      }
      const record = comparisons.add({
        id: compId,
        title: titleFor(prompt),
        prompt,
        project: baseCwd || entries[0]?.cwd || '',
        status: 'running',
        winnerTaskId: null,
        winnerHarness: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        entries,
      });
      broadcast('comparisons', {});
      return send(res, 201, { comparison:compareSummary(record) });
    }
    // Cross-harness code review: start another ready harness on the same checkout to review this session's changes.
    const reviewMatch = pathname.match(/^\/api\/sessions\/(.+)\/review$/);
    if (reviewMatch && req.method === 'POST') {
      const author = sessions(true).find(s => s.id === decodeURIComponent(reviewMatch[1]));
      if (!author) return send(res, 404, { error:'Session not found.' });
      if (!author.cwd || !fs.existsSync(author.cwd)) return send(res, 404, { error:'This session has no project folder on the Mac.' });
      const input = await body(req);
      const cachedH = harnessHealth();
      const health = Object.values(cachedH || {}).some(h => h?.checkedAt) ? cachedH : await checkHealth();
      const ready = Object.entries(health).filter(([, st]) => st.state === 'ready').map(([name]) => name);
      const requested = typeof input.harness === 'string' && input.harness && input.harness !== 'auto' ? input.harness : '';
      const targetHarness = requested || ready.find(h => h !== author.harness) || ready[0];
      if (!targetHarness || !ready.includes(targetHarness)) return send(res, 400, { error:requested ? `${requested} is not ready.` : 'No ready harness available to run a review.' });
      const st = await gitChanges(author.cwd).catch(() => ({ repo:false, files:[] }));
      const canAskAuthor = canTalk(author) && TALKERS.includes(targetHarness);
      const reviewText = buildReviewPrompt({ authorSession:author, branch:st.branch || '', files:st.files || [], focus:String(input.focus || '').slice(0, 2000), shedCli, canAskAuthor });
      const planned = await planTask({ prompt:`Review ${label[author.harness] || author.harness}'s changes in ${projectLabel(author.cwd)}`, agentPrompt:reviewText, harness:targetHarness, model:String(input.model || ''), cwd:author.cwd, newSession:true, sessionId:null, followup:'auto', attachments:[], attachmentPaths:[], ...(input.skipPermissions !== undefined ? { skipPermissions:Boolean(input.skipPermissions) } : {}) });
      const task = startTask({ ...planned.input, agentPrompt:reviewText }, planned.route, planned.model, author.cwd);
      Object.assign(task, { reviewOf:author.id });
      saveTasks();
      return send(res, 201, { task:publicTask(task) });
    }
    // Software Factories: reusable drag-and-drop multi-agent blueprints, common storage, and live factory runs.
    if (pathname === '/api/factories' && req.method === 'GET') {
      return send(res, 200, {
        factories: factories.all().map(f => factorySummary(f, factories)),
        presets: ROLE_PRESETS,
        templates: STARTER_TEMPLATES,
      });
    }
    if (pathname === '/api/factories' && req.method === 'POST') {
      const input = await body(req);
      const created = factories.create(input);
      broadcast('factories', {});
      return send(res, 201, { factory: factorySummary(created, factories) });
    }
    const facRunCreate = pathname.match(/^\/api\/factories\/([\w-]{1,40})\/run$/);
    if (facRunCreate && req.method === 'POST') {
      const fac = factories.get(facRunCreate[1]);
      if (!fac) return send(res, 404, { error:'Factory not found.' });
      const input = await body(req, PROMPT_BODY);
      try {
        const run = await launchFactoryRun(fac, input);
        return send(res, 201, { run: runSummary(run) });
      } catch (error) {
        return send(res, error.status || 400, { error: error.message });
      }
    }
    const facDuplicate = pathname.match(/^\/api\/factories\/([\w-]{1,40})\/duplicate$/);
    if (facDuplicate && req.method === 'POST') {
      const copy = factories.duplicate(facDuplicate[1]);
      if (!copy) return send(res, 404, { error:'Factory not found.' });
      broadcast('factories', {});
      return send(res, 201, { factory: factorySummary(copy, factories) });
    }
    const facStorageUpload = pathname.match(/^\/api\/factories\/([\w-]{1,40})\/storage\/upload$/);
    if (facStorageUpload && req.method === 'POST') {
      const query = new URL(req.url, 'http://x').searchParams;
      const runId = String(query.get('runId') || '');
      let name = '';
      try { name = decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch { name = ''; }
      try {
        const file = await factories.stageStorageUpload(facStorageUpload[1], req, name, runId);
        broadcast('factories', { factoryId: facStorageUpload[1], runId });
        return send(res, 201, { file });
      } catch (error) {
        return send(res, error.status || 400, { error: error.message });
      }
    }
    const facStorageFile = pathname.match(/^\/api\/factories\/([\w-]{1,40})\/storage\/file$/);
    if (facStorageFile) {
      const facId = facStorageFile[1];
      const query = new URL(req.url, 'http://x').searchParams;
      const runId = String(query.get('runId') || '');
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (query.get('download') === '1' || query.get('raw') === '1') {
          return streamFactoryStorageFile(req, res, facId, query, false);
        }
        const rel = String(query.get('path') || '');
        const info = factories.readStorageFile(facId, rel, runId);
        if (!info) return send(res, 404, { error:'File not found in factory storage.' });
        return send(res, 200, { file: { path: info.rel, size: info.size, modifiedAt: info.modifiedAt, editable: info.editable, mime: info.mime, content: info.content } });
      }
      if (req.method === 'POST') {
        const input = await body(req, PROMPT_BODY);
        const file = factories.writeStorageFile(facId, String(input.path || ''), String(input.content ?? ''), String(input.runId || runId));
        broadcast('factories', { factoryId: facId, runId: input.runId || runId });
        return send(res, 200, { file });
      }
      if (req.method === 'DELETE') {
        const rel = String(query.get('path') || '');
        const ok = factories.deleteStorageFile(facId, rel, runId);
        if (!ok) return send(res, 404, { error:'File not found in factory storage.' });
        broadcast('factories', { factoryId: facId, runId });
        return send(res, 200, { ok: true });
      }
    }
    const facStorageList = pathname.match(/^\/api\/factories\/([\w-]{1,40})\/storage$/);
    if (facStorageList && req.method === 'GET') {
      const query = new URL(req.url, 'http://x').searchParams;
      const runId = String(query.get('runId') || '');
      const listing = factories.listStorage(facStorageList[1], runId);
      if (!listing) return send(res, 404, { error:'Factory storage not found.' });
      return send(res, 200, listing);
    }
    const facDetail = pathname.match(/^\/api\/factories\/([\w-]{1,40})$/);
    if (facDetail) {
      const id = facDetail[1];
      if (req.method === 'GET') {
        const fac = factories.get(id);
        if (!fac) return send(res, 404, { error:'Factory not found.' });
        const storage = factories.listStorage(id) || { dir:'', files:[] };
        const facRuns = factories.allRuns().filter(r => r.factoryId === id).slice(0, 20).map(runSummary);
        return send(res, 200, { factory: factorySummary(fac, factories), storage, runs: facRuns });
      }
      if (req.method === 'PUT') {
        const updated = factories.update(id, await body(req));
        if (!updated) return send(res, 404, { error:'Factory not found.' });
        broadcast('factories', {});
        return send(res, 200, { factory: factorySummary(updated, factories) });
      }
      if (req.method === 'DELETE') {
        if (!factories.remove(id)) return send(res, 404, { error:'Factory not found.' });
        broadcast('factories', {});
        return send(res, 200, { ok: true });
      }
    }
    if (pathname === '/api/factory-runs' && req.method === 'GET') {
      refreshQueuedTasks(); syncFactories();
      return sendVersioned(req, res, { runs: factories.allRuns().slice(0, 40).map(runSummary) });
    }
    const facRunMsg = pathname.match(/^\/api\/factory-runs\/([\w-]{1,40})\/message$/);
    if (facRunMsg && req.method === 'POST') {
      const run = factories.getRun(facRunMsg[1]);
      if (!run) return send(res, 404, { error:'Factory run not found.' });
      try {
        const { status, value } = await messageFactoryOrchestrator(run, await body(req, PROMPT_BODY));
        return send(res, status, value);
      } catch (error) {
        return send(res, error.status || 400, { error: error.message });
      }
    }
    const facRunStop = pathname.match(/^\/api\/factory-runs\/([\w-]{1,40})\/stop$/);
    if (facRunStop && req.method === 'POST') {
      const run = factories.getRun(facRunStop[1]);
      if (!run) return send(res, 404, { error:'Factory run not found.' });
      const result = await stopFactoryRun(run);
      return send(res, 200, { ok: true, ...result, run: runSummary(run) });
    }
    const facRunStartAgent = pathname.match(/^\/api\/factory-runs\/([\w-]{1,40})\/agents\/([\w-]{1,40})\/start$/);
    if (facRunStartAgent && req.method === 'POST') {
      const run = factories.getRun(facRunStartAgent[1]);
      if (!run) return send(res, 404, { error:'Factory run not found.' });
      const input = await body(req, PROMPT_BODY);
      const msg = String(input.message || '').trim() || `Stand up for this factory run. Read TASK.md and BOARD.md in ${run.runStorageDir} and report readiness to the orchestrator.`;
      try {
        const { delegation } = await delegateFactoryAgent(run, { to: facRunStartAgent[2], message: msg, fromUser: true, steer: Boolean(input.steer) });
        return send(res, 201, { delegation, run: runSummary(run) });
      } catch (error) {
        return send(res, error.status || 400, { error: error.message });
      }
    }
    const facRunStopAgent = pathname.match(/^\/api\/factory-runs\/([\w-]{1,40})\/agents\/([\w-]{1,40})\/stop$/);
    if (facRunStopAgent && req.method === 'POST') {
      const run = factories.getRun(facRunStopAgent[1]);
      if (!run) return send(res, 404, { error:'Factory run not found.' });
      try {
        const result = await stopFactoryAgent(run, facRunStopAgent[2]);
        return send(res, 200, { ok: true, ...result, run: runSummary(run) });
      } catch (error) {
        return send(res, error.status || 400, { error: error.message });
      }
    }
    const facRunPatchAgent = pathname.match(/^\/api\/factory-runs\/([\w-]{1,40})\/agents\/([\w-]{1,40})$/);
    if (facRunPatchAgent && (req.method === 'PATCH' || req.method === 'POST')) {
      const run = factories.getRun(facRunPatchAgent[1]);
      if (!run) return send(res, 404, { error:'Factory run not found.' });
      try {
        const node = updateFactoryRunAgent(run, facRunPatchAgent[2], await body(req));
        return send(res, 200, { ok: true, node, run: runSummary(run) });
      } catch (error) {
        return send(res, error.status || 400, { error: error.message });
      }
    }
    const facRunFiles = pathname.match(/^\/api\/factory-runs\/([\w-]{1,40})\/(files|file)$/);
    if (facRunFiles && (req.method === 'GET' || (req.method === 'HEAD' && facRunFiles[2] === 'file'))) {
      const run = factories.getRun(facRunFiles[1]);
      const root = run?.cwd;
      if (!root || root === '/' || !fs.existsSync(root)) return send(res, 404, { error:'This factory run has no project folder on the Mac.' });
      if (facRunFiles[2] === 'files') return send(res, 200, { root:path.basename(root), ...listArtifacts(root) });
      const query = new URL(req.url, 'http://x').searchParams;
      const file = resolveInside(root, query.get('path'));
      if (!file) return send(res, 404, { error:'That file is not available.' });
      return sendFile(req, res, file, query.get('download') === '1');
    }
    const facRunDetail = pathname.match(/^\/api\/factory-runs\/([\w-]{1,40})$/);
    if (facRunDetail && req.method === 'GET') {
      refreshQueuedTasks(); syncFactories();
      const run = factories.getRun(facRunDetail[1]);
      if (!run) return send(res, 404, { error:'Factory run not found.' });
      const orchSession = run.orchestratorSessionId ? sessions().find(s => s.id === run.orchestratorSessionId) : null;
      const orchTask = run.orchestratorTaskId ? tasks.find(t => t.id === run.orchestratorTaskId) : null;
      const orchMessages = orchSession ? sessionMessages(orchSession) : [];
      const orchQueue = orchSession ? queue.forSession(orchSession.id).map(queueSummary) : [];
      const sharedStorage = factories.listStorage(run.factoryId) || { dir: run.storageDir, files: [] };
      const runStorage = factories.listStorage(run.factoryId, run.id) || { dir: run.runStorageDir, files: [] };
      return sendVersioned(req, res, {
        run: {
          ...runSummary(run),
          prompt: run.prompt,
          storageDir: run.storageDir,
          runStorageDir: run.runStorageDir,
          nodes: run.nodes,
          edges: run.edges,
          delegations: (run.delegations || []).slice(0, 60),
          logs: (run.logs || []).slice(0, 80),
        },
        orchestrator: {
          session: orchSession ? publicSession(orchSession) : null,
          task: orchTask ? publicTask(orchTask) : null,
          messages: orchMessages,
          queue: orchQueue,
        },
        storage: { shared: sharedStorage, run: runStorage },
      });
    }

    if (pathname === '/api/autoroute' && req.method === 'GET') return send(res, 200, { prefs:autoRoutePrefs(settings.autoRoute, harnesses) });
    if (pathname === '/api/autoroute' && req.method === 'POST') {
      const input = await body(req);
      settings = { ...settings, autoRoute:autoRoutePrefs({ off:input.off }, harnesses) }; saveSettings();
      return send(res, 200, { prefs:settings.autoRoute });
    }
    if (pathname === '/api/default-skip' && req.method === 'GET') return send(res, 200, { prefs:defaultSkipPrefs(settings.defaultSkip) });
    if (pathname === '/api/default-skip' && req.method === 'POST') {
      const input = await body(req);
      const next = defaultSkipPrefs(settings.defaultSkip);
      for (const h of SKIPPABLE_HARNESSES) if (input[h] !== undefined) next[h] = Boolean(input[h]);
      settings = { ...settings, defaultSkip:next }; saveSettings();
      return send(res, 200, { prefs:next });
    }
    if (pathname === '/api/push/prefs' && req.method === 'POST') {
      const input = await body(req);
      settings = { ...settings, notify:{ finished:input.finished !== false, asking:input.asking !== false } }; saveSettings();
      return send(res, 200, { prefs:notifyPrefs() });
    }
    // A session on another device ("<device>:<harness>:<id>"): its terminal, files, changes and End session come from that device.
    const remoteTerminal = pathname.match(/^\/api\/sessions\/([^/]+)\/terminal$/);
    if (remoteTerminal && mesh.splitDevice(decodeURIComponent(remoteTerminal[1])).device) {
      const { device, id } = mesh.splitDevice(decodeURIComponent(remoteTerminal[1]));
      try {
        if (req.method === 'GET') {
          const askOnly = new URL(req.url, 'http://x').searchParams.get('ask') === '1';
          const data = await mesh.peerSessionJson(device, id, 'terminal', askOnly ? '?ask=1' : '', { timeout:15000 });
          return sendVersioned(req, res, data);
        }
        if (req.method === 'POST') {
          const input = await body(req);
          const data = await mesh.peerSessionJson(device, id, 'terminal', '', { method:'POST', json:input, timeout:30000 });
          return send(res, 200, data);
        }
        return send(res, 405, { error:'Not allowed.' });
      } catch (error) {
        const status = error.status && error.status < 600 ? error.status : 502;
        if (status === 404 && error.message === 'Not found.') {
          return send(res, 501, { error:`Update Shed on ${device} to view its terminal.` });
        }
        return send(res, status, error.data && typeof error.data === 'object' ? error.data : { error:error.message });
      }
    }
    const remoteExtra = pathname.match(/^\/api\/sessions\/([^/]+)\/(files|file|changes|diff|end)$/);
    if (remoteExtra && mesh.splitDevice(decodeURIComponent(remoteExtra[1])).device) {
      const { device, id } = mesh.splitDevice(decodeURIComponent(remoteExtra[1]));
      try { return await mesh.proxySession(req, res, device, id, remoteExtra[2], new URL(req.url, 'http://x').search.replace(/([?&])v=[^&]*&?/, '$1').replace(/[?&]$/, '')); }
      catch (error) { return send(res, error.status && error.status < 600 ? error.status : 502, { error:error.message }); }
    }
    // Files an agent made in its project folder: listed for a session or task, streamed only from inside that folder.
    const filesMatch = pathname.match(/^\/api\/(sessions|tasks)\/(.+)\/(files|file)$/);
    if (filesMatch && (req.method === 'GET' || (req.method === 'HEAD' && filesMatch[3] === 'file'))) {
      const id = decodeURIComponent(filesMatch[2]);
      const owner = filesMatch[1] === 'sessions' ? sessions().find(s => s.id === id) : tasks.find(t => t.id === id);
      const root = owner?.cwd;
      if (!root || root === '/' || !fs.existsSync(root)) return send(res, 404, { error:'This session has no project folder on the Mac.' });
      if (filesMatch[3] === 'files') return send(res, 200, { root:path.basename(root), ...listArtifacts(root) });
      const query = new URL(req.url, 'http://x').searchParams;
      const file = resolveInside(root, query.get('path'));
      if (!file) return send(res, 404, { error:'That file is not available.' });
      return sendFile(req, res, file, query.get('download') === '1');
    }
    // Git for developers: what a session changed (uncommitted or whole branch), diffs, checkpoints, scripts, and shipping.
    const cpActionMatch = pathname.match(/^\/api\/sessions\/(.+)\/checkpoints\/(cp-[a-f0-9]+)\/(changes|diff|revert)$/);
    if (cpActionMatch) {
      const session = sessions().find(s => s.id === decodeURIComponent(cpActionMatch[1]));
      const cwd = session?.cwd, cpId = cpActionMatch[2], action = cpActionMatch[3], query = new URL(req.url, 'http://x').searchParams;
      if (!cwd || cwd === '/' || !fs.existsSync(cwd)) return send(res, 404, { error:'This session has no project folder on the Mac.' });
      const cp = checkpoints.get(cpId);
      const root = await repoRoot(cwd);
      if (!cp || (root && cp.root !== root)) return send(res, 404, { error:'Checkpoint not found for this project.' });
      if (action === 'changes' && req.method === 'GET') {
        const toId = query.get('to') || '';
        const toCp = toId && toId !== 'working' ? checkpoints.get(toId) : null;
        return send(res, 200, await checkpointChanges(cwd, cp.commit, toCp?.commit || ''));
      }
      if (action === 'diff' && req.method === 'GET') {
        const toId = query.get('to') || '';
        const toCp = toId && toId !== 'working' ? checkpoints.get(toId) : null;
        return send(res, 200, await checkpointFileDiff(cwd, cp.commit, toCp?.commit || '', String(query.get('path') || '')));
      }
      if (action === 'revert' && req.method === 'POST') {
        if (gitBusy.has(cwd)) return send(res, 409, { error:'Git is already busy with this project. Try again in a moment.' });
        gitBusy.add(cwd);
        try {
          const backup = await captureCheckpoint(cwd, { sessionId:session.id, label:`Backup before rewind to "${cp.label}"`, kind:'pre-revert' }).catch(() => null);
          if (backup) checkpoints.add(backup);
          await revertToCheckpoint(cwd, cp.commit);
          return send(res, 200, { ok:true, reverted:cp, backup, changes:await gitChanges(cwd), checkpoints:checkpoints.forSession(session.id, root) });
        } finally { gitBusy.delete(cwd); }
      }
      return send(res, 405, { error:'Not allowed.' });
    }
    const cpListMatch = pathname.match(/^\/api\/sessions\/(.+)\/checkpoints$/);
    if (cpListMatch) {
      const session = sessions().find(s => s.id === decodeURIComponent(cpListMatch[1]));
      const cwd = session?.cwd;
      if (!cwd || cwd === '/' || !fs.existsSync(cwd)) return send(res, 404, { error:'This session has no project folder on the Mac.' });
      const root = await repoRoot(cwd);
      if (req.method === 'GET') return send(res, 200, { repo:Boolean(root), checkpoints:root ? checkpoints.forSession(session.id, root) : [] });
      if (req.method === 'POST') {
        if (!root) return send(res, 400, { error:'This folder is not a git repository.' });
        const input = await body(req);
        const cp = await captureCheckpoint(cwd, { sessionId:session.id, label:String(input.label || 'Manual checkpoint').trim().slice(0, 120) || 'Manual checkpoint', kind:'manual' });
        if (cp) checkpoints.add(cp);
        return send(res, 201, { checkpoint:cp, checkpoints:checkpoints.forSession(session.id, root) });
      }
      return send(res, 405, { error:'Not allowed.' });
    }
    // Per-project quick scripts (test, lint, build, or custom .shed.yaml scripts) run in the session's folder.
    const scriptsMatch = pathname.match(/^\/api\/sessions\/(.+)\/scripts(\/run)?$/);
    if (scriptsMatch) {
      const session = sessions().find(s => s.id === decodeURIComponent(scriptsMatch[1]));
      const cwd = session?.cwd;
      if (!cwd || cwd === '/' || !fs.existsSync(cwd)) return send(res, 404, { error:'This session has no project folder on the Mac.' });
      if (!scriptsMatch[2] && req.method === 'GET') {
        return send(res, 200, { scripts:discoverScripts(cwd), runs:scriptResultsFor(cwd) });
      }
      if (scriptsMatch[2] === '/run' && req.method === 'POST') {
        const input = await body(req);
        const result = await runProjectScript(cwd, String(input.id || ''));
        return send(res, 200, { result, runs:scriptResultsFor(cwd) });
      }
      return send(res, 405, { error:'Not allowed.' });
    }
    // Universal per-session follow-up queue & mid-run steering.
    const queueCancelMatch = pathname.match(/^\/api\/queue\/(q-[a-f0-9]+)$/);
    if (queueCancelMatch && req.method === 'DELETE') {
      const removed = queue.cancel(queueCancelMatch[1]);
      if (!removed) return send(res, 404, { error:'Queued message not found.' });
      broadcast('queue', { sessionId:removed.sessionId });
      return send(res, 200, { ok:true, items:queue.forSession(removed.sessionId).map(queueSummary) });
    }
    const sessionQueueMatch = pathname.match(/^\/api\/sessions\/(.+)\/(queue|steer)$/);
    if (sessionQueueMatch) {
      const sid = decodeURIComponent(sessionQueueMatch[1]), kind = sessionQueueMatch[2];
      const session = sessions(true).find(s => s.id === sid);
      if (!session) return send(res, 404, { error:'Session not found.' });
      if (kind === 'queue' && req.method === 'GET') return send(res, 200, { items:queue.forSession(sid).map(queueSummary) });
      if (kind === 'queue' && req.method === 'POST') {
        const input = await body(req, PROMPT_BODY);
        const attachmentIds = Array.isArray(input.attachments) ? input.attachments.filter(id => typeof id === 'string' && UPLOAD_ID.test(id)).slice(0, 10) : [];
        const item = queue.enqueue({ sessionId:sid, prompt:input.prompt, mode:input.mode, model:input.model, followup:input.followup, attachments:attachmentIds, ...(input.skipPermissions !== undefined ? { skipPermissions:Boolean(input.skipPermissions) } : {}) });
        broadcast('queue', { sessionId:sid });
        // If the session is already idle, drain immediately!
        drainQueue(sid).catch(() => {});
        return send(res, 201, { item:queueSummary(item), items:queue.forSession(sid).map(queueSummary) });
      }
      if (kind === 'steer' && req.method === 'POST') {
        const input = await body(req, PROMPT_BODY);
        let prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
        let mode = input.mode === 'plan' ? 'plan' : 'build';
        let modelChoice = typeof input.model === 'string' ? input.model : '';
        let attachments = Array.isArray(input.attachments) ? input.attachments.filter(id => typeof id === 'string' && UPLOAD_ID.test(id)).slice(0, 10) : [];
        let skipPermissions = input.skipPermissions !== undefined ? Boolean(input.skipPermissions) : undefined;
        if (input.queueId) {
          const qItem = queue.get(String(input.queueId));
          if (!qItem || qItem.sessionId !== sid) return send(res, 404, { error:'Queued message is no longer pending for this session.' });
          const promoted = queue.takeById(String(input.queueId));
          if (!promoted) return send(res, 404, { error:'Queued message is no longer pending.' });
          prompt = promoted.prompt; mode = promoted.mode || 'build'; modelChoice = promoted.model || ''; attachments = promoted.attachments || [];
          if (promoted.skipPermissions !== undefined) skipPermissions = Boolean(promoted.skipPermissions);
          broadcast('queue', { sessionId:sid });
        }
        if (!prompt) return send(res, 400, { error:'Write a steering message first.' });
        // Interrupt an active turn first so the steering message lands immediately.
        const runningTask = tasks.find(t => t.sessionId === sid && active.has(t.id));
        if (runningTask) {
          const child = active.get(runningTask.id);
          updateTask(runningTask, { status:'cancelling' });
          child?.kill('SIGTERM');
          await new Promise(resolve => setTimeout(resolve, 250));
          active.delete(runningTask.id);
          updateTask(runningTask, { status:'cancelled', error:'Interrupted for mid-run steering.', updatedAt:new Date().toISOString() });
        } else if (session.liveState === 'working' && session.tty) {
          await typeIntoTerminalAsync(session.tty, '\u0003', { agent:cliProcessNames(session.harness) }).catch(() => {});
          await new Promise(resolve => setTimeout(resolve, 400));
        } else if (session.liveState === 'working' && session.harness === 'codex' && !session.tty) {
          await interruptCodexThread(session.nativeId).catch(() => {});
        }
        cancelSessionTasks(sid, 'Interrupted for mid-run steering.');
        const { input:planned, route, cwd, model } = await planTask({ prompt, agentPrompt:mode === 'plan' ? planModePrompt(prompt) : steerPrompt(prompt), mode, sessionId:sid, followup:'stay', harness:'auto', model:modelChoice, newSession:false, attachments, attachmentPaths:[], ...(skipPermissions !== undefined ? { skipPermissions } : {}) });
        const targetCwd = route.session?.cwd || cwd;
        if (mode !== 'plan' && targetCwd) {
          const cp = await captureCheckpoint(targetCwd, { sessionId:sid, label:`Before steer: ${titleFor(prompt)}`, kind:'pre-turn' }).catch(() => null);
          if (cp) checkpoints.add(cp);
        }
        const task = startTask({ ...planned, mode }, route, model, cwd);
        if (active.has(task.id)) active.get(task.id).shedSessionId = sid;
        return send(res, 201, { task:publicTask(task) });
      }
      return send(res, 405, { error:'Not allowed.' });
    }
    const gitMatch = pathname.match(/^\/api\/sessions\/(.+)\/(changes|diff|git|pr|check-logs)$/);
    if (gitMatch) {
      const session = sessions().find(s => s.id === decodeURIComponent(gitMatch[1]));
      const cwd = session?.cwd, kind = gitMatch[2], query = new URL(req.url, 'http://x').searchParams;
      if (!cwd || cwd === '/' || !fs.existsSync(cwd)) return send(res, 404, { error:'This session has no project folder on the Mac.' });
      const scope = query.get('scope') === 'branch' ? 'branch' : 'uncommitted';
      if (kind === 'changes' && req.method === 'GET') return sendVersioned(req, res, scope === 'branch' ? await branchChanges(cwd) : await gitChanges(cwd));
      if (kind === 'diff' && req.method === 'GET') return send(res, 200, scope === 'branch' ? await branchFileDiff(cwd, String(query.get('path') || '')) : await fileDiff(cwd, String(query.get('path') || '')));
      if (kind === 'pr' && req.method === 'GET') return send(res, 200, { pr:await pullRequest(cwd, { fresh:query.get('fresh') === '1' }) });
      if (kind === 'check-logs' && req.method === 'GET') {
        const { pr, failed, logs } = await failedCheckLogs(cwd);
        const prompt = `The checks on pull request #${pr.number} failed: ${failed.map(c => c.name).join(', ')}. Find the cause and fix it, then commit and push.\n\n${logs.map(log => `\`\`\`\n${log}\n\`\`\``).join('\n\n')}`;
        return send(res, 200, { prompt, failed:failed.map(c => c.name) });
      }
      if (kind === 'git' && req.method === 'POST') return send(res, 200, await gitAction(session, await body(req)));
      return send(res, 405, { error:'Not allowed.' });
    }
    const loginMatch = pathname.match(/^\/api\/harnesses\/([a-z]+)\/(login|terminal)$/);
    if (loginMatch && loginCommands[loginMatch[1]]) {
      const name = loginMatch[1];
      if (loginMatch[2] === 'login' && req.method === 'POST') {
        if (!available[name]) return send(res, 400, { error:`${name} is not installed on this Mac.` });
        const existing = loginTerminals.get(name);
        if (existing && (await readTerminalAsync(existing, 1)) !== null && agentInForeground(existing, [...cliProcessNames(name), 'node'])) return send(res, 200, { tty:existing });
        const tty = await openTerminalAsync(os.homedir(), loginCommands[name]);
        loginTerminals.set(name, tty);
        return send(res, 200, { tty });
      }
      const tty = loginTerminals.get(name);
      if (!tty) return send(res, 404, { error:'No sign-in window is open for this harness.' });
      if (req.method === 'GET') {
        const text = await readTerminalAsync(tty);
        if (text === null) { loginTerminals.delete(name); return send(res, 404, { error:'The sign-in window was closed.' }); }
        return sendVersioned(req, res, terminalReading(req, tty, text, name));
      }
      if (req.method === 'POST') {
        const input = await body(req);
        if (!agentInForeground(tty, [...cliProcessNames(name), 'node'])) return send(res, 409, { error:'The sign-in has finished in that window, so Shed will not type into it.' });
        if (await answerTerminal(res, tty, input, [...cliProcessNames(name), 'node'])) return;
        if (typeof input.text !== 'string' || input.text.length > 4000) return send(res, 400, { error:'Send up to 4,000 characters.' });
        await typeIntoTerminalAsync(tty, input.text);
        return send(res, 200, { ok:true });
      }
    }
    // A task's own Terminal window (for example a new session still answering a startup question).
    const taskTerminal = pathname.match(/^\/api\/tasks\/([\w-]+)\/terminal$/);
    if (taskTerminal) {
      const task = tasks.find(t => t.id === taskTerminal[1]);
      if (!task?.tty) return send(res, 404, { error:'This task has no Terminal window.' });
      if (req.method === 'GET') {
        const text = await readTerminalAsync(task.tty);
        return text === null ? send(res, 404, { error:'That Terminal window is closed.' }) : sendVersioned(req, res, terminalReading(req, task.tty, text, task.harness));
      }
      if (req.method === 'POST') {
        const input = await body(req);
        if (!agentInForeground(task.tty, [...cliProcessNames(task.harness), 'node'])) return send(res, 409, { error:`${task.harness} is no longer running in that Terminal window.` });
        if (await answerTerminal(res, task.tty, input, [...cliProcessNames(task.harness), 'node'])) return;
        if (!CONTROL_KEYS.includes(input.text)) return send(res, 400, { error:'Only the terminal control keys can be sent here.' });
        await typeIntoTerminalAsync(task.tty, input.text);
        return send(res, 200, { ok:true });
      }
    }
    const terminalMatch = pathname.match(/^\/api\/sessions\/(.+)\/terminal$/);
    if (terminalMatch) {
      // The cached list (refreshed every 10 seconds) is enough here; a full rescan would block the server on every 2-second poll.
      const wanted = decodeURIComponent(terminalMatch[1]);
      let session = sessions().find(s => s.id === wanted);
      if (!session?.tty) session = sessions(true).find(s => s.id === wanted);
      if (!session) return send(res, 404, { error:'Session not found.' });
      if (!session.tty) return send(res, 404, { error:'This session is not open in a Terminal tab.' });
      if (req.method === 'GET') {
        const text = await readTerminalAsync(session.tty);
        return text === null ? send(res, 404, { error:'That Terminal tab is no longer open.' }) : sendVersioned(req, res, terminalReading(req, session.tty, text, session.harness));
      }
      if (req.method === 'POST') {
        const input = await body(req);
        // Only the on-screen control keys or a listed option, and only while the agent is the foreground program: never free text into a shell.
        if (!agentInForeground(session.tty, cliProcessNames(session.harness))) return send(res, 409, { error:`${session.harness} is no longer running in that Terminal tab.` });
        if (await answerTerminal(res, session.tty, input, cliProcessNames(session.harness))) return;
        if (!CONTROL_KEYS.includes(input.text)) return send(res, 400, { error:'Only the terminal control keys can be sent here. Send messages from the message box.' });
        await typeIntoTerminalAsync(session.tty, input.text);
        return send(res, 200, { ok:true });
      }
    }
    // Changing an open Claude or Antigravity session's permission mode.
    // Claude cycles with Shift+Tab (or restarts with --dangerously-skip-permissions if started without allow-skip).
    // Antigravity takes --dangerously-skip-permissions / --mode as CLI startup flags, so switching restarts agy in the same tab with --conversation.
    const permMatch = pathname.match(/^\/api\/sessions\/(.+)\/permissions$/);
    if (permMatch && req.method === 'POST') {
      const input = await body(req);
      const target = input.mode;
      if (!['ask', 'edits', 'plan', 'auto', 'skip'].includes(target)) return send(res, 400, { error:'That mode can\'t be chosen from Shed.' });
      const session = sessions(true).find(s => s.id === decodeURIComponent(permMatch[1]));
      if (!session || !['claude', 'antigravity'].includes(session.harness) || !session.tty) return send(res, 409, { error:'Only Claude or Antigravity sessions open in a Terminal window can change mode here.' });
      if (session.harness === 'antigravity') {
        if (target === 'ask') return send(res, 400, { error:'Antigravity supports plan, edits, auto, or skip (no ask mode).' });
        const procNames = cliProcessNames('antigravity');
        if (!agentInForeground(session.tty, procNames)) return send(res, 409, { error:'Antigravity is no longer running in that Terminal tab.' });
        const screen = await readTerminalAsync(session.tty, 18) || '';
        const parsed = parseTerminalScreen(screen, 'antigravity');
        const pid = pidOnTty(session.tty, procNames, { fresh:true });
        const cliMode = cliPermissionMode(pid, { fresh:true });
        const current = cliMode === 'skip' ? 'skip' : parsed.mode || cliMode || 'ask';
        if (current === target) return send(res, 200, { ok:true, mode:target });
        if (parsed.asking) return send(res, 409, { error:'Antigravity is asking something. Answer it in the chat first.' });
        if (session.liveState === 'working' || parsed.active) return send(res, 409, { error:'Antigravity is in the middle of a reply. Wait for it to finish, or Stop it, then try again.' });
        if (input.restart !== true) return send(res, 409, { error:'Changing Antigravity permission mode restarts agy in this Terminal tab (your conversation carries on).', mode:current, restart:true });
        const result = await endAgent(endTarget(session) || {});
        if (!result.stopped) return send(res, 409, { error:'Antigravity did not stop. Close its Terminal window on the Mac.' });
        cancelSessionTasks(session.id, target === 'skip' ? 'Restarted with permissions skipped.' : 'Restarted with updated permissions.');
        const model = /^[\w.:\[\]-]{1,80}$/.test(session.currentModel || '') ? ['--model', session.currentModel] : [];
        const modeArgs = target === 'skip' ? ['--dangerously-skip-permissions'] : target === 'auto' ? ['--mode', 'auto'] : target === 'edits' ? ['--mode', 'accept-edits'] : target === 'plan' ? ['--mode', 'plan'] : [];
        await runInTab(session.tty, session.cwd || os.homedir(), ['agy', '--conversation', session.nativeId, '--settings', '{"altScreenMode":"never"}', ...model, ...modeArgs]);
        let newPid = null, mode = '';
        for (let waited = 0; waited < 12000; waited += 1000) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          newPid = pidOnTty(session.tty, procNames, { fresh:true });
          if (!newPid) continue;
          const nextCli = cliPermissionMode(newPid, { fresh:true });
          if (target === 'skip') { if (nextCli === 'skip') { mode = 'skip'; break; } continue; }
          if (nextCli === target) { mode = target; break; }
          const nextScreen = parseTerminalScreen(await readTerminalAsync(session.tty, 18) || '', 'antigravity');
          mode = nextScreen.mode || (target === 'ask' && !nextCli ? 'ask' : '');
          if (mode === target) break;
        }
        sessions(true); broadcast('sessions', {});
        if (mode === target || (newPid && target === 'ask' && !cliPermissionMode(newPid, { fresh:true }))) return send(res, 200, { ok:true, mode:target, restarted:true });
        return send(res, 409, { error:`Antigravity was restarted${target === 'skip' ? ' with permissions skipped' : ''}, but Shed can't see it ready yet. Check the Terminal tab.`, mode });
      }
      if (!agentInForeground(session.tty, 'claude')) return send(res, 409, { error:'Claude is no longer running in that Terminal tab.' });
      let screen = await readTerminalAsync(session.tty, 14) || '';
      if (parseTerminalScreen(screen, 'claude').asking || Boolean(parseMenu(screen))) return send(res, 409, { error:'Claude is asking something. Answer it in the chat first.' });
      if (/\n\s*❯ *\S/.test(screen)) return send(res, 409, { error:'There is unsent text on the Terminal\'s input line. Clear it on the Mac first.' });
      const start = footerMode(screen);
      if (!start) return send(res, 409, { error:'Shed can\'t read Claude\'s mode from its Terminal right now. Try again in a moment.' });
      // Shift+Tab steps through the modes Claude offers. If the one asked for never comes up, step on round to where it began.
      const press = async () => { await typeIntoTerminalAsync(session.tty, '\u001b[Z'); await new Promise(resolve => setTimeout(resolve, 800)); return footerMode(await readTerminalAsync(session.tty, 14) || ''); };
      let mode = start;
      // Skip is only in the cycle when Claude's command line offers it; without that, stepping through can't reach it.
      if (target === 'skip' && start !== 'skip' && input.restart !== true && !canSkipPermissions(claudeLiveSessions().get(session.nativeId)?.pid)) return send(res, 409, { error:'This session was started without the option to skip permissions.', mode:start, restart:true });
      const restart = target === 'skip' && input.restart === true && start !== 'skip';
      // A restart is asked for only after the cycle was already tried, so it isn't stepped through again.
      if (!restart) {
        for (let presses = 0; mode !== target && presses < 5; presses++) mode = await press();
        for (let presses = 0; mode !== target && mode !== start && presses < 5; presses++) mode = await press();
      }
      if (restart) {
        if (session.liveState === 'working' || activeOnScreen(screen)) return send(res, 409, { error:'Claude is in the middle of a reply. Wait for it to finish, or Stop it, then try again.' });
        const result = await endAgent(endTarget(session) || {});
        if (!result.stopped) return send(res, 409, { error:'Claude did not stop. Close its Terminal window on the Mac.' });
        cancelSessionTasks(session.id, 'Restarted with permissions skipped.');
        const model = /^[\w.:\[\]-]{1,80}$/.test(session.currentModel || '') ? ['--model', session.currentModel] : [];
        await runInTab(session.tty, session.cwd || os.homedir(), ['claude', '--resume', session.nativeId, ...model, '--dangerously-skip-permissions']);
        for (let waited = 0; mode !== 'skip' && waited < 12000; waited += 1000) { await new Promise(resolve => setTimeout(resolve, 1000)); mode = footerMode(await readTerminalAsync(session.tty, 14) || ''); }
        sessions(true); broadcast('sessions', {});
        if (mode === 'skip') return send(res, 200, { ok:true, mode, restarted:true });
        return send(res, 409, { error:'Claude was restarted with permissions skipped, but Shed can\'t see it ready yet. Check the Terminal tab.', mode });
      }
      sessions(true); broadcast('sessions', {});
      if (mode === target) return send(res, 200, { ok:true, mode });
      if (target === 'skip') return send(res, 409, { error:'This session was started without the option to skip permissions.', mode, restart:true });
      return send(res, 409, { error:'Claude doesn\'t offer that mode in this session, so it was left as it was.', mode });
    }
    const endMatch = pathname.match(/^\/api\/sessions\/(.+)\/end$/);
    if (endMatch && req.method === 'POST') {
      const session = sessions(true).find(s => s.id === decodeURIComponent(endMatch[1]));
      if (!session) return send(res, 404, { error:'Session not found.' });
      const target = endTarget(session);
      if (!target) return send(res, 409, { error:'This session is not running anything Shed can end.' });
      const result = await endAgent(target);
      cancelSessionTasks(session.id, 'Session ended from Shed.');
      sessions(true); broadcast('sessions', {});
      if (!result.stopped) return send(res, 409, { error:`${label[session.harness] || session.harness} did not stop. Close its Terminal window on the Mac.` });
      return send(res, 200, { ok:true, forced:Boolean(result.forced), mode:result.mode || 'ended' });
    }
    if (pathname.startsWith('/api/sessions/') && req.method === 'GET') {
      const id = decodeURIComponent(pathname.slice('/api/sessions/'.length));
      const session = sessions().find(s => s.id === id);
      // Whether the drawer offers "End session": something Shed can stop is running for it.
      const canEnd = canEndSession(session);
      return session ? sendVersioned(req, res, { session:{ ...publicSession(session), canEnd }, messages: sessionMessages(session) }) : send(res, 404, { error: 'Session not found.' });
    }
    if (pathname === '/api/route' && req.method === 'POST') {
      const input = await body(req, PROMPT_BODY);
      if (!input.prompt || typeof input.prompt !== 'string') return send(res, 400, { error: 'Enter a prompt.' });
      const { route, cwd } = await routeInput(input, true);
      const selectedHarness = route.session?.harness || route.harness;
      const model = await decideModel(input.prompt, selectedHarness, modelConfig(selectedHarness, settings.modelRouting), { preview:true, override:input.model || '', session:route.session });
      const ranked = rankSessions(input.prompt, sessions().filter(s => !s.hidden && (!cwd || s.cwd === cwd || s.project === cwd) && (s.harness !== 'gemini' || Boolean(s.cwd)) && (input.harness && input.harness !== 'auto' ? s.harness === input.harness : harnessHealth()[s.harness]?.state === 'ready')), input.harness || 'auto').slice(0, 3);
      return send(res, 200, { route: { session: route.session && publicSession(route.session), harness:selectedHarness, reason: route.reason, confidence: route.confidence, source: 'local preview', model:model.model, modelReason:model.reason }, suggestions: ranked.map(x => ({ session: publicSession(x.session), score: x.score, reason: x.reason })) });
    }
    if (pathname === '/api/followup-preview' && req.method === 'POST') {
      const input = await body(req, PROMPT_BODY);
      if (typeof input.prompt !== 'string' || !input.prompt.trim() || !input.sessionId) return send(res, 400, { error: 'Enter a follow-up for a session.' });
      const { route, model } = await planTask({ ...input, harness:'auto', newSession:false });
      return send(res, 200, { route: { harness:route.session?.harness || route.harness, handoff:Boolean(route.handoff), reason:route.reason, fallbackReason:route.fallbackReason || '', confidence:route.score ?? null, source:route.source, model:model.model, modelSource:model.source, modelReason:model.reason } });
    }
    if (pathname === '/api/tasks' && req.method === 'GET') { refreshQueuedTasks(); syncExchanges(); syncComparisons(); syncFactories(); return sendVersioned(req, res, { tasks: tasks.slice(0, 60).map(taskSummary), exchanges:exchanges.all().slice(0, 40).map(exchangeSummary) }); }
    // Introducing two sessions: the first is told how to reach the second, with the person's note on what to work out.
    if (pathname === '/api/exchanges/introduce' && req.method === 'POST') {
      const input = await body(req);
      const list = sessions(true);
      const from = list.find(s => s.id === input.from), to = list.find(s => s.id === input.to);
      const note = typeof input.note === 'string' ? input.note.slice(0, 4000) : '';
      const why = !from || !to ? 'Pick two open sessions.' : from.id === to.id ? 'Pick a different session to talk to.' : [from, to].some(s => s.liveState === 'history') ? 'Both sessions need to be open.' : [from, to].some(s => !canTalk(s)) ? 'Only Claude, Codex and Antigravity CLI sessions can talk to each other for now.' : '';
      if (why) return send(res, 400, { error:why });
      const { exchange } = await sendExchange({ kind:'intro', from, to, message:note, prompt:`↔ Talk to ${label[to.harness] || to.harness} · ${projectLabel(to.cwd)}${note ? `: ${note}` : ''}`, agentPrompt:introductionPrompt(to, note, shedCli), target:from });
      return send(res, 201, { exchange:exchangeSummary(exchange) });
    }
    // Attachments: the file is the request body; its name comes in X-File-Name (URI-encoded).
    if (pathname === '/api/uploads' && req.method === 'POST') {
      let name = '';
      try { name = decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch { name = ''; }
      try { return send(res, 201, await uploads.stage(req, name)); }
      catch (error) { return send(res, error.status || 400, { error:error.message }); }
    }
    const uploadMatch = pathname.match(/^\/api\/uploads\/([\w-]+)$/);
    if (uploadMatch && req.method === 'DELETE') { uploads.discard(uploadMatch[1]); return send(res, 200, { ok:true }); }
    if (pathname === '/api/tasks' && req.method === 'POST') { const { status, value } = await createTask({ ...await body(req, PROMPT_BODY), anyCwd:false }); return send(res, status, value?.task ? { ...value, task:publicTask(value.task) } : value); }
    if (pathname.startsWith('/api/tasks/') && req.method === 'GET') {
      refreshQueuedTasks();
      const task = tasks.find(t => t.id === pathname.slice('/api/tasks/'.length));
      return task ? sendVersioned(req, res, { task:publicTask(task) }) : send(res, 404, { error: 'Task not found.' });
    }
    if (pathname.endsWith('/cancel') && pathname.startsWith('/api/tasks/') && req.method === 'POST') {
      const { status, value } = await cancelTask(pathname.split('/')[3]);
      return send(res, status, value);
    }
    return send(res, 404, { error: 'Not found.' });
  } catch (error) { return send(res, 400, { error: error.message || 'Request failed.' }); }
});

server.listen(port, host, () => {
  console.log(`\nShed is ready at http://localhost:${port}`);
  if (lanEnabled) { for (const addresses of Object.values(os.networkInterfaces())) for (const address of addresses || []) if (address.family === 'IPv4' && !address.internal) console.log(`Phone on this network (plain http): http://${address.address}:${port}`); }
  else console.log('Wi-Fi access is off: phones connect through the secure link. Set SHED_LAN=1 to allow plain http on this network.');
  console.log('Sign in with the password set from the Mac browser.\n');
  console.log(`Harnesses: ${Object.entries(available).map(([name, yes]) => `${name} ${yes ? 'ready' : 'view only'}`).join(' · ')}`);
  checkHealth().catch(error => console.error(`Harness health check failed: ${error.message}`));
  // Warm-up, so no phone request pays a first-time cost: the app's files compressed, the Terminal helper running,
  // and the git root of every open session's folder known.
  setImmediate(() => {
    const publicFiles = fs.readdirSync(publicDir);
    const warmNext = () => {
      const name = publicFiles.shift();
      if (name) { staticEntry(path.join(publicDir, name)); setTimeout(warmNext, 100).unref(); }
    };
    setTimeout(warmNext, 1200).unref();
    if (process.env.SHED_TERMINAL_WORKER !== '0' && process.platform === 'darwin') readTerminalAsync('/dev/ttys-warmup', 1).catch(() => {});
    for (const session of sessions().filter(s => s.liveState !== 'history' && s.cwd)) repoRoot(session.cwd).catch(() => {});
  });
  setInterval(() => checkHealth().catch(error => console.error(`Harness health check failed: ${error.message}`)), 60000).unref();
  watchAndNotify().catch(error => console.error(`Notify check failed: ${error.message}`));
  setInterval(() => {
    try { sessions(true); } catch (error) { console.error(`Sessions refresh failed: ${error.message}`); }
    watchAndNotify().catch(error => console.error(`Notify check failed: ${error.message}`));
    try { syncFactories(); } catch (error) { console.error(`Factory sync failed: ${error.message}`); }
    drainQueue().catch(() => {});
  }, 10000).unref();
  let lastRemoteKey = JSON.stringify(remoteStatus());
  setInterval(() => {
    const status = remoteStatus(), key = JSON.stringify(status);
    if (key !== lastRemoteKey) { lastRemoteKey = key; broadcast('remote', status); }
  }, 3000).unref();
  setInterval(() => autoCloseIdle().catch(error => console.error(`Auto-close failed: ${error.message}`)), 600000).unref();
  if (process.env.SHED_MESH !== '0') mesh.start();
});
