import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanHostname, cleanHttpsUrl, effectiveMode, probeTailscale, resetTailscaleCache, remoteStore, pinTailscaleName, rememberTailscaleName, rememberedTailscaleName } from '../server/remote.js';

test('hostname and https url validation reject unsafe values', () => {
  assert.equal(cleanHostname('https://Shed.Example.com/path'), 'shed.example.com');
  assert.equal(cleanHostname('bad host'), '');
  assert.equal(cleanHostname('localhost'), '');
  assert.equal(cleanHttpsUrl('https://mac.tail123.ts.net/'), 'https://mac.tail123.ts.net');
  assert.equal(cleanHttpsUrl('https://shed.example.com:8443/'), 'https://shed.example.com:8443');
  assert.equal(cleanHttpsUrl('http://shed.example.com'), '');
  assert.equal(cleanHttpsUrl('https://user:pass@shed.example.com'), '');
});

test('effectiveMode defaults to tailscale and migrates legacy cloudflare/quick/auto modes', () => {
  assert.equal(effectiveMode({ mode:'tailscale' }), 'tailscale');
  assert.equal(effectiveMode({ mode:'custom' }), 'custom');
  assert.equal(effectiveMode({ mode:'off' }), 'off');
  assert.equal(effectiveMode({ mode:'auto' }), 'tailscale');
  assert.equal(effectiveMode({ mode:'quick' }), 'tailscale');
  assert.equal(effectiveMode({ mode:'cloudflare' }), 'tailscale');
});

test('probeTailscale parses running Tailscale status JSON cleanly', async () => {
  resetTailscaleCache();
  const running = await probeTailscale({
    fresh:true,
    bin:'/usr/local/bin/tailscale',
    run:async () => ({ ok:true, stdout:JSON.stringify({ BackendState:'Running', MagicDNSSuffix:'tail1234.ts.net', Self:{ DNSName:'macbook.tail1234.ts.net.' } }), stderr:'' }),
  });
  assert.equal(running.installed, true);
  assert.equal(running.running, true);
  assert.equal(running.hostname, 'macbook.tail1234.ts.net');
  assert.equal(running.url, 'https://macbook.tail1234.ts.net');

  const stopped = await probeTailscale({
    fresh:true,
    bin:'/usr/local/bin/tailscale',
    run:async () => ({ ok:true, stdout:JSON.stringify({ BackendState:'Stopped', Self:{ DNSName:'' } }), stderr:'' }),
  });
  assert.equal(stopped.installed, true);
  assert.equal(stopped.running, false);
  assert.equal(stopped.url, '');
});

test('remoteStore defaults to tailscale, ignores legacy trycloudflare URLs, and supports custom/off/env overrides', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-remote-'));
  try {
    const store = remoteStore(dir, { env:{} });
    assert.equal(store.publicConfig().mode, 'tailscale');
    assert.throws(() => store.saveConfig({ mode:'quick' }), /valid remote access mode/i);
    assert.throws(() => store.saveConfig({ mode:'cloudflare' }), /valid remote access mode/i);
    assert.throws(() => store.saveConfig({ mode:'custom', customUrl:'http://insecure.example.com' }), /https/i);

    // Legacy saved config with quick/cloudflare/auto falls back to tailscale cleanly.
    fs.writeFileSync(store.configFile, JSON.stringify({ mode:'quick' }));
    assert.equal(store.readConfig().mode, 'tailscale');

    // Legacy trycloudflare status or remote-url file is ignored rather than exposed.
    fs.writeFileSync(store.urlFile, 'https://old-random.trycloudflare.com\n');
    assert.equal(store.url(), '');
    fs.writeFileSync(store.statusFile, JSON.stringify({ mode:'quick', state:'connected', url:'https://old-random.trycloudflare.com', permanent:false }));
    assert.equal(store.url(), '');
    assert.equal(store.readStatus().mode, 'tailscale');

    store.writeStatus({ mode:'tailscale', state:'connected', url:'https://mac.tail123.ts.net', permanent:true, detail:'Connected' });
    assert.equal(store.url(), 'https://mac.tail123.ts.net');
    assert.equal(fs.readFileSync(store.urlFile, 'utf8').trim(), 'https://mac.tail123.ts.net');

    // Custom mode immediately reports connected without needing tunnel.js.
    store.saveConfig({ mode:'custom', customUrl:'https://proxy.example.com/' });
    const customStatus = store.readStatus();
    assert.equal(customStatus.state, 'connected');
    assert.equal(customStatus.permanent, true);
    assert.equal(customStatus.url, 'https://proxy.example.com');

    // Off mode reports off with empty url.
    store.saveConfig({ mode:'off' });
    assert.equal(store.readStatus().state, 'off');
    assert.equal(store.url(), '');

    // Environment override takes precedence cleanly.
    const envStore = remoteStore(dir, { env:{ SHED_PUBLIC_URL:'https://env.example.com' } });
    assert.equal(envStore.publicConfig().envOverride, true);
    assert.equal(envStore.url(), 'https://env.example.com');
  } finally {
    fs.rmSync(dir, { recursive:true, force:true });
  }
});

