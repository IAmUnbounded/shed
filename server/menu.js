// Reads the choice an agent is asking for from its terminal screen, so the phone can show the real options.
// Claude and Codex draw a list with a pointer (❯ or ›) on the highlighted option and a hint line under it, for example:
//
//    ❯ No, exit                                 ❯ 1. Yes
//      Yes, I trust this folder                   2. Yes, and don't ask again for this command
//                                                 3. No, and tell Claude what to do differently (esc)
//    Enter to confirm · Esc to cancel
//                                               Esc to cancel · Tab to amend
//
// Some lists are numbered and some are not, and a number plus Return does not choose on unnumbered ones (the Return
// picks the highlighted option instead). So Shed always chooses by moving the pointer with arrow keys, then Return.
const POINTER = /^(\s*)([❯›])\s+(\S.*)$/;
const HINT = /Enter to confirm|Esc to cancel|Press enter|to cancel|Tab to amend|enter to select|enter Confirm|enter Toggle|to navigate/i;
const RULE = /^\s*[─━]{3,}\s*$/;
// Questions with several options and a description under each put the hint far below the pointer.
const HINT_REACH = 30;

// Antigravity's questions end with a line of keys where its input box normally is, and its pointer is a plain ">":
//
//    Run this command?
//    > 1. Yes, run command
//      2. Yes, and always allow in this conversation for commands that start with 'npm
//    test'
//      3. No, cancel
//
//      ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command
//    esc to cancel                                              auto · Gemini Neon · high
//
// Only that line counts: its replies can hold any words ("Trust This Computer?", "Do you want to…"), and the footer says
// "esc to cancel" both while it works and while it asks.
const AG_KEYS = /[↑↓]\s*Navigate\b|enter (Confirm|Toggle|Select|Submit)\b|Enter to confirm|Press enter to|\[y\/n\]|\(y\/n\)/i;
function agyKeysAt(lines) {
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 3; i--) {
    if (!lines[i].trim()) continue;
    if (RULE.test(lines[i])) return -1; // the input box: nothing is being asked
    if (AG_KEYS.test(lines[i])) return i;
    seen++;
  }
  return -1;
}
const linesOf = screen => String(screen || '').replace(/\r/g, '').split('\n').map(line => line.replace(/\s+$/, ''));
export const antigravityAsking = screen => agyKeysAt(linesOf(screen)) >= 0;
function findAntigravityMenu(lines) {
  const keys = agyKeysAt(lines);
  if (keys < 0 || !/Navigate/i.test(lines[keys])) return null;
  let end = keys - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  let start = end;
  while (start > 0 && lines[start - 1].trim()) start--;
  const block = lines.slice(start, end + 1);
  const numbered = block.some(line => /^\s*>\s+\d+\.\s/.test(line));
  const pointerLine = block.find(line => /^\s*>\s+\S/.test(line));
  const pointerMatch = pointerLine?.match(/^(\s*>\s+)(\S.*)$/);
  const column = pointerMatch ? pointerMatch[1].length : -1;
  const textAt = line => line.length - line.trimStart().length;
  const options = [];
  let current = -1;
  if (numbered) {
    const row = /^\s*(>?)\s+(\d+\.\s.*)$/;
    for (const [i, line] of block.entries()) {
      const m = line.match(row);
      if (m) { if (m[1]) current = options.length; options.push({ at:start + i, lines:[m[2].trim()] }); }
      else if (options.length) options[options.length - 1].lines.push(line.trim());
    }
  } else if (column >= 0) {
    const ptrIdx = block.indexOf(pointerLine);
    const isOpt = line => {
      const pm = line.match(/^(\s*>\s+)(\S.*)$/);
      if (pm) return true;
      return line.trim() && textAt(line) === column;
    };
    const isCont = line => line.trim() && !/^\s*>\s+/.test(line) && textAt(line) > column;
    let optStart = ptrIdx;
    while (optStart > 0 && (isOpt(block[optStart - 1]) || isCont(block[optStart - 1]))) optStart--;
    while (optStart < ptrIdx && !isOpt(block[optStart])) optStart++;
    for (let i = optStart; i < block.length; i++) {
      const line = block[i];
      const pm = line.match(/^(\s*>\s+)(\S.*)$/);
      if (pm) { current = options.length; options.push({ at:start + i, lines:[pm[2].trim()] }); }
      else if (isOpt(line)) options.push({ at:start + i, lines:[line.trim()] });
      else if (isCont(line) && options.length) options[options.length - 1].lines.push(line.trim());
      else break;
    }
  }
  return options.length < 2 || current < 0 || options.length > 12 ? null : { options, current, hint:keys, agent:'antigravity' };
}

