import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Prompts can be any length, but the ways they reach an agent cannot carry any length: macOS caps a command's
// arguments (about 1 MB in all) and a huge paste into Terminal may still be arriving when Return is pressed.
// Past this size the whole message is saved to a file, and the agent gets its opening and is told to read the rest.
export const MAX_INLINE_PROMPT = 40000;
const OPENING = 1500;

export function inlinePrompt(text, cwd, dataDir) {
  if (text.length <= MAX_INLINE_PROMPT) return text;
  // Inside the project, so agents that ask before reading elsewhere can open it. The folder ignores itself in git,
  // which also works in a worktree.
  const inProject = cwd && cwd !== '/' && fs.existsSync(cwd);
  const dir = inProject ? path.join(cwd, '.shed', 'prompts') : path.join(dataDir, 'long-prompts');
  fs.mkdirSync(dir, { recursive:true, mode:0o700 });
  if (inProject) fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
  const file = path.join(dir, `message-${crypto.randomBytes(6).toString('hex')}.md`);
  fs.writeFileSync(file, text, { mode:0o600 });
  // public/app.js (LONG_PROMPT_MARK) recognises the start of this note.
  return `${text.slice(0, OPENING).toWellFormed().trimEnd()}…\n\n[Shed: this message is ${text.length.toLocaleString('en-US')} characters long, so only its opening is above. The complete message is saved at:\n${file}\nRead that whole file before you start, in parts if it does not fit in one read, and treat it as the message itself.]`;
}
