import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadWorktreeConfig, cleanChildEnv } from './worktree-config.js';

// Per-project quick scripts runner (tests, lint, typecheck, build, or custom .shed.yaml scripts).
// Only executes named scripts discovered from the repo's own .shed.yaml / .shed.json / package.json —
// never accepts arbitrary shell strings over HTTP.

const LONG_RUNNING = /^(dev|start|serve|watch|preview|storybook|tunnel)$/i;
const PRIORITY = ['test', 'test:unit', 'lint', 'typecheck', 'check', 'build', 'format', 'test:latency'];
const DEFAULT_TIMEOUT = 90000;

export function discoverScripts(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const scripts = [];
  const seen = new Set();

  // 1. Explicit scripts from .shed.yaml / .shed.json
  const cfg = loadWorktreeConfig(cwd);
  if (cfg.namedScripts && typeof cfg.namedScripts === 'object') {
    for (const [name, command] of Object.entries(cfg.namedScripts)) {
      if (!name || !command || seen.has(name)) continue;
      seen.add(name);
      scripts.push({ id: `cfg:${name}`, name, command, source: cfg.source || 'config' });
    }
  }

  // 2. package.json scripts (skipping long-running dev servers so mobile taps don't hang)
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const entries = Object.entries(pkg.scripts || {}).filter(([name, cmd]) => typeof cmd === 'string' && cmd.trim() && !LONG_RUNNING.test(name));
      entries.sort(([a], [b]) => {
        const ia = PRIORITY.indexOf(a), ib = PRIORITY.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
      });
      for (const [name, command] of entries) {
        if (seen.has(name)) continue;
        seen.add(name);
        scripts.push({ id: `npm:${name}`, name, command, source: 'package.json' });
      }
    } catch { /* ignore malformed package.json */ }
  }

  return scripts.slice(0, 16);
}

const lastRuns = new Map(); // key: `${cwd}\0${id}` -> result
const runningScripts = new Set(); // key: `${cwd}\0${id}`

export function scriptResultsFor(cwd) {
  const out = {};
  const prefix = `${cwd}\0`;
  for (const [key, val] of lastRuns) {
    if (key.startsWith(prefix)) out[key.slice(prefix.length)] = val;
  }
  return out;
}

export function runProjectScript(cwd, scriptId, { timeout = DEFAULT_TIMEOUT } = {}) {
  const found = discoverScripts(cwd).find(s => s.id === scriptId);
  if (!found) return Promise.reject(new Error('That script is not defined in this project.'));
  const key = `${cwd}\0${found.id}`;
  if (runningScripts.has(key)) return Promise.reject(Object.assign(new Error(`${found.name} is already running.`), { status: 409 }));
  runningScripts.add(key);
  const started = Date.now();
  const nodeBin = path.dirname(process.execPath);
  const npmBin = fs.existsSync(path.join(nodeBin, 'npm')) ? path.join(nodeBin, 'npm') : 'npm';
  const scriptPath = process.env.PATH ? `${nodeBin}:${process.env.PATH}` : `${nodeBin}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`;
  const win = process.platform === 'win32';
  const isNpm = found.id.startsWith('npm:');
  const cmd = isNpm ? npmBin : win ? (process.env.COMSPEC || 'cmd.exe') : '/bin/sh';
  const args = isNpm ? ['run', '--', found.name] : win ? ['/d', '/s', '/c', found.command] : ['-lc', found.command];
  return new Promise(resolve => {
    let stdout = '', stderr = '', timedOut = false, settled = false;
    const cap = 4 * 1024 * 1024;
    let child;
    const killGroup = () => {
      if (!child?.pid) return;
      try {
        if (!win) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        try { child.kill('SIGKILL'); } catch {}
      }
    };
    const finish = (code, errMsg = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      runningScripts.delete(key);
      const durationMs = Date.now() - started;
      const combined = [stdout, stderr, errMsg].filter(Boolean).join('\n').trim();
      const result = {
        id: found.id,
        name: found.name,
        command: found.command,
        ok: code === 0 && !timedOut && !errMsg,
        code: typeof code === 'number' ? code : -1,
        timedOut,
        durationMs,
        output: combined.slice(-12000),
        ranAt: new Date().toISOString(),
      };
      lastRuns.set(key, result);
      resolve(result);
    };
    const timer = setTimeout(() => { timedOut = true; killGroup(); }, timeout);
    try {
      child = spawn(cmd, args, {
        cwd,
        detached: !win,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: cleanChildEnv({ PATH: scriptPath, NO_COLOR: '1', CI: '1' }),
      });
    } catch (error) {
      return finish(-1, error.message);
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { stdout = (stdout + d).slice(-cap); });
    child.stderr.on('data', d => { stderr = (stderr + d).slice(-cap); });
    child.on('error', error => finish(-1, error.message));
    child.on('close', code => finish(code));
  });
}