// Where the options are on the screen: { options:[{ at, lines }], current, hint }, or null when nothing is being asked.
function findMenu(lines) {
  const agy = findAntigravityMenu(lines);
  if (agy) return agy;
  // The last pointer line with a hint below it (the input box's own ❯ has no hint, so it is skipped).
  let at = -1, hint = -1;
  for (let i = lines.length - 1; i >= 0 && at < 0; i--) {
    if (!POINTER.test(lines[i])) continue;
    const below = lines.slice(i + 1, i + 1 + HINT_REACH).findIndex(line => HINT.test(line));
    if (below >= 0) { at = i; hint = i + 1 + below; }
    // Some questions have no hint (Claude's "Ready to submit your answers?"): a numbered list that ends the screen.
    else if (/^\d+\.\s/.test(lines[i].match(POINTER)[3]) && lines.slice(i + 1).every(line => !line.trim() || /^\s+(\d+\.\s|\s{3,}\S)/.test(line))
      && lines.slice(i + 1).some(line => /^\s+\d+\.\s/.test(line))) { at = i; hint = lines.length; }
  }
  if (at < 0) return null;
  // A pointer after the hint is the input box: the question was already answered.
  if (lines.slice(hint + 1).some(line => /^\s*[❯›](\s|$)/.test(line))) return null;
  const [, , , first] = lines[at].match(POINTER);
  let column = lines[at].length - first.length; // where the option text starts
  // On a form's own Next or Submit row, which is indented further, the numbered options above it give the column.
  if (/^(Submit|Next)$/.test(first)) column = lines.slice(Math.max(0, at - HINT_REACH), at).findLast(line => /^\s+\d+\.\s/.test(line))?.search(/\S/) ?? column;
  // An option line starts its text in the same column as the highlighted one; deeper lines continue the option above,
  // except a multi-choice question's own "Next" or "Submit" row.
  const textAt = line => line.length - line.trimStart().length;
  const isSubmit = line => /^(Submit|Next)$/.test(line.trim());
  const isOption = line => line.trim() && !HINT.test(line) && !RULE.test(line) && (POINTER.test(line) || isSubmit(line) || textAt(line) === column);
  const isContinuation = line => line.trim() && !HINT.test(line) && !RULE.test(line) && !POINTER.test(line) && !isSubmit(line) && textAt(line) > column;
  const label = line => (POINTER.test(line) ? line.match(POINTER)[3] : line.trim()).trim();
  let start = at;
  while (start > 0 && (isOption(lines[start - 1]) || isContinuation(lines[start - 1]))) start--;
  while (start < at && !isOption(lines[start])) start++;
  const options = [];
  let current = -1;
  for (let i = start; i < hint; i++) {
    const line = lines[i];
    if (isOption(line)) {
      if (i === at) current = options.length;
      options.push({ at:i, lines:[label(line)] });
    } else if (isContinuation(line) && options.length) options[options.length - 1].lines.push(line.trim());
    else if (!line.trim() || RULE.test(line)) continue; // a gap or a divider between options (for example "Chat about this")
    else break;
  }
  if (options.length < 2 || current < 0 || options.length > 12) return null;
  return { options, current, hint };
}
export function parseMenu(screen) {
  const menu = findMenu(linesOf(screen).slice(-70));
  return menu && { options:menu.options.map(option => option.lines.join(' ')), current:menu.current };
}

