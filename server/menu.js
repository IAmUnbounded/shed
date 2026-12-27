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
const AG_KEYS = /[↑↓]\s*Navigate\b|enter (Confirm|Toggle|Select)\b|Enter to confirm|Press enter to|\[y\/n\]|\(y\/n\)/i;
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
function parseAntigravityMenu(lines) {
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
    for (const line of block) {
      const m = line.match(row);
      if (m) { if (m[1]) current = options.length; options.push(m[2].trim()); }
      else if (options.length) options[options.length - 1] += ` ${line.trim()}`;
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
      if (pm) { current = options.length; options.push(pm[2].trim()); }
      else if (isOpt(line)) options.push(line.trim());
      else if (isCont(line) && options.length) options[options.length - 1] += ` ${line.trim()}`;
      else break;
    }
  }
  return options.length < 2 || current < 0 || options.length > 12 ? null : { options, current };
}

export function parseMenu(screen) {
  const agy = parseAntigravityMenu(linesOf(screen));
  if (agy) return agy;
  const lines = String(screen || '').replace(/\r/g, '').split('\n').map(line => line.replace(/\s+$/, '')).slice(-70);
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
  const column = lines[at].length - first.length; // where the option text starts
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
      options.push(label(line));
    } else if (isContinuation(line) && options.length) options[options.length - 1] += ` ${line.trim()}`;
    else if (!line.trim() || RULE.test(line)) continue; // a gap or a divider between options (for example "Chat about this")
    else break;
  }
  if (options.length < 2 || current < 0 || options.length > 12) return null;
  return { options, current };
}

// The keys that move the pointer from the highlighted option to `index`; the Return that follows makes the choice.
export function keysToChoose(menu, index) {
  const steps = index - menu.current;
  return (steps > 0 ? '\u001b[B' : '\u001b[A').repeat(Math.abs(steps));
}
