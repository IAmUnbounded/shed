import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { listArtifacts } from '../server/files.js';

function freePort() {
  return new Promise(resolve => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

test('listArtifacts skips NODE_MODULES regardless of case', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-files-'));
  try {
    fs.mkdirSync(path.join(dir, 'NODE_MODULES'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'NODE_MODULES', 'shot.png'), 'x');
    fs.writeFileSync(path.join(dir, 'real.png'), 'y');
    const list = listArtifacts(dir);
    assert.deepEqual(list.files.map(f => f.path), ['real.png']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server handles malformed URL, invalid percent cookie, and multibyte bearer token without crashing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-sec-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      HOME: dir,
      LAYA_DATA_DIR: path.join(dir, 'data'),
      SHED_FACTORIES_DIR: path.join(dir, 'fac'),
      LAYA_TOKEN: 'ascii-token-123',
      LAYA_PRELOAD: '0',
      SHED_TERMINAL_WORKER: '0',
      SHED_MESH: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server start timeout')), 8000);
      const poll = () => {
        http.get(`http://127.0.0.1:${port}/api/auth/status`, res => {
          res.resume();
          if (res.statusCode === 200) { clearTimeout(timer); resolve(); }
          else setTimeout(poll, 50);
        }).on('error', () => setTimeout(poll, 50));
      };
      poll();
    });

    const sendRaw = (pathStr, headers = {}) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: pathStr, method: 'GET', headers }, res => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });

    assert.equal(await sendRaw('http://[invalid'), 400);
    assert.equal(await sendRaw('/api/sessions', { Cookie: 'shed_session=%E0%A4%A' }), 401);
    assert.equal(await sendRaw('/api/sessions', { Authorization: `Bearer ${encodeURIComponent('🔑')}` }), 401);
    assert.equal(await sendRaw('/api/auth/status'), 200);
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
