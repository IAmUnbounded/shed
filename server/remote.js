import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';

// Remote access configuration & status (shared by server/index.js and server/tunnel.js).
// Uses Tailscale private permanent HTTPS by default, with optional custom HTTPS reverse proxy or local-only mode.
export const REMOTE_MODES = ['tailscale', 'custom', 'off'];
const HOSTNAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function cleanHostname(value) {
  const host = String(value || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');
  return HOSTNAME_RE.test(host) ? host : '';
}

export function cleanHttpsUrl(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname) return '';
    if (!HOSTNAME_RE.test(parsed.hostname.toLowerCase())) return '';
    const portPart = parsed.port ? `:${parsed.port}` : '';
    return `https://${parsed.hostname.toLowerCase()}${portPart}`;
  } catch { return ''; }
}

function findBinary(name, extraPaths = [], envVar = '') {
  if (envVar && process.env[envVar] && fs.existsSync(process.env[envVar])) return process.env[envVar];
  const found = (spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [name], { encoding:'utf8', timeout:2000 }).stdout || '').trim().split(/\r?\n/)[0];
  if (found) return found;
  return extraPaths.find(file => fs.existsSync(file)) || '';
}

export function findTailscale() {
  return findBinary('tailscale', [
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    'C:\\Program Files\\Tailscale\\tailscale.exe',
  ], 'TAILSCALE');
}

function execAsync(bin, args, timeout = 5000) {
  return new Promise(resolve => {
    execFile(bin, args, { encoding:'utf8', timeout, maxBuffer:2 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ ok:!error, code:error?.code ?? 0, stdout:stdout || '', stderr:stderr || '', error });
    });
  });
}

let tailscaleCache = { at:0, value:null };
export async function probeTailscale({ fresh = false, bin = findTailscale(), run = execAsync } = {}) {
  if (!fresh && tailscaleCache.value && Date.now() - tailscaleCache.at < 15000) return tailscaleCache.value;
  let value;
  if (!bin) {
    value = { installed:false, running:false, hostname:'', url:'', tailnet:'', detail:'Tailscale is not installed on this Mac.' };
  } else {
    const res = await run(bin, ['status', '--json'], 3500);
    if (!res.ok) {
      const msg = (res.stderr || res.stdout || res.error?.message || '').trim().split('\n')[0] || 'Tailscale is not running.';
      value = { installed:true, running:false, hostname:'', url:'', tailnet:'', detail:msg };
    } else {
      try {
        const data = JSON.parse(res.stdout);
        const running = data.BackendState === 'Running';
        const hostname = cleanHostname(data.Self?.DNSName || '');
        const tailnet = String(data.MagicDNSSuffix || '').trim();
        const url = running && hostname ? `https://${hostname}` : '';
        const detail = !running
          ? `Tailscale is ${String(data.BackendState || 'stopped').toLowerCase()}. Open Tailscale and sign in.`
          : !hostname
            ? 'Turn on MagicDNS and HTTPS Certificates in your Tailscale admin console.'
            : `Signed in to ${tailnet || 'Tailscale'} as ${hostname}.`;
        value = { installed:true, running:running && Boolean(hostname), hostname, url, tailnet, detail };
      } catch {
        value = { installed:true, running:false, hostname:'', url:'', tailnet:'', detail:'Could not read Tailscale status.' };
      }
    }
  }
  tailscaleCache = { at:Date.now(), value };
  return value;
}

export function resetTailscaleCache() {
  tailscaleCache = { at:0, value:null };
}

// The Tailscale address is <machine name>.<tailnet>. Unless the name is pinned, Tailscale takes it
// from the Mac's hostname at the time, which comes from DHCP ("mac.lan") once Wi-Fi is up but falls
// back to the LocalHostName ("My-Mac-mini") when tailscaled starts first at boot. That moved the
// phone's saved address on 2026-12-01, so Shed pins the name: it restores the one the phone last
// used (same tailnet), or freezes the current one. A name already pinned, or set in the admin
// console, is left alone.
const tailscaleNameFile = dataDir => path.join(dataDir, 'tailscale-name.json');

export function rememberedTailscaleName(dataDir) {
  try { return cleanHostname(JSON.parse(fs.readFileSync(tailscaleNameFile(dataDir), 'utf8')).hostname); }
  catch { return ''; }
}

export function rememberTailscaleName(dataDir, hostname) {
  const host = cleanHostname(hostname);
  if (!host || host === rememberedTailscaleName(dataDir)) return;
  fs.mkdirSync(dataDir, { recursive:true, mode:0o700 });
  fs.writeFileSync(tailscaleNameFile(dataDir), JSON.stringify({ hostname:host, at:new Date().toISOString() }), { mode:0o600 });
}

export async function pinTailscaleName(ts, { dataDir, bin = findTailscale(), run = execAsync } = {}) {
  const current = cleanHostname(ts?.hostname || '');
  if (!bin || !current) return { pinned:false, reason:'Tailscale is not running.' };
  const prefs = await run(bin, ['debug', 'prefs'], 3500);
  let pinnedName;
  try { pinnedName = String(JSON.parse(prefs.stdout).Hostname ?? ''); } catch { pinnedName = null; }
  if (!prefs.ok || pinnedName === null) return { pinned:false, reason:'Could not read Tailscale prefs.' };
  if (pinnedName) return { pinned:false, reason:`already pinned to "${pinnedName}"` };
  const saved = rememberedTailscaleName(dataDir);
  const suffix = current.slice(current.indexOf('.'));
  const want = (saved && saved.endsWith(suffix) ? saved : current).split('.')[0];
  const set = await run(bin, ['set', `--hostname=${want}`], 5000);
  if (!set.ok) return { pinned:false, reason:(set.stderr || set.stdout || set.error?.message || 'tailscale set failed').trim().split('\n')[0] };
  return { pinned:true, name:want, hostname:`${want}${suffix}`, moved:`${want}${suffix}` !== current };
}