// The whole question, for the card in the chat: what is asked, what it is about (the command, the diff, the plan) and
// each option with its description. `key` names the question whatever is ticked or highlighted, so an answer is only
// typed into the question the person saw.
const DASHED = /^\s*╌{10,}\s*$/, EDGE = /^\s*[─━▔]{20,}\s*$/;
const NUMBER = /^\d+\.\s+/, TICK = /^\[(.?)\]\s*/;
// Options that take the person's own words. Claude's turns into a text field; the other two open one when chosen.
const OWN_WORDS = /^(Type something( else)?|Tell Claude what to change)\.?$/i, OPENS_FIELD = /^(Write-in|None of the above)\b/i;
const FIELD_KEYS = /^\s*(enter Submit · esc Back|tab or esc to clear notes)/i;
const indentOf = line => line.length - line.trimStart().length;
function dedent(lines) {
  const from = lines.findIndex(line => line.trim()), to = lines.findLastIndex(line => line.trim());
  if (from < 0) return '';
  const kept = lines.slice(from, to + 1), least = Math.min(...kept.filter(line => line.trim()).map(indentOf));
  return kept.map(line => line.slice(least)).join('\n').replace(/\n{3,}/g, '\n\n');
}
// Claude lists the questions of one form in a row, with a mark on the answered ones: "Ask  Colour ✔   Extras   Submit".
function formSteps(line) {
  const old = /^\s*←.*→\s*$/.test(line), row = line.replace(/^\s*(←|Ask\b)\s*/, '').replace(/→\s*$/, '');
  if (!old && !/^\s*Ask(\s{2,}|\s+·\s)\S/.test(line)) return null;
  return row.replace(/^·\s*/, '').split(/\s{2,}/).map(part => part.trim()).filter(Boolean)
    .map(part => ({ label:part.replace(/^[☐☒✔]\s*|\s*✔$/g, '').trim(), done:/☒|✔$/.test(part) })).filter(step => !/^Submit$/.test(step.label));
}
export function readQuestion(screen) {
  const lines = linesOf(screen).slice(-120);
  const menu = findMenu(lines) || findField(lines);
  if (!menu) return null;
  const width = Math.max(80, ...lines.map(line => line.length));
  // Above the options: everything back to a full-width rule, or to the last line of the conversation (Codex starts those
  // at the left edge; its questions are indented).
  const top = menu.options.length ? menu.options[0].at : menu.hint;
  let from = top, ruled = false;
  while (from > 0 && top - from < 90) {
    const line = lines[from - 1];
    if (EDGE.test(line)) {
      // Claude's plan approval draws a rule between the plan and its question; the plan starts at the ▔ line above it.
      const plan = !ruled && lines.slice(Math.max(0, from - 90), from).findLastIndex(l => /^\s*▔{20,}/.test(l));
      const planAt = plan === false || plan < 0 ? -1 : Math.max(0, from - 90) + plan;
      ruled = true;
      if (planAt >= 0 && planAt < from - 1 && !lines.slice(planAt + 1, from).some(l => /^[⏺❯]/.test(l))) { from = planAt + 1; }
      break;
    }
    if (menu.agent !== 'antigravity' && /^[^\s\d]/.test(line) && !DASHED.test(line) && !formSteps(line)) break;
    from--;
  }
  const above = lines.slice(from, top).filter(line => !DASHED.test(line) && !EDGE.test(line));
  const steps = above.map(formSteps).find(Boolean) || null;
  if (steps) above.splice(0, above.findIndex(line => formSteps(line)) + 1);
  const paragraphs = [];
  for (const line of above) {
    if (!line.trim()) paragraphs.push([]);
    else (paragraphs.at(-1) || paragraphs[paragraphs.push([]) - 1]).push(line);
  }
  const blocks = paragraphs.filter(block => block.length);
  const flat = block => block.map(line => line.trim()).join(' ');
  let title = '', question = '', progress = '', detail = '';
  const labels = menu.options.map(option => option.lines[0].replace(NUMBER, ''));
  const review = labels[0] === 'Submit answers';
  if (steps && !review) { question = blocks.map(flat).join('\n'); }
  else if (review) { question = 'Send these answers?'; detail = blocks.filter(block => !/^Ready to submit|^Review your answers/.test(flat(block))).map(dedent).join('\n\n'); }
  else {
    const counted = blocks.findIndex(block => /^\s*Question \d+\/\d+/.test(block[0]));
    if (counted >= 0) {
      const m = blocks[counted][0].trim().match(/^Question (\d+)\/(\d+)(?:\s*\([^)]*\))?:?\s*(.*)$/);
      progress = Number(m[2]) > 1 ? `Question ${m[1]} of ${m[2]}` : '';
      question = [m[3], ...blocks[counted].slice(1).map(line => line.trim()), ...blocks.slice(counted + 1).map(flat)].filter(text => text && !/^Your answer:/.test(text)).join(' ');
    } else {
      const asks = blocks.map((block, i) => (/\?/.test(flat(block)) ? i : -1)).filter(i => i >= 0);
      // Codex puts its question first and the reason and command under it; Claude and Antigravity end with it.
      let at = !asks.length ? blocks.length - 1 : !ruled && menu.agent !== 'antigravity' ? asks[0] : asks.at(-1);
      if (at >= 0) {
        question = flat(blocks[at]);
        const rest = blocks.filter((_, i) => i !== at);
        if (ruled && rest.length && rest[0][0].trim().length < 40 && !/[?:]$/.test(rest[0][0].trim())) title = rest[0].shift().trim();
        detail = dedent(rest.filter(block => block.length).flatMap((block, i) => (i ? ['', ...block] : block)));
      }
    }
  }
  if (/^Ready to code/.test(detail) || /^Ready to code/.test(title) || /Here is Claude's plan:/.test(detail)) { title = 'Plan'; detail = detail.replace(/^\s*Ready to code\?\s*/, '').replace(/^\s*Here is Claude's plan:\s*/, ''); }
  const form = Boolean(steps || progress || counts(blocks));
  const typed = /enter to submit/i.test(lines[menu.hint] || '') && Boolean(steps);
  const options = menu.options.map((option, i) => {
    let [first, ...rest] = option.lines;
    first = first.replace(NUMBER, '');
    const tick = first.match(TICK);
    if (tick) first = first.replace(TICK, '');
    // A wrapped label and a description look alike. It is a wrap only when the next word had no room left on the line above.
    let label = first, prevLength = (lines[option.at] || '').length;
    while (rest.length && prevLength + 1 + rest[0].split(' ')[0].length >= width - 6) { label += ` ${rest[0]}`; prevLength = lines[option.at + option.lines.length - rest.length].length; rest = rest.slice(1); }
    let description = rest.join(' ');
    const columns = !description && label.match(/^(\S.*?)\s{2,}(\S.*)$/); // Codex puts descriptions in a second column
    if (columns) [, label, description] = columns;
    const own = OWN_WORDS.test(label) || (typed && i === menu.current && !/^(Submit|Next)$/.test(label));
    return {
      label, ...(description && !(own && /shift\+tab/.test(description)) ? { description } : {}),
      ...(tick ? { checked:Boolean(tick[1].trim()) } : {}),
      ...(own || OPENS_FIELD.test(label) ? { text:own ? 'inline' : 'opens' } : {}),
      ...(/^(Submit|Next)$/.test(label) ? { submit:true } : {}),
    };
  });
  // In a form, what was typed earlier stands where "Type something else" was: the ticked last row above Next.
  const multi = options.some(option => option.checked !== undefined);
  if (multi && steps && !options.some(option => option.text)) {
    const last = options.findLastIndex(option => option.checked !== undefined);
    if (last >= 0) options[last].text = 'inline';
  }
  const deny = options.findIndex(option => /^No\b(?!, exit)/i.test(option.label));
  const key = [question, detail, progress, ...options.map(option => (option.text === 'inline' ? '…' : option.label))].join('\u0001');
  return {
    key:hash(key), question:question || 'It needs your answer', ...(title ? { title } : {}), ...(progress ? { progress } : {}), ...(steps?.length > 1 ? { steps } : {}),
    ...(detail ? { detail:detail.slice(-6000) } : {}), options, current:menu.current, multi, form, ...(menu.typing ? { typing:true } : {}), ...(deny >= 0 && !form ? { deny } : {}),
    // Antigravity ticks with Space and Return sends the whole form; Claude's Return ticks the row it is on.
    returnSubmits:multi && !options.some(option => option.submit),
  };
}
const counts = blocks => blocks.some(block => /^\s*Question \d+\/\d+/.test(block[0]));
// The text field Antigravity ("Your answer:") and Codex ("Add notes") open once their own-words option is chosen.
function findField(lines) {
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 3; i--) {
    if (!lines[i].trim()) continue;
    if (RULE.test(lines[i])) return null;
    if (FIELD_KEYS.test(lines[i])) {
      let start = i;
      while (start > 0 && i - start < 40 && !/^\s*Question \d+\/\d+/.test(lines[start])) start--;
      if (!/^\s*Question \d+\/\d+/.test(lines[start])) return null;
      const end = lines.findIndex((line, n) => n > start && /^\s*[>›]?\s*\d+\.\s/.test(line));
      return { options:[], current:-1, hint:end > start ? end : i, typing:true, agent:/esc Back/.test(lines[i]) ? 'antigravity' : 'codex' };
    }
    seen++;
  }
  return null;
}
function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
// Moving the pointer by `steps` rows.
export const moveKeys = steps => (steps > 0 ? '\u001b[B' : '\u001b[A').repeat(Math.abs(steps));

// The keys that move the pointer from the highlighted option to `index`; the Return that follows makes the choice.
export function keysToChoose(menu, index) {
  return moveKeys(index - menu.current);
}
