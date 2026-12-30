import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRunLog, readTranscriptTerminal, stripAnsi } from '../server/terminal-log.js';
import { createMesh, AGENT_FILES } from '../server/mesh-api.js';
import { meshStore } from '../server/mesh.js';

const temp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shed-rterm-')));

test('createRunLog formats Claude stream-json events, tool calls, outputs, and stderr', () => {
  const log = createRunLog({ harness:'claude', prompt:'Run the tests', cwd:'/work/app', device:'laptop' });
  assert.equal(log.running, true);
  log.pushStdout(`${JSON.stringify({ type:'assistant', message:{ content:[
    { type:'text', text:'Checking test suite.' },
    { type:'tool_use', name:'Bash', input:{ command:'npm test' } },
  ] } })}\n`);
  log.pushStdout(`${JSON.stringify({ type:'user', message:{ content:[
    { type:'tool_result', content:'\u001b[32m167 pass\u001b[0m', is_error:false },
  ] } })}\n`);
  log.pushStderr('warn: slow peer\n');
  log.finish({ status:'completed' });
  assert.equal(log.running, false);
  const text = log.text();
  assert.match(text, /\[claude on laptop · \/work\/app\]/);
  assert.match(text, /❯ Run the tests/);
  assert.match(text, /Checking test suite\./);
  assert.match(text, /⏺ Bash\(npm test\)/);
  assert.match(text, /⎿ 167 pass/);
  assert.match(text, /stderr: warn: slow peer/);
  assert.match(text, /\[completed\]/);
  assert.ok(!text.includes('\u001b'), 'ANSI escape sequences are stripped');
});

test('createRunLog formats Codex JSON events and Antigravity text deltas', () => {
  const codex = createRunLog({ harness:'codex', prompt:'Inspect git' });
  codex.pushStdout(`${JSON.stringify({ type:'item.completed', item:{ type:'command_execution', command:'git status -s', aggregated_output:'M server/index.js', exit_code:0 } })}\n`);
  codex.pushStdout(`${JSON.stringify({ type:'item.completed', item:{ type:'file_change', changes:[{ kind:'update', path:'server/index.js' }] } })}\n`);
  codex.pushStdout(`${JSON.stringify({ type:'item.completed', item:{ type:'agent_message', text:'All clean.' } })}\n`);
  codex.finish({ status:'completed' });
  const cText = codex.text();
  assert.match(cText, /\$ git status -s/);
  assert.match(cText, /⎿ M server\/index\.js/);
  assert.match(cText, /⏺ File change: update server\/index\.js/);
  assert.match(cText, /All clean\./);

  const agy = createRunLog({ harness:'antigravity', prompt:'Say hi' });
  agy.pushStdout(`${JSON.stringify({ event:'step_update', step_update:{ text_delta:'Hello ' } })}\n`);
  agy.pushStdout(`${JSON.stringify({ event:'step_update', step_update:{ text_delta:'world!' } })}\n`);
  agy.pushStdout(`${JSON.stringify({ event:'step_update', step_update:{ tool_call:{ name:'run_command', args:{ CommandLine:'echo ok' } } } })}\n`);
  agy.finish({ status:'failed', error:'quota reached' });
  const aText = agy.text();
  assert.match(aText, /Hello world!/);
  assert.match(aText, /⏺ run_command\(echo ok\)/);
  assert.match(aText, /✗ quota reached/);
});

test('readTranscriptTerminal renders Claude, Codex, and Antigravity JSONL transcripts with tool activity', () => {
  const dir = temp();
  try {
    const claudeFile = path.join(dir, 'claude.jsonl');
    fs.writeFileSync(claudeFile, [
      { type:'user', message:{ content:'Fix the bug' } },
      { type:'assistant', message:{ content:[{ type:'tool_use', name:'Edit', input:{ file_path:'src/a.js' } }] } },
      { type:'user', message:{ content:[{ type:'tool_result', content:'Updated src/a.js' }] } },
      { type:'assistant', message:{ content:[{ type:'text', text:'Done fixing the bug.' }] } },
    ].map(x => JSON.stringify(x)).join('\n'));
    const cOut = readTranscriptTerminal({ harness:'claude', file:claudeFile });
    assert.match(cOut, /❯ Fix the bug/);
    assert.match(cOut, /⏺ Edit\(src\/a\.js\)/);
    assert.match(cOut, /⎿ Updated src\/a\.js/);
    assert.match(cOut, /Done fixing the bug\./);

    const codexFile = path.join(dir, 'codex.jsonl');
    fs.writeFileSync(codexFile, [
      { type:'response_item', payload:{ type:'message', role:'user', content:[{ type:'input_text', text:'Check build' }] } },
      { type:'response_item', payload:{ type:'function_call', name:'shell', arguments:JSON.stringify({ command:'npm run build' }) } },
      { type:'response_item', payload:{ type:'function_call_output', output:JSON.stringify({ output:'Build OK' }) } },
      { type:'response_item', payload:{ type:'message', role:'assistant', content:[{ type:'output_text', text:'Build succeeded.' }] } },
    ].map(x => JSON.stringify(x)).join('\n'));
    const xOut = readTranscriptTerminal({ harness:'codex', file:codexFile });
    assert.match(xOut, /❯ Check build/);
    assert.match(xOut, /⏺ shell\(npm run build\)/);
    assert.match(xOut, /⎿ Build OK/);
    assert.match(xOut, /Build succeeded\./);

    const agyFile = path.join(dir, 'agy.jsonl');
    fs.writeFileSync(agyFile, [
      { type:'USER_INPUT', content:'<USER_REQUEST>List files</USER_REQUEST><USER_INFORMATION>meta</USER_INFORMATION>' },
      { type:'TOOL_CALL', name:'run_command', args:{ CommandLine:'ls -la' } },
      { type:'TOOL_RESULT', output:'README.md' },
      { type:'PLANNER_RESPONSE', source:'MODEL', content:'Here are the files.' },
    ].map(x => JSON.stringify(x)).join('\n'));
    const aOut = readTranscriptTerminal({ harness:'antigravity', file:agyFile });
    assert.match(aOut, /❯ List files/);
    assert.match(aOut, /⏺ run_command\(ls -la\)/);
    assert.match(aOut, /⎿ README\.md/);
    assert.match(aOut, /Here are the files\./);
    assert.equal(stripAnsi('\u001b[31merr\u001b[0m\r\n'), 'err\n');
  } finally {
    fs.rmSync(dir, { recursive:true, force:true });
  }
});

