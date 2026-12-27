import test from 'node:test';
import assert from 'node:assert/strict';
import { readQuestion } from '../server/menu.js';
import { answerQuestion, tickKeys, cleanAnswer } from '../server/answer.js';
import { parseTerminalScreen } from '../server/live.js';
import { askedQuestions } from '../server/sessions.js';

// Real screens of Claude Code 2.1, Codex 0.161 and Antigravity 1.5.
const form = `
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  Ask  Colour ✔   Extras ✔   Submit

  Which extras do you want?
  ❯ 1. [✔] Sound
           Play an audio cue when the button is pressed.
    2. [ ] Animation
           Add a motion effect to the button when it is hovered or clicked.
    3. [ ] Dark mode
           Adjust the button's styling so it also fits a dark colour scheme.
    4. [ ] Type something else
       Next

  ↑/↓ to navigate · ←/→ to switch · space to toggle · esc to cancel`;
const formNext = `
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  Ask  Colour ✔   Extras ✔   Submit

  Which extras do you want?
    1. [✔] Sound
           Play an audio cue when the button is pressed.
    2. [ ] Animation
           Add a motion effect to the button when it is hovered or clicked.
    3. [✔] Dark mode
           Adjust the button's styling so it also fits a dark colour scheme.
    4. [✔] confetti
  ❯    Next

  ↑/↓ to navigate · enter to confirm · esc to cancel`;
const formReview = `

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  Ask  Colour ✔   Extras ✔   Submit

  Colour:  purple please
  Extras:  Sound, Dark mode, confetti

  ❯ 1. Submit answers
    2. Cancel

  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel`;
const bash = `

  ✉ You've got mail · a letter from the Claude Code team · /letter to open

❯ Run this exact bash command with the Bash tool: curl -s https://example.com -o out/ex2.html . Then use the Edit tool
  to change the word in note.txt to something else. Then stop.

  Fetching example.com into out/ex2.html
  ⎿  $ curl -s https://example.com -o out/ex2.html

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 Bash command
 Fetch example.com into out/ex2.html

╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 curl -s https://example.com -o out/ex2.html
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don’t ask again for: curl *
   3. Yes, and switch to auto mode · auto mode handles these prompts for you
   4. No

 tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`;
const plan = `


  ⎿  /plan to preview
▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔
   Ready to code?
   Here is Claude's plan:

  ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
   Context: You asked to add the line hello (instead of hi) to note.txt in /Users/you/Shed
   Workspaces/shed-remote-check.
   Plan: Append hello as its own line to note.txt (create it if missing, keep existing content), then read it back to
   verify.
  ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌

  ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
   Would you like to proceed?

   ❯ 1. Yes, and use auto mode
     2. Yes, manually approve edits
     3. Tell Claude what to change
        shift+tab to approve with this feedback

   ctrl+g to edit in Vim · …-adding-a-line-async-hartmanis-of-cf104a41-4af5-4b61-b2bd-c55ec9816656.md · esc to cancel`;
const codexRun = `

• Running curl -s https://example.com -o ex.html


  Would you like to run the following command?

  Environment: local

  Reason: May I run the exact curl command you requested to download https://example.com into ex.html?

  $ curl -s https://example.com -o ex.html


› 1. Yes, proceed (y)
  2. Yes, and don't ask again for commands that start with \`curl -s https://example.com -o ex.html\` (p)
  3. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel`;
const codexForm = `
• Ran pwd; rg --files -g 'PROJECT.md' -g 'DECISIONS.md' -g 'AGENTS.md' -g '!node_modules'
  └ /Users/you/Shed Workspaces/shed-remote-check/out


  Question 1/2 (2 unanswered)
  Which colour do you want?

  › 1. Red                Choose red.
    2. Green              Choose green.
    3. Blue               Choose blue.
    4. None of the above  Optionally, add details in notes (tab)

  tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt`;
