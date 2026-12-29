import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { contentDisposition, sendFile } from '../server/files.js';

test('contentDisposition encodes ASCII fallback and RFC 5987 UTF-8 filename', () => {
  assert.equal(
    contentDisposition('attachment', 'report final (v2).pdf'),
    `attachment; filename="report final _v2_.pdf"; filename*=UTF-8''report%20final%20%28v2%29.pdf`,
  );
  assert.equal(
    contentDisposition('inline', 'nested/café.png'),
    `inline; filename="caf_.png"; filename*=UTF-8''caf%C3%A9.png`,
  );
});

test('sendFile sets application/octet-stream + attachment for downloads and real MIME + inline for previews', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-files-test-'));
  const pdf = path.join(dir, 'Deck (final).pdf');
  const svg = path.join(dir, 'diagram.svg');
  fs.writeFileSync(pdf, '%PDF-1.4\nhello world\n');
  fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    const file = u.pathname === '/svg' ? svg : pdf;
    sendFile(req, res, file, u.searchParams.get('download') === '1');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const dl = await fetch(`${base}/pdf?download=1`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
    assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(dl.headers.get('x-frame-options'), 'DENY');
    assert.match(dl.headers.get('content-disposition') || '', /^attachment; filename="Deck _final_\.pdf"; filename\*=UTF-8''Deck%20%28final%29\.pdf$/);
    assert.equal(await dl.text(), '%PDF-1.4\nhello world\n');

    const head = await fetch(`${base}/pdf?download=1`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), 'application/octet-stream');
    assert.equal(await head.text(), '');

    const inline = await fetch(`${base}/pdf`);
    assert.equal(inline.status, 200);
    assert.equal(inline.headers.get('content-type'), 'application/pdf');
    assert.equal(inline.headers.get('x-frame-options'), 'SAMEORIGIN');
    assert.equal(inline.headers.get('content-security-policy'), "frame-ancestors 'self'");
    assert.match(inline.headers.get('content-disposition') || '', /^inline;/);

    const inlineSvg = await fetch(`${base}/svg`);
    assert.equal(inlineSvg.headers.get('content-type'), 'image/svg+xml');
    assert.match(inlineSvg.headers.get('content-security-policy') || '', /sandbox; frame-ancestors 'self'/);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('frontend file download links do not trap users in target=_blank tabs and keep SHELL_CACHE in sync', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const appJs = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  const factoriesJs = fs.readFileSync(path.join(root, 'public', 'factories.js'), 'utf8');
  const swJs = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');

  const swCache = swJs.match(/SHELL_CACHE\s*=\s*'([^']+)'/)?.[1];
  const appCache = appJs.match(/SHELL_CACHE\s*=\s*'([^']+)'/)?.[1];
  assert.ok(swCache && appCache, 'SHELL_CACHE defined in sw.js and app.js');
  assert.equal(swCache, appCache, 'sw.js and app.js SHELL_CACHE must match');

  assert.doesNotMatch(factoriesJs, /storage\/file[^>\n]*target="_blank"/, 'Factory storage download links must not open target=_blank dead tabs');
  assert.doesNotMatch(appJs, /fileUrl\([^)]*\)[^>\n]*target="_blank"/, 'Files tab links must not open target=_blank dead tabs');
  assert.match(html, /id="file-viewer-back"/, 'In-app file viewer must include a Back button');
  assert.doesNotMatch(html, /✦ Auto|✦ Model/, 'HTML harness and model selectors must not offer an Auto option');
  assert.doesNotMatch(appJs, /✦ Auto|✦ Model/, 'app.js harness and model selectors must not offer an Auto option');
});
