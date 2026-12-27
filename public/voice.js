// Pure helpers for Shed's Voice Mode (speech-to-text dictation + text-to-speech playback).
// Zero external dependencies; works in both the browser and Node tests.

export const VOICE_PREFS_KEY = 'shed.voice.prefs';

export const DEFAULT_VOICE_PREFS = Object.freeze({
  autoSend: true,
  autoSpeak: true,
  handsFree: false,
  rate: 1.05,
  lang: '',
  voiceURI: '',
});

export function loadVoicePrefs(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  try {
    const raw = storage?.getItem(VOICE_PREFS_KEY);
    if (!raw) return { ...DEFAULT_VOICE_PREFS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_VOICE_PREFS };
    const rate = Number(parsed.rate);
    return {
      autoSend: typeof parsed.autoSend === 'boolean' ? parsed.autoSend : DEFAULT_VOICE_PREFS.autoSend,
      autoSpeak: typeof parsed.autoSpeak === 'boolean' ? parsed.autoSpeak : DEFAULT_VOICE_PREFS.autoSpeak,
      handsFree: typeof parsed.handsFree === 'boolean' ? parsed.handsFree : DEFAULT_VOICE_PREFS.handsFree,
      rate: Number.isFinite(rate) && rate >= 0.7 && rate <= 1.8 ? Math.round(rate * 100) / 100 : DEFAULT_VOICE_PREFS.rate,
      lang: typeof parsed.lang === 'string' ? parsed.lang.slice(0, 20) : '',
      voiceURI: typeof parsed.voiceURI === 'string' ? parsed.voiceURI.slice(0, 200) : '',
    };
  } catch {
    return { ...DEFAULT_VOICE_PREFS };
  }
}

export function saveVoicePrefs(prefs, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  const clean = {
    autoSend: Boolean(prefs?.autoSend),
    autoSpeak: Boolean(prefs?.autoSpeak),
    handsFree: Boolean(prefs?.handsFree),
    rate: Number.isFinite(Number(prefs?.rate)) ? Math.min(1.8, Math.max(0.7, Math.round(Number(prefs.rate) * 100) / 100)) : DEFAULT_VOICE_PREFS.rate,
    lang: typeof prefs?.lang === 'string' ? prefs.lang.slice(0, 20) : '',
    voiceURI: typeof prefs?.voiceURI === 'string' ? prefs.voiceURI.slice(0, 200) : '',
  };
  try { storage?.setItem(VOICE_PREFS_KEY, JSON.stringify(clean)); } catch { /* private mode or quota */ }
  return clean;
}