export function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

export function normalizeMode(value) {
  return REMOTE_MODES.includes(value) ? value : 'tailscale';
}

export function effectiveMode(config) {
  return normalizeMode(config?.mode);
}

export function remoteStore(dataDir, { env = process.env } = {}) {
  const configFile = path.join(dataDir, 'remote.json');
  const statusFile = path.join(dataDir, 'remote-status.json');
  const urlFile = path.join(dataDir, 'remote-url');

  function readSaved() {
    try {
      const raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      const mode = normalizeMode(raw.mode);
      const customUrl = cleanHttpsUrl(raw.customUrl || '');
      const restartAt = Number(raw.restartAt) || 0;
      return { mode, customUrl, restartAt };
    } catch {
      return { mode:'tailscale', customUrl:'', restartAt:0 };
    }
  }

  function readConfig() {
    const saved = readSaved();
    const envMode = REMOTE_MODES.includes(env.SHED_REMOTE_MODE) ? env.SHED_REMOTE_MODE : '';
    const envPublicUrl = cleanHttpsUrl(env.SHED_PUBLIC_URL || '');
    const customUrl = envPublicUrl || saved.customUrl;
    const mode = envMode || (envPublicUrl ? 'custom' : saved.mode);
    return { mode, customUrl, restartAt:saved.restartAt };
  }

  function publicConfig() {
    const cfg = readConfig();
    const envOverride = Boolean(env.SHED_REMOTE_MODE || env.SHED_PUBLIC_URL);
    return {
      mode: cfg.mode,
      customUrl: cfg.customUrl,
      envOverride,
    };
  }

  function saveConfig(input = {}) {
    const current = readSaved();
    const mode = input.mode === undefined ? current.mode : String(input.mode);
    if (!REMOTE_MODES.includes(mode)) throw new Error('Choose a valid remote access mode.');

    let customUrl = current.customUrl;
    if (input.customUrl !== undefined) {
      const rawUrl = String(input.customUrl).trim();
      if (rawUrl && !cleanHttpsUrl(rawUrl)) throw new Error('Enter an https:// address, like https://shed.example.com.');
      customUrl = cleanHttpsUrl(rawUrl);
    }

    if (mode === 'custom' && !customUrl) {
      throw new Error('Enter the https:// address where Shed is reachable.');
    }

    const next = {
      mode,
      customUrl,
      restartAt: input.restart ? Date.now() : current.restartAt,
    };
    fs.mkdirSync(dataDir, { recursive:true, mode:0o700 });
    fs.writeFileSync(configFile, JSON.stringify(next, null, 2), { mode:0o600 });
    fs.chmodSync(configFile, 0o600);
    return publicConfig();
  }

  function readLegacyUrl() {
    try {
      const url = cleanHttpsUrl(fs.readFileSync(urlFile, 'utf8'));
      return url && !url.endsWith('.trycloudflare.com') ? url : '';
    } catch { return ''; }
  }

  function writeStatus(status) {
    const url = cleanHttpsUrl(status.url || '');
    const record = {
      mode: normalizeMode(status.mode),
      state: status.state || 'offline',
      url,
      permanent: Boolean(status.permanent),
      detail: String(status.detail || '').slice(0, 300),
      updatedAt: new Date().toISOString(),
      pid: process.pid,
    };
    fs.mkdirSync(dataDir, { recursive:true, mode:0o700 });
    const tmp = `${statusFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(record), { mode:0o600 });
    fs.renameSync(tmp, statusFile);
    if (record.state === 'connected' && url) {
      fs.writeFileSync(urlFile, url + '\n', { mode:0o600 });
      fs.chmodSync(urlFile, 0o600);
    } else {
      fs.rmSync(urlFile, { force:true });
    }
    return record;
  }

  function readStatus() {
    const cfg = readConfig();
    if (cfg.mode === 'custom' && cfg.customUrl) {
      return { mode:'custom', state:'connected', url:cfg.customUrl, permanent:true, detail:'Using your custom HTTPS address.', updatedAt:null };
    }
    if (cfg.mode === 'off') {
      return { mode:'off', state:'off', url:'', permanent:false, detail:'Remote access is turned off. Shed only accepts connections on this Mac.', updatedAt:null };
    }
    try {
      const saved = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
      const url = cleanHttpsUrl(saved.url || '');
      if (url && url.endsWith('.trycloudflare.com')) {
        return { mode:'tailscale', state:'offline', url:'', permanent:true, detail:'Waiting for Tailscale HTTPS…', updatedAt:saved.updatedAt || null };
      }
      return {
        mode: normalizeMode(saved.mode || cfg.mode),
        state: saved.state || (url ? 'connected' : 'offline'),
        url: saved.state === 'connected' ? url : '',
        permanent: Boolean(saved.permanent),
        detail: String(saved.detail || ''),
        updatedAt: saved.updatedAt || null,
      };
    } catch {
      const legacy = readLegacyUrl();
      if (legacy) {
        return { mode:'tailscale', state:'connected', url:legacy, permanent:true, detail:'Private permanent HTTPS via Tailscale.', updatedAt:null };
      }
      return { mode:cfg.mode, state:'offline', url:'', permanent:true, detail:'Tailscale HTTPS is starting or not running.', updatedAt:null };
    }
  }

  function url() {
    return readStatus().url;
  }

  return { configFile, statusFile, urlFile, readConfig, publicConfig, saveConfig, writeStatus, readStatus, url };
}