const codexNotes = `
  └ /Users/you/Shed Workspaces/shed-remote-check/out


  Question 2/2 (1 unanswered)
  Which size do you want?

    1. S                  Choose small.
    2. M                  Choose medium.
  › 3. None of the above  Optionally, add details in notes (tab)

  › Add notes

  tab or esc to clear notes | enter to submit all`;
const agyTicks = `
? Pick a colour
? Which extras?

Question
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

Question 2/2: Which extras?

> 1. [ ] Sound
  2. [ ] Animation
  3. Write-in...

  ↑/↓ Navigate · ← Back · space Toggle · enter Submit All · esc Skip
esc to cancel                                                                                  auto · Gemini Neon · high`;
const agyField = `
Question
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

Question 1/2: Pick a colour

  1. Red
  2. Blue
> 3. Write-in...

  Your answer:


  enter Submit · esc Back
esc to cancel                                                                                  auto · Gemini Neon · high`;
const typedLong = `
  ✉ You've got mail · a letter from the Claude Code team · /letter to open

❯ Use AskUserQuestion with one single-choice question: Which layout? Options: Stacked, Side by side. Give each option a
  short description and a multi-line ASCII mockup in its 'preview' field (5 lines).
  ⎿  Invalid tool parameters

────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  Ask · Layout

  Which layout?
    1. Stacked
       One section above the other, full width, single column:�+-----------+�|  Header   |�+-----------+�|  Content
       |�+-----------+
    2. Side by side
       Two sections next to each other, in two columns:�+-----+-----+�|     |     |�|  A  |  B  |�|     |
       |�+-----+-----+
  ❯ 3. x marks the spot, and this is a long typed answer to see how it lands; x marks the spot, and this is a long
       typed answer to see how it lands; x marks the spot, and this is a long typed answer to see how it lands; x
       marks the spot, and this is a long typed answer to see how it lands; x marks the spot, and this is a long
       typed answer to see how it lands; x marks the spot, and this is a long typed answer to see how it lands; x
       marks the spot, and this is a long typed answer to see how it lands; x marks the spot, and this is a long
       typed answer to see how it lands;

  ↑/↓ to navigate · enter to submit · ctrl+g to edit in Vim · esc to cancel`;

const labels = q => q.options.map(option => option.label);

test('a Claude form: ticks, descriptions, own words and progress', () => {
  const q = readQuestion(form);
  assert.equal(q.question, 'Which extras do you want?');
  assert.deepEqual(q.steps, [{ label:'Colour', done:true }, { label:'Extras', done:true }]);
  assert.deepEqual(labels(q), ['Sound', 'Animation', 'Dark mode', 'Type something else', 'Next']);
  assert.deepEqual(q.options.map(o => o.checked), [true, false, false, false, undefined]);
  assert.equal(q.options[1].description, 'Add a motion effect to the button when it is hovered or clicked.');
  assert.equal(q.options[3].text, 'inline');
  assert.equal(q.options[4].submit, true);
  // Still the same question with other ticks, typed words and the pointer on Next.
  const next = readQuestion(formNext);
  assert.equal(next.key, q.key);
  assert.equal(next.current, 4);
  assert.equal(next.options[3].label, 'confetti');
  assert.match(readQuestion(formReview).detail, /purple please/);
});

test('an approval shows what it is about', () => {
  const q = readQuestion(bash);
  assert.deepEqual([q.title, q.question, q.deny], ['Bash command', 'Do you want to proceed?', 3]);
  assert.match(q.detail, /curl -s https:\/\/example\.com -o out\/ex2\.html/);
  const p = readQuestion(plan);
  assert.deepEqual([p.title, p.question], ['Plan', 'Would you like to proceed?']);
  assert.match(p.detail, /^Context: You asked/);
  assert.equal(p.options[2].text, 'inline');
  const c = readQuestion(codexRun);
  assert.equal(c.question, 'Would you like to run the following command?');
  assert.match(c.detail, /Reason: May I[^]*\$ curl/);
});

