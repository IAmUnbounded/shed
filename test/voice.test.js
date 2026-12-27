import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_VOICE_PREFS,
  cleanTextForSpeech,
  splitSpeechChunks,
  mergeTranscript,
  pickPreferredVoice,
  detectSpeechSupport,
  loadVoicePrefs,
  saveVoicePrefs,
} from '../public/voice.js';

test('cleanTextForSpeech strips Markdown noise and summarizes code blocks and tables', () => {
  const md = [
    '## Summary',
    '',
    'Updated **auth** in `server/index.js` and fixed *login*:',
    '',
    '```js',
    'const secret = 123;',
    'console.log(secret);',
    '```',
    '',
    'See [the docs](https://docs.example.com/guide?ref=1) or https://www.tailscale.com/kb/1234.',
    '',
    '| Col A | Col B |',
    '| --- | --- |',
    '| 1 | 2 |',
  ].join('\n');

  const spoken = cleanTextForSpeech(md);
  assert.match(spoken, /Summary\./);
  assert.match(spoken, /Updated auth in server\/index\.js and fixed login:/);
  assert.match(spoken, /Code snippet omitted\./);
  assert.doesNotMatch(spoken, /console\.log|```|\*\*|https?:\/\//);
  assert.match(spoken, /the docs/);
  assert.match(spoken, /tailscale\.com/);
  assert.match(spoken, /Table omitted\./);
});

test('cleanTextForSpeech truncates very long replies at a clean boundary', () => {
  const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i + 1} is complete and readable.`).join(' ');
  const spoken = cleanTextForSpeech(long, { maxChars: 240 });
  assert.ok(spoken.length <= 280);
  assert.match(spoken, /See the screen for the rest\.$/);
});

test('splitSpeechChunks breaks long prose into short sentence-aware chunks', () => {
  const text = 'First short sentence. Second short sentence. Third sentence that goes on and on with extra words so that it definitely exceeds the chunk boundary cleanly.';
  const chunks = splitSpeechChunks(text, 70);
  assert.ok(chunks.length >= 3);
  for (const chunk of chunks) assert.ok(chunk.length <= 70, `chunk too long: ${chunk.length}`);
  assert.deepEqual(splitSpeechChunks('   '), []);
});

test('mergeTranscript joins existing composer text, final speech, and interim speech cleanly', () => {
  assert.equal(mergeTranscript('', 'hello world', 'how are'), 'hello world how are');
  assert.equal(mergeTranscript('Fix the bug ', 'in auth', ''), 'Fix the bug in auth');
  assert.equal(mergeTranscript('Existing', '', 'typing'), 'Existing typing');
  assert.equal(mergeTranscript('', '', ''), '');
});

test('pickPreferredVoice respects saved voice and prefers natural language-matched voices', () => {
  const voices = [
    { name: 'Albert', lang: 'en-US', voiceURI: 'albert', localService: true },
    { name: 'Samantha (Enhanced)', lang: 'en-US', voiceURI: 'samantha-enh', localService: true },
    { name: 'Amelie', lang: 'fr-FR', voiceURI: 'amelie', localService: true },
  ];
  assert.equal(pickPreferredVoice(voices, 'en-US', '').voiceURI, 'samantha-enh');
  assert.equal(pickPreferredVoice(voices, 'fr-FR', '').voiceURI, 'amelie');
  assert.equal(pickPreferredVoice(voices, 'en-US', 'albert').voiceURI, 'albert');
  assert.equal(pickPreferredVoice([], 'en-US', ''), null);
});

test('detectSpeechSupport checks standard, webkit, and secure context flags', () => {
  class FakeRec {}
  class FakeUtter {}
  const full = detectSpeechSupport({
    webkitSpeechRecognition: FakeRec,
    speechSynthesis: {},
    SpeechSynthesisUtterance: FakeUtter,
    isSecureContext: true,
  });
  assert.equal(full.recognition, true);
  assert.equal(full.synthesis, true);
  assert.equal(full.secureContext, true);
  assert.equal(full.RecognitionCtor, FakeRec);

  const unsupported = detectSpeechSupport({ isSecureContext: false });
  assert.equal(unsupported.recognition, false);
  assert.equal(unsupported.synthesis, false);
  assert.equal(unsupported.secureContext, false);
});

test('loadVoicePrefs and saveVoicePrefs persist valid preferences and recover from corrupt storage', () => {
  const map = new Map();
  const storage = {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };

  assert.deepEqual(loadVoicePrefs(storage), DEFAULT_VOICE_PREFS);
  saveVoicePrefs({ autoSend: false, autoSpeak: true, handsFree: true, rate: 1.25, lang: 'en-GB', voiceURI: 'v1' }, storage);
  assert.deepEqual(loadVoicePrefs(storage), {
    autoSend: false,
    autoSpeak: true,
    handsFree: true,
    rate: 1.25,
    lang: 'en-GB',
    voiceURI: 'v1',
  });

  // Corrupt JSON falls back to defaults.
  map.set('shed.voice.prefs', '{bad json');
  assert.deepEqual(loadVoicePrefs(storage), DEFAULT_VOICE_PREFS);
});

test('Shed server enables microphone=(self) and bundles voice.js in shell cache and HTML', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const serverSrc = fs.readFileSync(path.join(root, 'server/index.js'), 'utf8');
  const htmlSrc = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const swSrc = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');

  assert.match(serverSrc, /'Permissions-Policy':'camera=\(\), microphone=\(self\), geolocation=\(\)'/);
  assert.match(htmlSrc, /id="voice-overlay"/);
  assert.match(htmlSrc, /id="voice-mode-btn"/);
  assert.match(htmlSrc, /data-voice-dictate="phone"/);
  assert.match(htmlSrc, /data-voice-dictate="new"/);
  assert.match(htmlSrc, /data-voice-dictate="followup"/);
  assert.match(swSrc, /'\/voice\.js'/);
  assert.match(appSrc, /'\/voice\.js'/);
});

test('cleanTextForSpeech omits a Markdown table at EOF without trailing newline', () => {
  const md = 'Here are the stats:\n\n| Name | Value |\n| --- | --- |\n| Speed | Fast |';
  const spoken = cleanTextForSpeech(md);
  assert.match(spoken, /Here are the stats:/);
  assert.match(spoken, /Table omitted\./);
  assert.doesNotMatch(spoken, /\|/);
});
