// Terminal-style activity logs for headless devices (Windows/Linux Shed agents), where there is no macOS Terminal.app
// window to read. Formats both live streaming CLI output (Claude stream-json, Codex --json, Antigravity stream-json)
// and JSONL session transcripts (commands, tool calls, tool output, replies) into readable terminal lines.
import fs from 'node:fs';
import { antigravityUserText } from './agy.js';

const MAX_LINES = 400;
const MAX_CHARS = 120000;
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b/g;

export function stripAnsi(text) {
  return String(text || '').replace(ANSI, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function clip(text, max = 1200) {
  const s = stripAnsi(text).trim();
  if (!s) return '';
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function oneLine(text, max = 140) {
  const s = stripAnsi(text).replace(/\s+/g, ' ').trim();
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

function tailLines(text, maxLines = MAX_LINES) {
  const lines = stripAnsi(text).replace(/\s+$/, '').split('\n');
  const sliced = lines.slice(-maxLines).join('\n');
  return sliced.length > MAX_CHARS ? sliced.slice(-MAX_CHARS) : sliced;
}

function indentBlock(text, prefix = '  ⎿ ', maxLines = 18, maxChars = 1600) {
  const cleaned = clip(text, maxChars);
  if (!cleaned) return '';
  const lines = cleaned.split('\n');
  const shown = lines.length > maxLines ? [...lines.slice(0, maxLines), `… (+${lines.length - maxLines} more lines)`] : lines;
  return shown.map((line, idx) => (idx === 0 ? `${prefix}${line}` : `    ${line}`)).join('\n');
}

function summarizeToolInput(name, input) {
  if (!input || typeof input !== 'object') return oneLine(input, 120);
  const n = String(name || '').toLowerCase();
  if (n === 'bash' || n === 'shell' || n === 'run_command' || n === 'execute_command') {
    return oneLine(input.command || input.CommandLine || input.cmd || '', 160);
  }
  if (input.file_path || input.path || input.Path || input.TargetFile) {
    return oneLine(input.file_path || input.path || input.Path || input.TargetFile, 140);
  }
  if (input.pattern || input.query || input.Query) {
    return oneLine(input.pattern || input.query || input.Query, 120);
  }
  const first = Object.entries(input).find(([, v]) => typeof v === 'string' && v.trim());
  return first ? `${first[0]}=${oneLine(first[1], 100)}` : '';
}

function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(c => (typeof c === 'string' ? c : c?.text || c?.output || '')).filter(Boolean).join('\n');
  }
  if (content && typeof content === 'object') return content.output || content.text || content.stdout || content.stderr || '';
  return '';
}

const usefulUserText = t => {
  const s = String(t || '').trim();
  return s.length > 0 && !/^<(command|local-command|system-reminder)/.test(s) && !s.includes('<environment_context>');
};

// Formats a single parsed JSON event from Claude (stream-json or JSONL transcript).
export function formatClaudeEvent(x) {
  if (!x || typeof x !== 'object') return [];
  const out = [];
  if (x.type === 'assistant' && x.message?.content) {
    const blocks = Array.isArray(x.message.content) ? x.message.content : [{ type: 'text', text: String(x.message.content) }];
    for (const b of blocks) {
      if (b?.type === 'text' && b.text?.trim()) out.push(clip(b.text, 2400));
      else if (b?.type === 'tool_use') {
        const arg = summarizeToolInput(b.name, b.input);
        out.push(`⏺ ${b.name || 'Tool'}${arg ? `(${arg})` : ''}`);
      }
    }
  } else if (x.type === 'user' && !x.isSidechain && x.message?.content) {
    const content = x.message.content;
    if (typeof content === 'string') {
      if (usefulUserText(content)) out.push(`❯ ${clip(content, 800)}`);
    } else if (Array.isArray(content)) {
      for (const b of content) {
        if (b?.type === 'text' && usefulUserText(b.text)) out.push(`❯ ${clip(b.text, 800)}`);
        else if (b?.type === 'tool_result') {
          const txt = toolResultText(b.content);
          const block = indentBlock(txt, b.is_error ? '  ✗ ' : '  ⎿ ');
          if (block) out.push(block);
        }
      }
    }
  } else if (x.type === 'result') {
    if (x.is_error && x.result) out.push(`✗ ${clip(x.result, 1200)}`);
  }
  return out;
}

// Formats a single parsed JSON event from Codex (`codex exec --json` or JSONL transcript).
export function formatCodexEvent(x) {
  if (!x || typeof x !== 'object') return [];
  const out = [];
  // Live `codex exec --json` events
  const item = x.item || x.msg;
  if (x.type === 'item.started' && item) {
    if (item.type === 'command_execution' && item.command) out.push(`$ ${oneLine(item.command, 200)}`);
    else if (item.type === 'mcp_tool_call') out.push(`⏺ ${item.tool || item.name || 'tool'}`);
  } else if (x.type === 'item.completed' && item) {
    if (item.type === 'command_execution') {
      if (item.command) out.push(`$ ${oneLine(item.command, 200)}`);
      const block = indentBlock(item.aggregated_output || item.output || '', item.exit_code ? `  ✗ (exit ${item.exit_code}) ` : '  ⎿ ');
      if (block) out.push(block);
    } else if (item.type === 'file_change') {
      const list = Array.isArray(item.changes) ? item.changes.map(c => `${c.kind || 'edit'} ${c.path || ''}`).join(', ') : '';
      out.push(`⏺ File change${list ? `: ${oneLine(list, 180)}` : ''}`);
    } else if (item.type === 'agent_message') {
      const txt = item.text || item.message || '';
      if (txt.trim()) out.push(clip(txt, 2400));
    } else if (item.type === 'reasoning' && item.text?.trim()) {
      out.push(`· ${oneLine(item.text, 200)}`);
    } else if (item.type === 'error' && item.message) {
      out.push(`✗ ${clip(item.message, 800)}`);
    }
  } else if (x.type === 'error' && (x.message || x.error)) {
    out.push(`✗ ${clip(x.message || x.error?.message || x.error, 800)}`);
  } else if (x.type === 'response_item' && x.payload) {
    // Saved Codex JSONL transcript items
    const p = x.payload;
    if (p.type === 'message' && ['user', 'assistant'].includes(p.role)) {
      const txt = Array.isArray(p.content) ? p.content.filter(c => ['text', 'input_text', 'output_text'].includes(c?.type)).map(c => c.text).join('\n') : (typeof p.content === 'string' ? p.content : '');
      if (p.role === 'user') {
        if (usefulUserText(txt) && !txt.includes('AGENTS.md')) out.push(`❯ ${clip(txt, 800)}`);
      } else if (txt.trim()) out.push(clip(txt, 2400));
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      let args = p.arguments || p.input;
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch {} }
      const summary = summarizeToolInput(p.name, args);
      out.push(`⏺ ${p.name || 'tool'}${summary ? `(${summary})` : ''}`);
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      let txt = typeof p.output === 'string' ? p.output : toolResultText(p.output);
      if (typeof txt === 'string' && txt.startsWith('{')) {
        try { const parsed = JSON.parse(txt); txt = parsed.output || parsed.stdout || parsed.stderr || txt; } catch {}
      }
      const block = indentBlock(txt);
      if (block) out.push(block);
    }
  }
  return out;
}

// Formats a single parsed JSON event from Antigravity (`agy` stream-json or transcript.jsonl).
export function formatAgyEvent(x) {
  if (!x || typeof x !== 'object') return [];
  const out = [];
  if (x.event === 'step_update' && x.step_update) {
    const u = x.step_update;
    if (u.tool_call?.name) {
      const arg = summarizeToolInput(u.tool_call.name, u.tool_call.args || u.tool_call.input);
      out.push(`⏺ ${u.tool_call.name}${arg ? `(${arg})` : ''}`);
    }
    if (u.tool_result) {
      const block = indentBlock(toolResultText(u.tool_result));
      if (block) out.push(block);
    }
  } else if (x.event === 'result' && x.result) {
    if (x.result.error) out.push(`✗ ${clip(x.result.error, 1200)}`);
  } else if (x.type === 'USER_INPUT') {
    const txt = antigravityUserText(x.content);
    if (txt) out.push(`❯ ${clip(txt, 800)}`);
  } else if (x.type === 'PLANNER_RESPONSE' && x.source === 'MODEL') {
    const txt = String(x.content || '').trim();
    if (txt) out.push(clip(txt, 2400));
  } else if (x.type === 'TOOL_CALL' || x.type === 'FUNCTION_CALL') {
    const name = x.name || x.tool || x.toolName || 'tool';
    const arg = summarizeToolInput(name, x.args || x.input || x.arguments);
    out.push(`⏺ ${name}${arg ? `(${arg})` : ''}`);
  } else if (x.type === 'TOOL_RESULT' || x.type === 'FUNCTION_RESPONSE') {
    const block = indentBlock(toolResultText(x.output ?? x.result ?? x.content));
    if (block) out.push(block);
  }
  return out;
}

// Live in-memory terminal log for a headless run on mesh-agent.js.
export function createRunLog({ harness, prompt = '', cwd = '', device = '' } = {}) {
  const chunks = [];
  let stdoutRest = '';
  let streamingDelta = '';
  let running = true;
  let updatedAt = Date.now();
  const header = `[${harness || 'agent'}${device ? ` on ${device}` : ''}${cwd ? ` · ${cwd}` : ''}]`;
  chunks.push(header);
  if (prompt) chunks.push(`❯ ${clip(prompt, 800)}`);

  const trim = () => {
    while (chunks.length > MAX_LINES) chunks.shift();
  };
  const pushEntry = entry => {
    if (!entry) return;
    if (streamingDelta) { chunks.push(streamingDelta.trimEnd()); streamingDelta = ''; }
    chunks.push(entry);
    trim();
    updatedAt = Date.now();
  };
  const handleLine = raw => {
    const line = raw.trim();
    if (!line) return;
    let parsed = null;
    if (line.startsWith('{')) { try { parsed = JSON.parse(line); } catch {} }
    if (!parsed) { pushEntry(stripAnsi(line)); return; }
    // Antigravity streams assistant text in small `text_delta` chunks: stitch them into one live line.
    if (harness === 'antigravity' && parsed.event === 'step_update' && parsed.step_update?.text_delta) {
      streamingDelta = (streamingDelta + stripAnsi(parsed.step_update.text_delta)).slice(-8000);
      updatedAt = Date.now();
      return;
    }
    const items = harness === 'claude' ? formatClaudeEvent(parsed)
      : harness === 'codex' ? formatCodexEvent(parsed)
      : formatAgyEvent(parsed);
    for (const item of items) pushEntry(item);
  };

  return {
    get running() { return running; },
    get updatedAt() { return updatedAt; },
    pushStdout(chunk) {
      const parts = (stdoutRest + String(chunk || '')).split('\n');
      stdoutRest = parts.pop();
      for (const part of parts) handleLine(part);
    },
    pushStderr(chunk) {
      const text = stripAnsi(chunk).trim();
      if (!text) return;
      for (const line of text.split('\n').slice(-20)) {
        if (line.trim()) pushEntry(`stderr: ${line}`);
      }
    },
    finish({ status = 'completed', error = '' } = {}) {
      if (stdoutRest.trim()) handleLine(stdoutRest);
      stdoutRest = '';
      if (streamingDelta) { chunks.push(streamingDelta.trimEnd()); streamingDelta = ''; }
      running = false;
      if (error && status !== 'completed') pushEntry(`✗ ${clip(error, 1200)}`);
      pushEntry(`[${status}]`);
    },
    text(maxLines = MAX_LINES) {
      const all = streamingDelta ? [...chunks, streamingDelta] : chunks;
      return tailLines(all.join('\n\n'), maxLines);
    },
  };
}

// Reads the tail of a saved JSONL transcript and formats it as a terminal-style activity log.
export function readTranscriptTerminal(session, maxLines = MAX_LINES) {
  if (!session?.file) return '';
  let raw = '';
  try {
    const size = fs.statSync(session.file).size;
    if (size > 4 * 1024 * 1024) {
      const fd = fs.openSync(session.file, 'r');
      try {
        const buf = Buffer.alloc(2 * 1024 * 1024);
        fs.readSync(fd, buf, 0, buf.length, size - buf.length);
        raw = buf.toString('utf8');
        const nl = raw.indexOf('\n');
        if (nl >= 0) raw = raw.slice(nl + 1);
      } finally { fs.closeSync(fd); }
    } else {
      raw = fs.readFileSync(session.file, 'utf8');
    }
  } catch { return ''; }

  const formatter = session.harness === 'claude' ? formatClaudeEvent
    : session.harness === 'codex' ? formatCodexEvent
    : formatAgyEvent;
  const entries = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let parsed;
    try { parsed = JSON.parse(line); } catch { continue; }
    for (const item of formatter(parsed)) entries.push(item);
  }
  if (!entries.length) return '';
  return tailLines(entries.slice(-160).join('\n\n'), maxLines);
}