test('Codex and Antigravity forms, and the text fields they open', () => {
  const c = readQuestion(codexForm);
  assert.deepEqual([c.progress, c.question, c.options[0].label, c.options[0].description, c.options[3].text], ['Question 1 of 2', 'Which colour do you want?', 'Red', 'Choose red.', 'opens']);
  assert.equal(readQuestion(codexNotes).typing, true);
  const a = readQuestion(agyTicks);
  assert.deepEqual([a.progress, a.question, a.multi, a.returnSubmits], ['Question 2 of 2', 'Which extras?', true, true]);
  assert.equal(readQuestion(agyField).typing, true);
  assert.equal(parseTerminalScreen(agyField, 'antigravity').asking, true);
});

test('ticking: Claude leaves the last tick to Return, Antigravity ticks with Space only', () => {
  assert.deepEqual(tickKeys(readQuestion(form), [1, 2]), { keys:' \u001b[B \u001b[B', changes:3 });
  assert.deepEqual(tickKeys(readQuestion(agyTicks), [0, 1]), { keys:' \u001b[B ', changes:2 });
  assert.equal(tickKeys(readQuestion(agyTicks), []).keys, '');
});

// A pretend Terminal: each step says which keys must arrive and what the screen shows after them.
function terminal(first, steps) {
  let screen = first; const typed = [];
  return { typed, read:async () => screen, wait:async () => {}, type:async (tty, keys) => { typed.push(keys); const step = steps.shift(); assert.ok(step, `unexpected keys ${JSON.stringify(keys)}`); assert.equal(keys, step[0]); screen = step[1]; } };
}

test('answers are typed only into the question that was seen', async () => {
  const t = terminal(bash, []);
  assert.equal((await answerQuestion('a', { key:'other', option:0 }, t)).status, 409);
  assert.deepEqual(t.typed, []);
  const ok = terminal(bash, [['\u001b[B\u001b[B\u001b[B', '⏺ Rejected\n']]);
  assert.deepEqual(await answerQuestion('a', { key:readQuestion(bash).key, option:3 }, ok), { status:200, question:null });
});

test('own words: a pasted answer gets a second Return; a separate field is opened first', async () => {
  const long = terminal(plan, [['\u001b[B\u001b[Bsay hello', plan.replace('❯ 1.', '  1.').replace('  3. Tell Claude what to change', '❯ 3. Tell Claude what to change')], ['', '⏺ Updating the plan\n']]);
  assert.equal((await answerQuestion('b', { key:readQuestion(plan).key, text:'say\nhello' }, long)).status, 200);
  const codex = terminal(codexForm, [['\u001b[B\u001b[B\u001b[B', codexNotes], ['teal', '• Teal it is\n']]);
  assert.equal((await answerQuestion('c', { key:readQuestion(codexForm).key, text:'teal' }, codex)).status, 200);
  assert.equal(cleanAnswer('a\u001b[201~b\u0003 c\n'), 'ab  c');
  assert.equal(readQuestion(typedLong).options[2].text, 'inline');
});

test('a multi-choice answer checks the ticks before moving on', async () => {
  const ticked = form.replace('2. [ ]', '2. [✔]').replace('❯ 1.', '  1.').replace('  2. [', '❯ 2. [');
  const t = terminal(form, [['\u001b[B', ticked], ['\u001b[B\u001b[B\u001b[B', formReview]]);
  const done = await answerQuestion('d', { key:readQuestion(form).key, picks:[0, 1] }, t);
  assert.deepEqual([done.status, done.question.question], [200, 'Send these answers?']);
  const lost = terminal(form, [['\u001b[B', form]]);
  assert.equal((await answerQuestion('d', { key:readQuestion(form).key, picks:[0, 1] }, lost)).status, 409);
});

test('questions Codex asks without stopping are read from its history', () => {
  assert.deepEqual(askedQuestions('{"questions":[{"title":"Which colour?","options":["Red",{"label":"Green","description":"Go"}]},{"options":["x"]}]}'), [{ title:'Which colour?', options:[{ label:'Red' }, { label:'Green', description:'Go' }] }]);
  assert.deepEqual(askedQuestions('not json'), []);
});
