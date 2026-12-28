// Runs Antigravity for the Shed agent on Windows, inside the signed-in person's own session, where agy can reach its
// sign-in. Windows starts it at sign-in (see bin/install-windows.ps1); server/agy.js explains why it exists.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serveHelper } from './agy.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.SHED_DATA_DIR || process.env.JEV_DATA_DIR || path.join(root, '.jev-data');
const found = spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', ['agy'], { encoding:'utf8', timeout:4000 });
const candidates = (found.stdout || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
const command = process.platform === 'win32'
  ? (candidates.find(x => /\.exe$/i.test(x)) || candidates.find(x => /\.(cmd|bat)$/i.test(x)) || candidates[0])
  : candidates[0];
if (!command) { console.error('agy is not installed.'); process.exit(1); }
await serveHelper({ dataDir, command });
console.log(new Date().toISOString(), `Antigravity helper ready (${command}).`);
