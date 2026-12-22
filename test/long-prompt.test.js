import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { inlinePrompt, MAX_INLINE_PROMPT } from '../server/long-prompt.js';
import { queueStore } from '../server/queue.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'shed-long-'));
const fileIn = text => text.match(/saved at:\n(.+)\n/)[1];

test('a prompt that fits is passed through untouched', () => {
  const dir = tmp(), text = 'x'.repeat(MAX_INLINE_PROMPT);
  assert.equal(inlinePrompt(text, dir, dir), text);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a longer prompt is saved whole in the project, out of git, and the agent is pointed at it', () => {
  const project = tmp(), text = `Fix this log ${'é🙂 line\n'.repeat(300000)}`;
  execFileSync('git', ['init', '-q', project]);
  const sent = inlinePrompt(text, project, tmp());
  assert.ok(sent.length < 3000);
  assert.ok(sent.startsWith('Fix this log'));
  assert.ok(fileIn(sent).startsWith(path.join(project, '.shed', 'prompts')));
  assert.equal(fs.readFileSync(fileIn(sent), 'utf8'), text);
  assert.equal(execFileSync('git', ['-C', project, 'status', '--porcelain'], { encoding:'utf8' }), '');
});

test('without a project folder it is saved in Shed\'s data folder', () => {
  const data = tmp();
  assert.ok(fileIn(inlinePrompt('y'.repeat(50000), '', data)).startsWith(data));
});

test('queued messages can be any length', () => {
  const prompt = 'z'.repeat(500000);
  assert.equal(queueStore(tmp()).enqueue({ sessionId:'codex:1', prompt }).prompt, prompt);
});