// Turns an agent's Markdown reply into natural spoken prose: skips raw code dumps, tables, and punctuation noise.
export function cleanTextForSpeech(markdown, { maxChars = 1400 } = {}) {
  let text = String(markdown || '').replace(/\r\n?/g, '\n');
  if (!text.trim()) return '';

  // Replace fenced code blocks with a brief spoken cue.
  text = text.replace(/```[^\n]*\n[\s\S]*?```/g, '\nCode snippet omitted.\n');
  text = text.replace(/~~~[^\n]*\n[\s\S]*?~~~/g, '\nCode snippet omitted.\n');

  // Collapse multi-line Markdown tables into a short note.
  text = text.replace(/(?:^\|[^\n]+\|[ \t]*(?:\n|$)){2,}/gm, '\nTable omitted.\n');

  // Markdown images ![alt](url) -> alt, links [label](url) -> label.
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

  // Simplify raw URLs to their hostname so TTS doesn't spell out query strings.
  text = text.replace(/\bhttps?:\/\/([^\s/]+)[^\s)]*/gi, (_, host) => host.replace(/^www\./i, ''));

  // Remove HTML tags and inline code backticks.
  text = text.replace(/<[^>]+>/g, ' ');
  text = text.replace(/`([^`]+)`/g, '$1');

  // Remove headings, blockquotes, horizontal rules, list markers, and emphasis syntax.
  text = text.replace(/^\s*[-*_]{3,}\s*$/gm, ' ');
  text = text.replace(/^\s*#{1,6}\s+/gm, '');
  text = text.replace(/^\s*>\s?/gm, '');
  text = text.replace(/^\s*(?:[-*+•]|\d+\.)\s+/gm, '');
  text = text.replace(/(\*\*|__|~~)(.*?)\1/g, '$2');
  text = text.replace(/(^|[\s(])([*_])([^*\n_]+)\2(?=[\s).,!?;:]|$)/g, '$1$3');

  // Collapse consecutive omitted cues.
  text = text.replace(/(?:Code snippet omitted\.\s*){2,}/g, 'Code snippets omitted. ');

  // Normalize line breaks into natural pauses and collapse whitespace.
  text = text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => (/[.!?…:;]$/.test(line) ? line : `${line}.`))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length > maxChars) {
    const slice = text.slice(0, maxChars);
    const sentenceEnd = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
    const cut = sentenceEnd > maxChars * 0.55 ? slice.slice(0, sentenceEnd + 1) : slice.slice(0, Math.max(slice.lastIndexOf(' '), maxChars * 0.7)).replace(/[\s,;:.-]+$/, '') + '.';
    text = `${cut} See the screen for the rest.`;
  }

  return text;
}

// Splits spoken text into sentence-aware chunks so Chrome & iOS Safari never silently truncate long utterances.
export function splitSpeechChunks(text, maxLen = 200) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?…]+[.!?…]*\s*/g)?.map(s => s.trim()).filter(Boolean) || [clean];
  const chunks = [];
  let current = '';

  const pushLong = segment => {
    let rest = segment.trim();
    while (rest.length > maxLen) {
      let cut = rest.lastIndexOf(', ', maxLen);
      if (cut < maxLen * 0.4) cut = rest.lastIndexOf(' ', maxLen);
      if (cut < maxLen * 0.3) cut = maxLen;
      chunks.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).replace(/^,\s*/, '').trim();
    }
    if (rest) chunks.push(rest);
  };

  for (const sentence of sentences) {
    if (!current) {
      if (sentence.length > maxLen) pushLong(sentence);
      else current = sentence;
    } else if (current.length + 1 + sentence.length <= maxLen) {
      current = `${current} ${sentence}`;
    } else {
      chunks.push(current);
      if (sentence.length > maxLen) {
        current = '';
        pushLong(sentence);
      } else {
        current = sentence;
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

// Combines pre-existing composer text with finalized and live interim speech recognition text.
export function mergeTranscript(base, finalText, interimText = '') {
  const parts = [];
  const b = String(base || '').replace(/\s+$/, '');
  const f = String(finalText || '').trim();
  const i = String(interimText || '').trim();
  if (b) parts.push(b);
  if (f) parts.push(f);
  if (i) parts.push(i);
  return parts.join(' ');
}

const PREFERRED_VOICE_RE = /enhanced|premium|natural|neural|siri|samantha|ava|allison|alex|daniel|karen|google/i;

export function pickPreferredVoice(voices, lang = '', savedVoiceURI = '') {
  const list = Array.isArray(voices) ? voices : [];
  if (!list.length) return null;
  if (savedVoiceURI) {
    const exact = list.find(v => v.voiceURI === savedVoiceURI || v.name === savedVoiceURI);
    if (exact) return exact;
  }
  const target = (lang || '').toLowerCase();
  const primary = target.split('-')[0];
  const score = voice => {
    const vLang = String(voice.lang || '').toLowerCase();
    let s = 0;
    if (target && vLang === target) s += 50;
    else if (primary && (vLang === primary || vLang.startsWith(`${primary}-`))) s += 30;
    else if (!target && (vLang === 'en-us' || vLang.startsWith('en'))) s += 15;
    if (PREFERRED_VOICE_RE.test(voice.name || '')) s += 20;
    if (voice.localService) s += 5;
    if (voice.default) s += 3;
    return s;
  };
  return [...list].sort((a, b) => score(b) - score(a))[0] || list[0];
}

export function detectSpeechSupport(win = typeof window !== 'undefined' ? window : globalThis) {
  const RecognitionCtor = win?.SpeechRecognition || win?.webkitSpeechRecognition || null;
  const synthesis = Boolean(win?.speechSynthesis && typeof win.SpeechSynthesisUtterance === 'function');
  const secureContext = win?.isSecureContext !== false;
  return {
    recognition: Boolean(RecognitionCtor),
    synthesis,
    secureContext,
    RecognitionCtor,
  };
}
