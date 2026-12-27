import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathStyle, parseStatus, identifyPeer, isTailnetIp, checkPath, packTar, unpackTar, mergeTar, freeName, validEntry, mapPath, rewriteTranscript, claudeProjectDir, meshStore, signature, deviceName } from '../server/mesh.js';
import { createMesh } from '../server/mesh-api.js';

const status = parseStatus({
  BackendState:'Running',
  Self:{ DNSName:'mac.tail1.ts.net.', HostName:'Mac', TailscaleIPs:['100.64.0.10', 'fd7a::1'], OS:'macOS', UserID:7 },
  Peer:{
    a:{ DNSName:'laptop.tail1.ts.net.', HostName:'LAPTOP', TailscaleIPs:['100.64.0.20'], OS:'windows', Online:true, UserID:7 },
    b:{ DNSName:'friend.tail1.ts.net.', HostName:'friend', TailscaleIPs:['100.100.1.2'], OS:'linux', Online:false, UserID:9 },
  },
});

test('reads the tailnet: this device and its peers, online first', () => {
  assert.equal(status.self.name, 'mac');
  assert.equal(status.self.ip, '100.64.0.10');
  assert.deepEqual(status.peers.map(p => [p.name, p.online, p.sameOwner]), [['laptop', true, true], ['friend', false, false]]);
  assert.equal(deviceName('Mac.tail.ts.net.'), 'mac');
});

test('only tailnet addresses count', () => {
  assert.ok(isTailnetIp('100.64.0.10'));
  assert.ok(isTailnetIp('fd7a:115c:a1e0::1234:5678'));
  assert.ok(!isTailnetIp('100.200.1.1'));
  assert.ok(!isTailnetIp('192.168.1.4'));
  assert.ok(!isTailnetIp('127.0.0.1'));
});

test('lets in devices of the same owner, and others only once trusted', async () => {
  const req = ip => ({ socket:{ remoteAddress:ip } });
  const lookup = async ip => ({ '100.64.0.10':{ name:'mac', userId:7 }, '100.64.0.20':{ name:'laptop', userId:7 }, '100.100.1.2':{ name:'friend', userId:9 }, '100.100.1.3':{ name:'server', userId:7, tags:['tag:prod'] } })[ip];
  assert.equal((await identifyPeer(req('::ffff:100.64.0.20'), { status, lookup })).ok, true);
  assert.equal((await identifyPeer(req('100.64.0.10'), { status, lookup })).ok, false, 'this device itself may not bypass local auth via its own Tailscale IP');
  assert.equal((await identifyPeer(req('100.100.1.2'), { status, lookup })).ok, false);
  assert.equal((await identifyPeer(req('100.100.1.2'), { status, lookup, trusted:['friend'] })).ok, true);
  assert.equal((await identifyPeer(req('100.100.1.3'), { status, lookup })).ok, false, 'tagged devices are not "yours" by owner');
  assert.equal((await identifyPeer(req('127.0.0.1'), { status, lookup })).ok, false, 'loopback (a tunnel) never counts');
});

test('paths stay inside the shared folders and out of hidden ones', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-home-'));
  fs.mkdirSync(path.join(home, 'docs'));
  fs.mkdirSync(path.join(home, '.ssh'));
  fs.symlinkSync('/etc', path.join(home, 'docs', 'etc-link'));
  const opts = { roots:[home], home };
  assert.equal(checkPath('~/docs', opts).abs, path.join(home, 'docs'));
  assert.throws(() => checkPath('~/.ssh/id_rsa', opts), /Hidden/);
  assert.throws(() => checkPath('/etc/passwd', opts), /outside/);
  assert.throws(() => checkPath(`${home}/docs/../../etc`, opts), /outside/);
  assert.throws(() => checkPath('~/docs/etc-link', opts), /link/);
  assert.throws(() => checkPath('docs', opts), /full path/);
  assert.throws(() => checkPath('~/missing', { ...opts, mustExist:true }), /does not exist/);
});

test('sends a folder as a tar stream and unpacks it whole, without clobbering', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-tar-'));
  const src = path.join(dir, 'project');
  fs.mkdirSync(path.join(src, 'node_modules', 'x'), { recursive:true });
  fs.writeFileSync(path.join(src, 'a.txt'), 'hello');
  fs.writeFileSync(path.join(src, 'node_modules', 'x', 'big.js'), 'x');
  const dest = path.join(dir, 'dest');
  const first = await unpackTar(packTar(src, { exclude:['node_modules'] }).stdout, dest, 'project');
  assert.equal(fs.readFileSync(path.join(first.path, 'a.txt'), 'utf8'), 'hello');
  assert.ok(!fs.existsSync(path.join(first.path, 'node_modules')), 'excluded folders stay behind');
  const second = await unpackTar(packTar(src).stdout, dest, 'project');
  assert.equal(second.path, path.join(dest, 'project (2)'));
  fs.writeFileSync(path.join(src, 'a.txt'), 'changed');
  const third = await unpackTar(packTar(src).stdout, dest, 'project', { onExists:'overwrite' });
  assert.equal(fs.readFileSync(path.join(third.path, 'a.txt'), 'utf8'), 'changed');
  assert.deepEqual(fs.readdirSync(dest).filter(n => n.startsWith('.shed-incoming')), [], 'no staging folder is left behind');
  await assert.rejects(unpackTar(packTar(src).stdout, dest, '../escape'), /not allowed/);
});

