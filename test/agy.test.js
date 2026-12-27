import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agyArgs, agyReader, agySessions, agyMessages, serveHelper, helperReady, startThroughHelper } from '../server/agy.js';
import { AGENT_FILES } from '../server/mesh-api.js';

const ID = '755caeeb-28e6-4427-8af6-ee2cae010a72';
const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shed-agy-')));
// Answers like agy: echoes the prompt and its arguments. "wait" never finishes, "fail" ends in an error.
function fakeAgy(dir) {
  const file = path.join(dir, 'agy');
  fs.writeFileSync(file, `#!${process.execPath}
let text = ''; process.stdin.on('data', d => { text += d; }).on('end', () => {
  const prompt = JSON.parse(text).message.content, say = x => console.log(JSON.stringify(x));
  say({ event:'init', conversation_id:'${ID}' });
  require('fs').writeFileSync(${JSON.stringify(path.join(dir, 'pid'))}, String(process.pid));
  if (prompt === 'wait') return setInterval(() => {}, 1000);
  if (prompt === 'fail') { say({ event:'result', result:{ status:'ERROR', response:'', error:'quota used up' } }); process.exitCode = 3; return; }
  say({ event:'step_update', step_update:{ text_delta:'partial' } });
  say({ event:'result', result:{ status:'SUCCESS', response:prompt + ' | ' + process.argv.slice(2).join(' ') + ' | ' + process.cwd() } });
});`, { mode:0o755 });
  return file;
}
const runJob = (dataDir, job) => {
  const reader = agyReader();
  let handle;
  const done = new Promise(resolve => { handle = startThroughHelper(dataDir, job, { onData:d => reader.push(d), done:r => { reader.end(); resolve({ ...r, ...reader.seen }); } }); });
  return { done, handle, reader };
};

test('only a known model and a real conversation id reach the command line', () => {
  assert.deepEqual(agyArgs({ model:'x; rm', conversation:'--sandbox' }), ['--input-format', 'stream-json', '--output-format', 'stream-json', '--mode', 'accept-edits']);
  assert.ok(agyArgs({ skipPermissions:true }).includes('--dangerously-skip-permissions'));
});

test('the helper runs agy, passes long prompts whole, reports failures and stops a run when asked', async () => {
  const dir = temp();
  assert.equal(await helperReady(dir), false, 'not ready without a helper');
  const server = await serveHelper({ dataDir:dir, command:fakeAgy(dir), check:async () => true });
  try {
    assert.equal(await helperReady(dir), true);
    const at = JSON.parse(fs.readFileSync(path.join(dir, 'agy-helper.json'), 'utf8'));
    assert.equal((await fetch(`http://127.0.0.1:${at.port}/`)).status, 401, 'needs the key');

    const prompt = `line "one"\nline & two é ${'x'.repeat(100000)}`;
    const ok = await runJob(dir, { prompt, cwd:dir, model:'gemini-4-neon-high', conversation:ID }).done;
    assert.equal(ok.code, 0); assert.equal(ok.conversation, ID); assert.equal(ok.status, 'SUCCESS');
    assert.equal(ok.output, `${prompt} | --input-format stream-json --output-format stream-json --model gemini-4-neon-high --conversation ${ID} --mode accept-edits | ${dir}`);

    const bad = await runJob(dir, { prompt:'fail', cwd:dir }).done;
    assert.equal(bad.code, 3); assert.equal(bad.error, 'quota used up');

    fs.rmSync(path.join(dir, 'pid'));
    const slow = runJob(dir, { prompt:'wait', cwd:dir });
    while (!slow.reader.seen.conversation || !fs.existsSync(path.join(dir, 'pid'))) await new Promise(r => setTimeout(r, 20));
    const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
    slow.handle.kill(); await slow.done;
    let alive = true;
    for (let i = 0; i < 100 && alive; i++) { try { process.kill(pid, 0); await new Promise(r => setTimeout(r, 20)); } catch { alive = false; } }
    assert.equal(alive, false, 'agy itself is stopped');
  } finally { server.close(); server.closeAllConnections(); }
  const gone = await runJob(dir, { prompt:'x', cwd:dir }).done;
  assert.match(gone.stderr, /signed in to Windows/);
  fs.rmSync(dir, { recursive:true, force:true });
});

test('agy sessions are listed with their first message and folder, and read as a conversation', () => {
  const dir = temp(), logs = path.join(dir, 'brain', ID, '.system_generated', 'logs');
  fs.mkdirSync(logs, { recursive:true });
  const rows = [{ type:'USER_INPUT', content:'<USER_REQUEST>Fix the bug</USER_REQUEST><USER_INFORMATION>x</USER_INFORMATION>' }, { type:'PLANNER_RESPONSE', source:'MODEL', content:'Fixed.' }].map(x => JSON.stringify(x)).join('\n');
  fs.writeFileSync(path.join(logs, 'transcript.jsonl'), rows);
  const [session] = agySessions({ cliDir:dir, cwdOf:id => id === `antigravity:${ID}` ? '/work/app' : '' });
  assert.equal(session.title, 'Fix the bug'); assert.equal(session.cwd, '/work/app');
  assert.deepEqual(agyMessages(rows).map(m => [m.role, m.text]), [['user', 'Fix the bug'], ['assistant', 'Fixed.']]);
  fs.rmSync(dir, { recursive:true, force:true });
});

test('everything the Shed agent imports is in the bundle other devices download', () => {
  for (const file of AGENT_FILES.filter(f => f.startsWith('server/'))) {
    const text = fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const [, name] of text.matchAll(/from '\.\/([\w-]+\.js)'/g)) assert.ok(AGENT_FILES.includes(`server/${name}`), `${file} needs ${name}`);
  }
});
