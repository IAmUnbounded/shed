// Answers the question an agent shows in its Terminal, from the card in the chat.
// AppleScript types some text and then always presses Return, so every step here is "keys, then Return".
import { readQuestion, moveKeys } from './menu.js';
import { readTerminalAsync, typeIntoTerminalAsync } from './terminal.js';

export const QUESTION_LINES = 120;
const CHANGED = 'The question has changed. Look at it again, then answer.';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Typed answers go in as one line: a line break or a control character would act as a key press.
export const cleanAnswer = text => String(text || '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();

// The keys that tick exactly the wanted rows, starting from the highlighted one. Return follows them: in Claude it ticks
// the row it lands on, so the last change is left to it; in Antigravity it sends the form, so Space makes every change.
export function tickKeys(question, wanted) {
  const change = question.options.map((option, i) => (option.checked !== undefined && !option.text && option.checked !== wanted.includes(i) ? i : -1)).filter(i => i >= 0);
  let at = question.current, keys = '';
  for (const [n, i] of change.entries()) {
    keys += moveKeys(i - at) + (question.returnSubmits || n < change.length - 1 ? ' ' : '');
    at = i;
  }
  // Return on Antigravity's write-in row would open its text field instead of sending.
  if (question.returnSubmits && question.options[at]?.text) keys += moveKeys(question.options.findIndex(option => !option.text) - at);
  return { keys, changes:change.length };
}

const busy = new Set(); // Terminal tabs with an answer on its way, so a double tap cannot answer the next question too
export async function answerQuestion(tty, input, { agent, read = readTerminalAsync, type = typeIntoTerminalAsync, wait = pause } = {}) {
  if (busy.has(tty)) return { status:409, error:'Your last answer is still being typed. Try again in a moment.' };
  busy.add(tty);
  try {
    const look = async () => readQuestion((await read(tty, QUESTION_LINES)) || '');
    const press = keys => type(tty, keys, { agent });
    // Waits until the screen says what `ready` wants; returns the last reading either way.
    const until = async (ready, tries = 12) => {
      let now = null;
      for (let i = 0; i < tries; i++) { await wait(200); now = await look(); if (ready(now)) return now; }
      return now;
    };
    let q = await look();
    if (!q || q.key !== input.key) return { status:409, error:CHANGED, question:q };
    const text = cleanAnswer(input.text), gone = now => now?.key !== input.key;
    if (text.length > 4000) return { status:400, error:'Keep the answer under 4,000 characters.' };
    const own = q.options.findIndex(option => option.text);

    // The words, then Return. A long answer lands as a paste and keeps that Return, so it gets a second one, but only
    // while the same field is still open.
    const typeWords = async (keys, key) => {
      await press(keys + text);
      const after = await until(now => now?.key !== key, 5);
      if (after?.key === key && !after.options[after.current]?.submit && (after.typing || after.options[after.current]?.text)) await press('');
    };
    if (q.typing) {
      if (!text) return { status:400, error:'Type an answer first.' };
      await typeWords('', q.key);
    } else if (q.multi && Array.isArray(input.picks)) {
      const wanted = input.picks.filter(i => Number.isInteger(i) && q.options[i]?.checked !== undefined && !q.options[i].text);
      if (text && q.returnSubmits) return { status:400, error:'Antigravity takes either ticked options or your own words here, not both.' };
      const { keys, changes } = tickKeys(q, wanted);
      if (q.returnSubmits) await press(keys);
      else {
        const right = now => now?.key === input.key && now.options.every((option, i) => option.checked === undefined || option.text || option.checked === wanted.includes(i));
        if (changes) { await press(keys); q = await until(right); if (!right(q)) return { status:409, error:'Not every tick arrived. Check the ticks, then send again.', question:q }; }
        if (text) {
          await press(moveKeys(own - q.current) + text);
          q = await until(now => now?.key === input.key && now.options[own]?.checked && now.options[now.current]?.submit, 5);
          if (q?.key === input.key && q.options[q.current]?.text) { await press(''); q = await until(now => now?.options[now.current]?.submit, 8); }
        }
        const submit = q?.key === input.key ? q.options.findIndex(option => option.submit) : -1;
        if (submit < 0) return { status:409, error:CHANGED, question:q };
        await press(moveKeys(submit - q.current));
      }
    } else if (text) {
      if (own < 0) return { status:409, error:'This question only takes one of its options.' };
      if (q.options[own].text === 'inline') await typeWords(moveKeys(own - q.current), input.key);
      else {
        await press(moveKeys(own - q.current));
        const field = await until(now => now?.typing);
        if (!field?.typing) return { status:409, error:'The text field did not open. Try again.', question:field };
        await typeWords('', field.key);
      }
    } else {
      const index = Number(input.option);
      if (!Number.isInteger(index) || !q.options[index]) return { status:400, error:'Choose one of the options.' };
      if (q.options[index].text === 'inline') return { status:400, error:'Type an answer first.' };
      await press(moveKeys(index - q.current));
    }
    // What the agent shows next: another question of the same form, or nothing.
    const next = await until(gone);
    if (next?.key === input.key) return { status:409, error:'The answer did not go through. Try again.', question:next };
    return { status:200, question:next };
  } finally { busy.delete(tty); }
}