test('names and helpers', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-name-'));
  fs.writeFileSync(path.join(dir, 'report.pdf'), '');
  assert.equal(path.basename(freeName(dir, 'report.pdf')), 'report (2).pdf');
  assert.ok(validEntry('report.pdf') && !validEntry('.env') && !validEntry('a/b') && !validEntry('..'));
  assert.equal(mapPath('/Users/a/code/x', '/Users/a', '/home/b'), '/home/b/code/x');
  assert.equal(mapPath('/opt/x', '/Users/a', '/home/b'), '/opt/x');
  assert.equal(claudeProjectDir('/Users/a/Shed Workspaces/my_app.v2'), '-Users-a-Shed-Workspaces-my-app-v2');
  assert.equal(rewriteTranscript('{"cwd":"/Users/a/x"}\n{"cwd":"/Users/a/x"}', '/Users/a/x', '/home/b/x'), '{"cwd":"/home/b/x"}\n{"cwd":"/home/b/x"}');
  const sigA = signature(dir).sig; fs.writeFileSync(path.join(dir, 'new.txt'), 'abc');
  assert.notEqual(signature(dir).sig, sigA);
});

test('saves mesh settings and folder links', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-store-'));
  const store = meshStore(dir);
  assert.equal(store.enabled, true);
  store.setTrusted('laptop', true);
  store.addPipe({ id:'p1', source:'/x', target:{ device:'laptop', path:'~/in' }, mode:'copy', every:30 });
  const again = meshStore(dir);
  assert.deepEqual(again.trusted(), ['laptop']);
  assert.equal(again.pipes()[0].id, 'p1');
  again.setEnabled(false);
  assert.equal(meshStore(dir).enabled, false);
});

test('agent ids for other devices', () => {
  const mesh = createMesh({ store:meshStore(fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-ids-'))), label:{}, shedCli:'shed' });
  assert.deepEqual(mesh.splitDevice('claude:1234'), { device:'', id:'claude:1234' });
  assert.deepEqual(mesh.splitDevice('laptop:claude:1234'), { device:'laptop', id:'claude:1234' });
  assert.deepEqual(mesh.splitDevice('laptop:ab12cd34'), { device:'laptop', id:'ab12cd34' });
  assert.deepEqual(mesh.splitDevice('ab12cd34'), { device:'', id:'ab12cd34' });
});

test('maps folders between a Mac and a Windows PC', () => {
  assert.equal(mapPath('/Users/a/Shed Workspaces/app', '/Users/a', 'C:\\Users\\b'), 'C:\\Users\\b\\Shed Workspaces\\app');
  assert.equal(mapPath('C:\\Users\\b\\code\\app', 'C:\\Users\\b', '/Users/a'), '/Users/a/code/app');
  assert.equal(mapPath('C:\\Users\\b', 'C:\\Users\\b', '/Users/a'), '/Users/a');
  assert.equal(mapPath('D:\\work\\app', 'C:\\Users\\b', '/Users/a'), 'D:\\work\\app');
  assert.equal(pathStyle('C:\\Users\\b\\app').dirname('C:\\Users\\b\\app'), 'C:\\Users\\b');
  assert.equal(claudeProjectDir('C:\\Users\\b\\app'), 'C--Users-b-app');
  assert.equal(rewriteTranscript('{"cwd":"C:\\\\Users\\\\b\\\\app"}', 'C:\\Users\\b\\app', '/Users/a/app'), '{"cwd":"/Users/a/app"}');
});

test('app data folders in the home folder are private', () => {
  const home = os.homedir();
  assert.throws(() => checkPath('~/Library/Keychains', { home }), /App data/);
  assert.throws(() => checkPath('~/AppData/Roaming', { home }), /App data/);
  assert.throws(() => checkPath('~/appdata', { home }), /App data/);
  assert.equal(checkPath('~/code/Library/x', { home }).abs, path.join(home, 'code/Library/x'));
});

test('checkPath blocks dangling symlinks escaping root and mergeTar enforces entry containment and rejects escaping symlinks', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-sec-')));
  const root = path.join(dir, 'home'), outside = path.join(dir, 'outside'), src = path.join(dir, 'app'), dest = path.join(dir, 'dest');
  try {
    fs.mkdirSync(root); fs.mkdirSync(outside); fs.mkdirSync(src); fs.mkdirSync(dest);
    fs.symlinkSync(path.join(outside, 'ghost.txt'), path.join(root, 'dangling'));
    assert.throws(() => checkPath(path.join(root, 'dangling'), { roots:[root], home:root }), /does not share|outside|hidden|private|symlink/i);

    fs.writeFileSync(path.join(src, 'ok.txt'), 'fine');
    fs.symlinkSync(path.join(outside, 'nope'), path.join(src, 'dangling-link'));
    await mergeTar(packTar(src).stdout, dest, { entry:'app' });
    assert.equal(fs.readFileSync(path.join(dest, 'app', 'ok.txt'), 'utf8'), 'fine');
    assert.equal(fs.existsSync(path.join(dest, 'app', 'dangling-link')), false);
    fs.symlinkSync(outside, path.join(src, 'escape-dir'));
    await assert.rejects(mergeTar(packTar(src).stdout, dest, { entry:'app' }), /pointing outside/i);
    await assert.rejects(mergeTar(packTar(src).stdout, dest, { entry:'../evil' }), /name|not allowed/i);
  } finally {
    fs.rmSync(dir, { recursive:true, force:true });
  }
});
