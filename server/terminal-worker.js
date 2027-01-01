import { spawn } from 'node:child_process';

// One long-lived JavaScript-for-Automation process talks to Terminal for the whole server. Starting osascript for every
// read or keystroke costs ~150 ms; here a read is a single Apple event (a tab's properties: tty, processes and history
// together), about 20 ms, because each Apple event to Terminal waits for its next screen refresh (~16.6 ms).
// Requests are JSON lines on stdin and answers JSON lines on stdout, matched by id.
const SOURCE = String.raw`
ObjC.import('Foundation');
const T = Application('Terminal');
const input = $.NSFileHandle.fileHandleWithStandardInput, output = $.NSFileHandle.fileHandleWithStandardOutput;
const where = new Map();
function reply(value) { output.writeData($(JSON.stringify(value) + '\n').dataUsingEncoding($.NSUTF8StringEncoding)); }
// Finished tabs keep their old tty name, which macOS reuses for new windows, so a tab only counts while it has processes.
function locate(tty) {
  // Non-terminal windows can have a missing id and no tabs. Read each real window by id so a close/reorder
  // between Apple events cannot misalign a bulk list of window ids with a separate bulk list of tab ttys.
  for (const id of T.windows.id()) {
    if (id == null) continue;
    try {
      const win = T.windows.byId(id), ttys = win.tabs.tty();
      for (let t = 0; t < ttys.length; t++) {
        if (ttys[t] !== tty) continue;
        try {
          const tab = win.tabs[t], props = tab.properties();
          if (props.tty === tty && props.processes.length > 0) { where.set(tty, { id, index:t }); return { tab, props }; }
        } catch (e) { if (e.errorNumber !== -1728) throw e; }
      }
    } catch (e) { if (e.errorNumber !== -1728) throw e; }
  }
  where.delete(tty);
  return null;
}
function findTab(tty) {
  const known = where.get(tty);
  if (known) {
    try {
      const tab = T.windows.byId(known.id).tabs[known.index], props = tab.properties();
      if (props.tty === tty && props.processes.length > 0) return { tab, props };
    } catch (e) { if (e.errorNumber !== -1728) throw e; /* The window closed; look again. */ }
  }
  return locate(tty);
}
function handle(req) {
  if (req.op === 'read') { const found = findTab(req.tty); return found ? found.props.history : null; }
  if (req.op === 'type') { const found = findTab(req.tty); if (!found) return 'missing'; T.doScript(req.text, { in:found.tab }); return 'ok'; }
  if (req.op === 'open') { const tab = T.doScript(req.command); return tab.tty(); }
  throw new Error('Unknown request.');
}
// dataWithBytesLength crashes osascript when given a JavaScript string, and NSRange fields arrive as strings.
const nlData = $('\n').dataUsingEncoding($.NSUTF8StringEncoding);
const pending = $.NSMutableData.data;
while (true) {
  const data = input.availableData;
  if (Number(data.length) === 0) break;
  pending.appendData(data);
  for (;;) {
    const range = pending.rangeOfDataOptionsRange(nlData, 0, $.NSMakeRange(0, pending.length));
    if (Number(range.length) === 0) break;
    const lineData = pending.subdataWithRange($.NSMakeRange(0, range.location));
    pending.replaceBytesInRangeWithBytesLength($.NSMakeRange(0, Number(range.location) + 1), null, 0);
    const decoded = $.NSString.alloc.initWithDataEncoding(lineData, $.NSUTF8StringEncoding);
    if (!decoded || decoded.isNil()) continue;
    let req;
    try { req = JSON.parse(ObjC.unwrap(decoded)); } catch (e) { continue; }
    try { reply({ id:req.id, ok:true, value:handle(req) }); }
    catch (e) { reply({ id:req.id, ok:false, error:String(e && e.message || e) }); }
  }
}
`;

let worker = null, nextId = 0;
const waiting = new Map();
// A helper that keeps dying before it answers anything is not restarted for every read: each osascript launch costs
// macOS's WindowServer a connection, and a storm of them can end the whole login session.
let failures = 0, retryAt = 0;
function failedToAnswer(child) {
  if (child.answered) return;
  failures++;
  if (failures >= 3) retryAt = Date.now() + Math.min(600000, 30000 * 2 ** (failures - 3));
  if (failures === 3) console.error('The Terminal helper keeps stopping before it answers; retrying it less often.');
}
function start() {
  const child = spawn(process.env.SHED_OSASCRIPT || '/usr/bin/osascript', ['-l', 'JavaScript', '-e', SOURCE], { stdio:['pipe', 'pipe', 'pipe'] });
  let buffer = '', errors = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      child.answered = true; failures = 0; retryAt = 0;
      const entry = waiting.get(msg.id);
      if (!entry) continue;
      waiting.delete(msg.id); clearTimeout(entry.timer);
      msg.ok ? entry.resolve(msg.value) : entry.reject(new Error(msg.error));
    }
  });
  child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-2000); });
  const fail = reason => {
    if (worker === child) { worker = null; failedToAnswer(child); }
    for (const [id, entry] of waiting) if (entry.child === child) { waiting.delete(id); clearTimeout(entry.timer); entry.reject(new Error(reason)); }
  };
  child.on('exit', () => fail(errors.trim() || 'The Terminal helper stopped.'));
  child.on('error', error => fail(error.message));
  child.stdin.on('error', () => {});
  child.unref(); child.stdout.unref?.(); child.stderr.unref?.();
  return child;
}

// Sends one request. A request that takes too long kills the helper (the next call starts a fresh one), so a hung
// Apple event can never block Terminal access for good.
export function terminalCall(op, args = {}, { timeoutMs = 10000 } = {}) {
  if (!worker || worker.exitCode !== null) {
    if (Date.now() < retryAt) return Promise.reject(new Error('The Terminal helper is paused after repeated failures.'));
    worker = start();
  }
  const child = worker, id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id); child.kill();
      if (worker === child) { worker = null; failedToAnswer(child); }
      reject(new Error('Terminal took too long to answer.'));
    }, timeoutMs);
    waiting.set(id, { resolve, reject, timer, child });
    child.stdin.write(JSON.stringify({ id, op, ...args }) + '\n');
  });
}

export function stopTerminalWorker() { worker?.kill(); worker = null; }
