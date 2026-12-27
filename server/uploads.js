import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

// Files attached to a message from the phone. An upload is staged in Shed's data folder under a random id; when the
// message is sent, its files move into the project as <project>/.shed/uploads/<name>, and the message tells the
// agent their full paths on this Mac. Staged files that are never sent are removed after a day.
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
export const UPLOAD_ID = /^[A-Za-z0-9_-]{16,40}$/;

export function safeFileName(name) {
  let base = path.basename(String(name || '')).normalize('NFC').replace(/[^\p{L}\p{N} ._()+@,-]/gu, '_').replace(/^[.\s]+/, '').trim();
  if (base.length > 120) { const ext = path.extname(base).slice(0, 16); base = base.slice(0, 120 - ext.length) + ext; }
  return base || 'file';
}

export function uploadStore(dataDir) {
  const stageRoot = path.join(dataDir, 'uploads');
  const stageDir = id => path.join(stageRoot, id);

  function sweep() {
    let names = [];
    try { names = fs.readdirSync(stageRoot); } catch { return; }
    for (const id of names) {
      try { if (Date.now() - fs.statSync(stageDir(id)).mtimeMs > 24 * 3600 * 1000) fs.rmSync(stageDir(id), { recursive:true, force:true }); } catch { /* already gone */ }
    }
  }

  // Streams the request body to disk, stopping at the size limit.
  async function stage(req, name) {
    sweep();
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_UPLOAD_BYTES) throw Object.assign(new Error('Files can be up to 100 MB.'), { status:413 });
    const id = crypto.randomBytes(18).toString('base64url');
    const file = path.join(stageDir(id), safeFileName(name));
    fs.mkdirSync(stageDir(id), { recursive:true, mode:0o700 });
    const out = fs.createWriteStream(file, { mode:0o600 });
    let size = 0, writeErr = null;
    out.on('error', error => { writeErr = error; });
    try {
      for await (const chunk of req) {
        if (writeErr) throw writeErr;
        size += chunk.length;
        if (size > MAX_UPLOAD_BYTES) throw Object.assign(new Error('Files can be up to 100 MB.'), { status:413 });
        if (!out.write(chunk)) await new Promise((resolve, reject) => {
          const onDrain = () => { cleanup(); resolve(); };
          const onErr = err => { cleanup(); reject(err); };
          const onClose = () => { cleanup(); reject(writeErr || new Error('Upload stream closed unexpectedly.')); };
          const cleanup = () => { out.off('drain', onDrain); out.off('error', onErr); out.off('close', onClose); };
          out.once('drain', onDrain);
          out.once('error', onErr);
          out.once('close', onClose);
        });
      }
      if (writeErr) throw writeErr;
      await new Promise((resolve, reject) => out.end(error => error ? reject(error) : resolve()));
    } catch (error) {
      out.destroy();
      fs.rmSync(stageDir(id), { recursive:true, force:true });
      throw error;
    }
    if (!size) { fs.rmSync(stageDir(id), { recursive:true, force:true }); throw Object.assign(new Error('That file is empty.'), { status:400 }); }
    return { id, name:path.basename(file), size };
  }

  // Stages a file already on this Mac (a downloaded post, say), as if it had been uploaded. Returns its id.
  function adopt(file) {
    const id = crypto.randomBytes(18).toString('base64url');
    const dest = path.join(stageDir(id), safeFileName(path.basename(file)));
    fs.mkdirSync(stageDir(id), { recursive:true, mode:0o700 });
    try { fs.renameSync(file, dest); } catch { fs.copyFileSync(file, dest); }
    return id;
  }

  function discard(id) {
    if (UPLOAD_ID.test(id)) fs.rmSync(stageDir(id), { recursive:true, force:true });
  }

  // Moves staged uploads into <cwd>/.shed/uploads (kept out of git) and returns their absolute paths.
  // Without a usable project folder (or if .shed/.shed/uploads is a symlink escaping cwd) the files stay staged.
  function safeUploadTarget(cwd) {
    if (!cwd || cwd === '/' || !fs.existsSync(cwd)) return '';
    try {
      const real = fs.realpathSync.native ? fs.realpathSync.native : fs.realpathSync;
      const realCwd = real(cwd);
      const shedDir = path.join(cwd, '.shed');
      const uploadDir = path.join(shedDir, 'uploads');
      for (const dir of [shedDir, uploadDir]) {
        try { if (fs.lstatSync(dir).isSymbolicLink()) return ''; } catch { /* does not exist yet */ }
      }
      fs.mkdirSync(uploadDir, { recursive:true });
      const realTarget = real(uploadDir);
      if (!realTarget.startsWith(realCwd + path.sep)) return '';
      ignoreInGit(cwd);
      return uploadDir;
    } catch { return ''; }
  }
  function place(ids, cwd) {
    const placed = [];
    const target = safeUploadTarget(cwd);
    for (const id of ids) {
      if (!UPLOAD_ID.test(id)) continue;
      let name;
      try { name = fs.readdirSync(stageDir(id))[0]; } catch { continue; }
      if (!name) continue;
      const source = path.join(stageDir(id), name);
      if (!target) { placed.push(source); continue; }
      const ext = path.extname(name), stem = name.slice(0, name.length - ext.length);
      let dest = path.join(target, name);
      for (let n = 2; fs.existsSync(dest); n++) dest = path.join(target, `${stem}-${n}${ext}`);
      try { fs.renameSync(source, dest); } catch { fs.copyFileSync(source, dest); }
      fs.rmSync(stageDir(id), { recursive:true, force:true });
      placed.push(dest);
    }
    return placed;
  }

  return { stage, adopt, discard, place };
}

// Adds .shed/ to the repository's local exclude list (never to its .gitignore), including linked worktrees and subdirs.
function ignoreInGit(cwd) {
  let exclude = '';
  try {
    exclude = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'], { cwd, encoding:'utf8', timeout:3000, stdio:['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    try {
      const dotGit = path.join(cwd, '.git');
      if (!fs.lstatSync(dotGit).isSymbolicLink() && fs.statSync(dotGit).isDirectory()) {
        exclude = path.join(dotGit, 'info', 'exclude');
      }
    } catch { return; }
  }
  if (!exclude) return;
  try {
    const infoDir = path.dirname(exclude);
    try { if (fs.lstatSync(infoDir).isSymbolicLink()) return; } catch { /* does not exist yet */ }
    try { if (fs.lstatSync(exclude).isSymbolicLink()) return; } catch { /* does not exist yet */ }
    const current = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
    if (/^\/?\.shed\/?$/m.test(current)) return;
    fs.mkdirSync(infoDir, { recursive:true });
    fs.appendFileSync(exclude, `${current && !current.endsWith('\n') ? '\n' : ''}# Files sent to agents from Shed\n.shed/\n`);
  } catch { /* not writable */ }
}

export function attachmentNote(paths) {
  return paths.length ? `\n\nAttached file${paths.length > 1 ? 's' : ''} (saved on this Mac):\n${paths.map(p => `- ${p}`).join('\n')}` : '';
}
