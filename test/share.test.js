import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { extractUrl, fetchesMedia, sharePrompt, shortcutPlist, siteName, isPrivateIp, readMeta, decode } from '../server/share.js';

test('finds the link in what the share sheet sends', () => {
  assert.equal(extractUrl('Check this out https://www.instagram.com/reel/Abc123/?igsh=xyz.'), 'https://www.instagram.com/reel/Abc123/?igsh=xyz');
  assert.equal(extractUrl('no link here'), '');
  assert.equal(extractUrl('javascript:alert(1)'), '');
});

test('only downloads from known social sites, never from the local network', () => {
  assert.equal(fetchesMedia('https://www.instagram.com/p/x/'), true);
  assert.equal(fetchesMedia('https://vm.tiktok.com/abc'), true);
  assert.equal(fetchesMedia('http://127.0.0.1:4378/api/sessions'), false);
  assert.equal(fetchesMedia('https://evil-instagram.com/p/x'), false);
  assert.equal(siteName('https://www.instagram.com/p/x/'), 'Instagram');
});

test('the prompt leads with the note and carries the caption', () => {
  const prompt = sharePrompt({ url:'https://www.instagram.com/p/x/', text:'https://www.instagram.com/p/x/', note:'Make a recipe card from this', fetched:{ caption:'Pasta night', author:'chef', date:'2026-10-01' } });
  assert.match(prompt, /^Make a recipe card from this\n/);
  assert.match(prompt, /Posted by: chef on 2026-10-01/);
  assert.match(prompt, /Pasta night/);
  assert.match(sharePrompt({ url:'https://www.instagram.com/p/x/', text:'', note:'' }), /^Take a look at this Instagram post/);
});

test('the Shortcut is a valid property list that posts to Shed with its key', () => {
  const xml = shortcutPlist('https://a.example', 'k<&>ey');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'shed-plist-')), 's.plist');
  fs.writeFileSync(file, xml);
  assert.equal(spawnSync('plutil', ['-lint', file]).status, 0);
  assert.match(xml, /https:\/\/a\.example\/api\/share/);
  assert.match(xml, /Bearer k&lt;&amp;&gt;ey/);
  assert.match(xml, /ActionExtension/);
});

test('blocks private, loopback, Tailscale, link-local and IPv4-mapped IPv6 addresses', () => {
  for (const ip of ['127.0.0.1', '10.0.0.5', '172.16.0.1', '192.168.1.10', '169.254.169.254', '100.64.0.1', '100.127.255.254', '::1', 'fd7a:115c:a1e0::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
    assert.equal(isPrivateIp(ip), true, `expected ${ip} to be blocked`);
  }
  assert.equal(isPrivateIp('93.184.216.34'), false);
  assert.equal(isPrivateIp('2606:2800:220:1:248:1893:25c8:1946'), false);
});

test('readMeta handles reversed attribute order, single quotes, and bounded/hex HTML entities', () => {
  const html = `<meta content='Hello &#x2605; &amp; &#999999999;' property='og:description'><meta content="Fallback" name="description">`;
  assert.equal(readMeta(html, 'og:description'), 'Hello ★ & &#999999999;');
  assert.equal(readMeta(html, 'description'), 'Fallback');
  assert.equal(decode('&#x41;&#66;'), 'AB');
  assert.equal(decode('&#x9999999;'), '&#x9999999;');
});