test('pinTailscaleName restores the name the phone last used, or freezes the current one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shed-tsname-'));
  const fake = (hostnamePref, { prefsOk = true, setOk = true } = {}) => {
    const calls = [];
    const run = async (_bin, args) => {
      calls.push(args.join(' '));
      if (args[0] === 'debug') return { ok:prefsOk, stdout:prefsOk ? JSON.stringify({ Hostname:hostnamePref }) : '', stderr:'' };
      if (args[0] === 'set') return { ok:setOk, stdout:'', stderr:setOk ? '' : 'Access denied: prefs write access denied' };
      return { ok:false, stdout:'', stderr:'' };
    };
    return { run, calls };
  };
  const booted = { hostname:'my-mac-mini.tail1234.ts.net' };
  try {
    // First connect, nothing remembered: freeze the current name.
    let f = fake('');
    let res = await pinTailscaleName(booted, { dataDir:dir, bin:'/x/tailscale', run:f.run });
    assert.deepEqual(f.calls, ['debug prefs', 'set --hostname=my-mac-mini']);
    assert.equal(res.pinned, true);
    assert.equal(res.moved, false);

    // Boot fell back to the LocalHostName: restore the remembered name on the same tailnet.
    rememberTailscaleName(dir, 'mac.tail1234.ts.net');
    assert.equal(rememberedTailscaleName(dir), 'mac.tail1234.ts.net');
    f = fake('');
    res = await pinTailscaleName(booted, { dataDir:dir, bin:'/x/tailscale', run:f.run });
    assert.deepEqual(f.calls, ['debug prefs', 'set --hostname=mac']);
    assert.equal(res.hostname, 'mac.tail1234.ts.net');
    assert.equal(res.moved, true);

    // A different tailnet: the remembered name does not apply.
    f = fake('');
    await pinTailscaleName({ hostname:'my-mac-mini.other99.ts.net' }, { dataDir:dir, bin:'/x/tailscale', run:f.run });
    assert.deepEqual(f.calls, ['debug prefs', 'set --hostname=my-mac-mini']);

    // Already pinned (by us, `tailscale set`, or the user): never touched.
    f = fake('mac');
    res = await pinTailscaleName(booted, { dataDir:dir, bin:'/x/tailscale', run:f.run });
    assert.deepEqual(f.calls, ['debug prefs']);
    assert.equal(res.pinned, false);

    // Prefs unreadable or the set is refused: report, don't throw.
    f = fake('', { prefsOk:false });
    res = await pinTailscaleName(booted, { dataDir:dir, bin:'/x/tailscale', run:f.run });
    assert.deepEqual(f.calls, ['debug prefs']);
    assert.equal(res.pinned, false);
    f = fake('', { setOk:false });
    res = await pinTailscaleName(booted, { dataDir:dir, bin:'/x/tailscale', run:f.run });
    assert.equal(res.pinned, false);
    assert.match(res.reason, /denied/);
  } finally {
    fs.rmSync(dir, { recursive:true, force:true });
  }
});