test('mesh-api exposes GET and POST /mesh/v1/s/:id/terminal and includes terminal-log.js in AGENT_FILES', async () => {
  assert.ok(AGENT_FILES.includes('server/terminal-log.js'), 'AGENT_FILES must bundle server/terminal-log.js');

  const dir = temp();
  let seenAskOnly = null;
  let written = null;
  const session = { id:'claude:11111111-2222-3333-4444-555555555555', harness:'claude', title:'Remote test', cwd:dir, liveState:'open', tty:'/dev/ttys009', updatedAt:new Date().toISOString() };
  const mesh = createMesh({
    store:meshStore(dir),
    label:{ claude:'Claude' },
    shedCli:'shed',
    talkers:['claude'],
    sessions:() => [session],
    publicSession:s => ({ ...s }),
    canEnd:s => s.liveState !== 'history',
    sessionMessages:() => [],
    readSessionTerminal:async (s, { askOnly }) => {
      seenAskOnly = askOnly;
      return { tty:s.tty, terminalKind:'tty', interactive:true, canStop:true, ...(askOnly ? {} : { text:'❯ hello from peer Mac' }), question:null };
    },
    writeSessionTerminal:async (s, input) => {
      written = { id:s.id, input };
      if (input.text === 'bad') return { status:400, value:{ error:'Only control keys.' } };
      return { status:200, value:{ ok:true } };
    },
    readyHarnesses:() => ['claude'],
  });

  // Exercise sessionExtra directly over real HTTP req/res for GET, GET ?ask=1, POST control key, and POST error status.
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const m = url.pathname.match(/^\/mesh\/v1\/s\/([^/]+)\/(terminal)$/);
    try {
      if (m) return await mesh.sessionExtra(req, res, decodeURIComponent(m[1]), m[2], url.searchParams);
      res.writeHead(404); res.end('{}');
    } catch (error) {
      res.writeHead(error.status || 400, { 'Content-Type':'application/json' });
      res.end(JSON.stringify({ error:error.message }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const g1 = await fetch(`${base}/mesh/v1/s/${encodeURIComponent(session.id)}/terminal`);
    assert.equal(g1.status, 200);
    const d1 = await g1.json();
    assert.equal(d1.tty, '/dev/ttys009');
    assert.equal(d1.interactive, true);
    assert.equal(d1.text, '❯ hello from peer Mac');
    assert.equal(seenAskOnly, false);

    const g2 = await fetch(`${base}/mesh/v1/s/${encodeURIComponent(session.id)}/terminal?ask=1`);
    assert.equal(g2.status, 200);
    const d2 = await g2.json();
    assert.equal(d2.text, undefined);
    assert.equal(seenAskOnly, true);

    const p1 = await fetch(`${base}/mesh/v1/s/${encodeURIComponent(session.id)}/terminal`, {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ text:'\u0003' }),
    });
    assert.equal(p1.status, 200);
    assert.deepEqual(await p1.json(), { ok:true });
    assert.deepEqual(written, { id:session.id, input:{ text:'\u0003' } });

    const p2 = await fetch(`${base}/mesh/v1/s/${encodeURIComponent(session.id)}/terminal`, {
      method:'POST',
      headers:{ 'Content-Type':'application/json' },
      body:JSON.stringify({ text:'bad' }),
    });
    assert.equal(p2.status, 400);
    assert.deepEqual(await p2.json(), { error:'Only control keys.' });

    const missing = await fetch(`${base}/mesh/v1/s/claude%3Amissing/terminal`);
    assert.equal(missing.status, 404);
  } finally {
    server.close();
    server.closeAllConnections();
  }

  // Verify server/index.js and public/app.js wire remote terminal support end-to-end.
  const indexJs = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  const meshApiJs = fs.readFileSync(new URL('../server/mesh-api.js', import.meta.url), 'utf8');
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(meshApiJs, /\/mesh\\\/v1\\\/s\\\/\(\[\^\/\]\+\)\\\/\(files\|file\|changes\|diff\|end\|terminal\)/);
  assert.match(indexJs, /const remoteTerminal = pathname\.match\(\/\^\\\/api\\\/sessions\\\/\(\[\^\/\]\+\)\\\/terminal\$\/\)/);
  assert.match(indexJs, /readSessionTerminal:readLocalSessionTerminal/);
  assert.match(indexJs, /writeSessionTerminal:writeLocalSessionTerminal/);
  assert.match(appJs, /sessionHasTerminal/);
  assert.match(appJs, /terminalCaptionFor/);
  assert.match(appJs, /syncTerminalControls/);

  fs.rmSync(dir, { recursive:true, force:true });
});
