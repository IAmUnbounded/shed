// The Devices page: Shed on every device of your tailnet. Start or continue sessions on any of them, move a session from
// one device to another, send files and folders between them, and keep folder links that send files on their own.
// Everything goes through this device's Shed (/api/mesh), which relays to the others over Tailscale.
let h = null; // helpers from app.js
const ui = { on:false, mesh:null, device:'', sessions:[], session:null, messages:[], browse:{ device:'', path:'' }, timers:[], pending:new Map() };
const $ = s => document.querySelector(s);
const enc = encodeURIComponent;

export function initDevices(helpers) {
  h = helpers;
  $('#mesh-new')?.addEventListener('submit', startSession);
  $('#mesh-transfer-form')?.addEventListener('submit', sendFiles);
  $('#mesh-pipe-form')?.addEventListener('submit', addPipe);
  $('#mesh-browse')?.addEventListener('click', () => { ui.browse = { device:$('#mesh-from-device').value, path:$('#mesh-from-path').value.trim() || '~' }; browse(); });
  $('#view-devices')?.addEventListener('click', onClick);
  $('#view-devices')?.addEventListener('change', onChange);
  $('#view-devices')?.addEventListener('submit', onSubmit);
}

// Polls only while the page is on screen: devices every 10s, the open device's sessions every 5s, an open conversation every 3s.
export function showDevices(on) {
  if (!h) return;
  ui.on = on;
  ui.timers.forEach(clearInterval); ui.timers = [];
  if (!on) return;
  loadMesh(true);
  ui.timers.push(setInterval(() => !document.hidden && loadMesh(), 10000));
  ui.timers.push(setInterval(() => !document.hidden && ui.device && loadSessions(), 5000));
  ui.timers.push(setInterval(() => !document.hidden && ui.session && loadConversation(), 3000));
}

const esc = v => h.escapeHtml(v);
const osLabel = os => ({ macOS:'Mac', darwin:'Mac', windows:'Windows', win32:'Windows', linux:'Linux', iOS:'iPhone/iPad', android:'Android' })[os] || os || 'device';
const shedDevices = () => ui.mesh ? [ui.mesh.self && { ...ui.mesh.self, isSelf:true }, ...ui.mesh.peers.filter(p => p.shed)].filter(Boolean) : [];
const reachable = () => ui.mesh ? [ui.mesh.self && { ...ui.mesh.self, isSelf:true }, ...ui.mesh.peers.filter(p => p.online && (p.shed || p.sameOwner || p.trusted))].filter(Boolean) : [];
const deviceOptions = (list, current) => list.map(d => `<option value="${esc(d.name)}" ${d.name === current ? 'selected' : ''}>${esc(d.name)}${d.isSelf ? ' (this device)' : d.shed ? '' : ' · Taildrop'}</option>`).join('');
function setOptions(select, html) { if (select && select.dataset.html !== html) { const keep = select.value; select.innerHTML = html; select.dataset.html = html; if ([...select.options].some(o => o.value === keep)) select.value = keep; } }
function note(el, text, bad = false) { if (!el) return; el.textContent = text; el.classList.toggle('mesh-bad', bad); }

async function loadMesh(fresh = false) {
  try { ui.mesh = await h.api(`/api/mesh${fresh ? '?fresh=1' : ''}`, { timeout:30000 }); }
  catch (error) { $('#mesh-status').innerHTML = `<p class="mesh-bad">${esc(error.message)}</p>`; return; }
  renderStatus(); renderDevices(); renderForms(); renderPipes();
  if (!ui.device && ui.mesh.self) selectDevice(ui.mesh.peers.find(p => p.shed)?.name || ui.mesh.self.name);
  const count = ui.mesh.peers.filter(p => p.shed).length;
  $('#nav-device-count').textContent = count; $('#nav-device-count').classList.toggle('hidden', !count);
}

function renderStatus() {
  const { self, tailscale } = ui.mesh;
  if (!self) { $('#mesh-status').innerHTML = `<h3>Tailscale is not running</h3><p>${esc(tailscale?.detail || '')} Shed finds your other devices through Tailscale.</p>`; return; }
  const state = !self.enabled ? 'OFF' : self.listening ? 'ON' : 'WAITING';
  $('#mesh-status').innerHTML = `<div class="mesh-panel-head"><h3>This device: ${esc(self.name)}</h3><span class="badge">${state}</span></div>
    <p>${self.enabled ? self.listening ? `Other devices reach Shed here at <code>${esc(self.listening)}</code>, over Tailscale only. Devices signed in to your own Tailscale account get in; anyone else's needs <b>Trust</b> below.` : `Not reachable yet: ${esc(self.listenError || 'waiting for Tailscale')}.` : 'Other devices cannot reach Shed on this device. Turn it on to start sessions here from them, or send files here.'}</p>
    <div class="notify-prefs"><label><input type="checkbox" data-act="mesh-enabled" ${self.enabled ? 'checked' : ''}> Let my other devices use Shed on this device</label></div>`;
}

function renderDevices() {
  const { self, peers } = ui.mesh;
  if (!self) { $('#mesh-devices').innerHTML = ''; return; }
  const card = (d, isSelf) => {
    const status = isSelf ? `Shed · ${d.harnesses.length ? d.harnesses.map(x => h.harnessNames[x] || x).join(', ') : 'no agents ready'}`
      : !d.online ? 'Offline' : d.shed ? `Shed${d.kind === 'agent' ? ' agent (headless)' : ''} · ${d.live ?? 0} open session${d.live === 1 ? '' : 's'}` : d.refused ? 'Shed is there but refuses this device' : 'No Shed · files by Taildrop';
    const trust = !isSelf && (!d.sameOwner || d.tagged) ? `<button class="pill" type="button" data-act="trust" data-name="${esc(d.name)}" data-on="${d.trusted ? '0' : '1'}">${d.trusted ? 'Untrust' : 'Trust'}</button>` : '';
    const open = (isSelf || d.shed) ? `<button class="pill" type="button" data-act="device" data-name="${esc(d.name)}">${ui.device === d.name ? 'Open' : 'Sessions'}</button>` : '';
    // A Windows PC without Shed: the command that installs the Shed agent on it, served by this device over the tailnet.
    const install = !isSelf && !d.shed && d.os === 'windows' && ui.mesh.self?.installCommand && ui.mesh.self.listening ? `<details class="mesh-install"><summary>Install Shed there</summary><p>On ${esc(d.name)}, open PowerShell as Administrator and run:</p><code>${esc(ui.mesh.self.installCommand)}</code><button class="pill" type="button" data-act="copy" data-text="${esc(ui.mesh.self.installCommand)}">Copy</button></details>` : '';
    return `<div class="mesh-device ${ui.device === d.name ? 'active' : ''} ${d.online === false ? 'offline' : ''}"><div class="mesh-device-top"><i class="mesh-dot ${isSelf || d.shed ? 'on' : d.online ? 'idle' : ''}"></i><b>${esc(d.name)}</b><small>${esc(osLabel(d.os))}${isSelf ? ' · this device' : ''}</small></div><p>${esc(status)}</p>${d.refused ? `<p class="mesh-bad">${esc(d.refused)}</p>` : ''}<div class="mesh-device-actions">${open}${trust}</div>${install}</div>`;
  };
  const html = [card(self, true), ...peers.map(p => card(p, false))].join('');
  if ($('#mesh-devices').dataset.html !== html) { $('#mesh-devices').innerHTML = html; $('#mesh-devices').dataset.html = html; }
}

function renderForms() {
  const all = reachable(), self = ui.mesh.self?.name || '';
  setOptions($('#mesh-from-device'), deviceOptions(shedDevices(), self));
  setOptions($('#mesh-to-device'), deviceOptions(all, all.find(d => !d.isSelf)?.name || self));
  setOptions($('#mesh-pipe-device'), deviceOptions(all, all.find(d => !d.isSelf && d.shed)?.name || self));
}

function renderPipes() {
  const pipes = ui.mesh.pipes || [];
  const html = pipes.length ? pipes.map(p => `<div class="device-row mesh-pipe"><div><b>${esc(p.source)}</b> → <b>${esc(p.target.device)}:${esc(p.target.path)}</b><small>${p.mode === 'move' ? 'Moves' : 'Copies'} every ${p.every}s · ${p.enabled ? 'on' : 'paused'}${p.sent ? ` · ${p.sent} sent` : ''}${p.lastSentAt ? `, last ${h.relative(p.lastSentAt)}` : ''}${p.createdBy && p.createdBy !== 'you' ? ` · set up by ${esc(p.createdBy)}` : ''}</small>${p.lastError ? `<small class="mesh-bad">${esc(p.lastError)}</small>` : ''}</div><div class="mesh-device-actions"><button class="pill" type="button" data-act="pipe-run" data-id="${esc(p.id)}">Run now</button><button class="pill" type="button" data-act="pipe-toggle" data-id="${esc(p.id)}">${p.enabled ? 'Pause' : 'Resume'}</button><button class="pill danger" type="button" data-act="pipe-remove" data-id="${esc(p.id)}">Remove</button></div></div>`).join('') : '<p class="settings-note">No folder links yet.</p>';
  if ($('#mesh-pipe-list').dataset.html !== html) { $('#mesh-pipe-list').innerHTML = html; $('#mesh-pipe-list').dataset.html = html; }
}

// --- One device: its sessions, and a new session there ---------------------------------------------------------------
function selectDevice(name) {
  if (ui.device !== name) { ui.device = name; ui.sessions = []; ui.session = null; $('#mesh-conversation').classList.add('hidden'); $('#mesh-conversation').dataset.html = ''; $('#mesh-sessions').dataset.html = ''; $('#mesh-sessions').innerHTML = '<p class="settings-note">Loading…</p>'; }
  const d = [ui.mesh.self && { ...ui.mesh.self, isSelf:true }, ...ui.mesh.peers].find(x => x?.name === name);
  $('#mesh-device').classList.remove('hidden');
  $('#mesh-device-title').textContent = d?.isSelf ? `${name} (this device)` : name;
  $('#mesh-device-badge').textContent = osLabel(d?.os).toUpperCase();
  $('#mesh-new-where').textContent = name.toUpperCase();
  const list = d?.harnesses || [];
  setOptions($('#mesh-new-harness'), list.length ? list.map(x => `<option value="${esc(x)}">${esc(h.harnessNames[x] || x)}</option>`).join('') : '<option value="" disabled>No ready agents</option>');
  renderDevices();
  loadSessions();
}
async function loadSessions() {
  const name = ui.device;
  try { const { sessions } = await h.api(`/api/mesh/d/${enc(name)}/sessions`, { timeout:20000 }); if (name === ui.device) { ui.sessions = sessions; renderSessions(); } }
  catch (error) { if (name === ui.device) { $('#mesh-sessions').dataset.html = ''; $('#mesh-sessions').innerHTML = `<p class="mesh-bad">${esc(error.message)}</p>`; } }
}
const stateLabel = s => ({ working:'working', asking:'needs an answer', open:'open', idle:'open' })[s.liveState] || (s.liveState === 'history' ? '' : s.liveState);
function renderSessions() {
  const isSelf = ui.device === ui.mesh.self?.name;
  const others = shedDevices().filter(d => d.name !== ui.device);
  const live = ui.sessions.filter(s => s.liveState !== 'history').length;
  $('#mesh-session-count').textContent = `${live} open · ${ui.sessions.length - live} recent`;
  const row = s => {
    const move = others.length ? `<span class="mesh-move"><select data-move-target="${esc(s.id)}" aria-label="Continue on">${others.map(d => `<option value="${esc(d.name)}" ${!isSelf && d.isSelf ? 'selected' : ''}>${d.isSelf ? `${esc(d.name)} (here)` : esc(d.name)}</option>`).join('')}</select><button class="pill" type="button" data-act="move-open" data-id="${esc(s.id)}" title="Move this session to another device and continue it there">Continue on ↗</button></span>` : '';
    return `<div class="mesh-session ${ui.session?.id === s.id ? 'active' : ''}"><button type="button" class="mesh-session-main" data-act="session" data-id="${esc(s.id)}">${h.symbol(s.harness)}<span><b>${esc(s.title)}</b><small>on ${esc(ui.device)} · ${esc(h.projectName(s.cwd))}${stateLabel(s) ? ` · <em>${esc(stateLabel(s))}</em>` : ''} · ${esc(h.relative(s.updatedAt))}</small></span></button>${move}</div>`;
  };
  const html = ui.sessions.length ? ui.sessions.slice(0, 50).map(row).join('') : '<p class="settings-note">No sessions on this device yet.</p>';
  if ($('#mesh-sessions').dataset.html !== html) {
    const keep = Object.fromEntries([...document.querySelectorAll('[data-move-target]')].map(el => [el.dataset.moveTarget, el.value]));
    $('#mesh-sessions').innerHTML = html; $('#mesh-sessions').dataset.html = html;
    for (const [id, value] of Object.entries(keep)) { const el = document.querySelector(`[data-move-target="${CSS.escape(id)}"]`); if (el) el.value = value; }
  }
}

async function startSession(e) {
  e.preventDefault();
  const prompt = $('#mesh-new-prompt').value.trim();
  if (!prompt) return $('#mesh-new-prompt').focus();
  const button = e.submitter || $('#mesh-new button[type=submit]');
  button.disabled = true;
  try {
    const res = await h.api(`/api/mesh/d/${enc(ui.device)}/tasks`, { method:'POST', body:JSON.stringify({ prompt, harness:$('#mesh-new-harness').value, ...($('#mesh-new-skip').checked ? { skipPermissions:true } : {}), cwd:$('#mesh-new-cwd').value.trim() || undefined }), timeout:70000 });
    $('#mesh-new-prompt').value = '';
    h.showFeedback(res.queued ? `Queued on ${ui.device}.` : `Started on ${ui.device}. It opens in a Terminal window there.`);
    if (res.task) watchTask(ui.device, res.task.id);
    setTimeout(loadSessions, 2500);
  } catch (error) { h.showFeedback(error.message); }
  finally { button.disabled = false; }
}
// Once a new session's task knows its session id, it opens in the panel.
function watchTask(device, id) {
  let tries = 0;
  const timer = setInterval(async () => {
    if (++tries > 40) return clearInterval(timer);
    try {
      const { task } = await h.api(`/api/mesh/d/${enc(device)}/tasks/${enc(id)}`);
      if (task.sessionId || ['failed', 'cancelled'].includes(task.status)) {
        clearInterval(timer);
        if (task.error && task.status === 'failed') h.showFeedback(task.error);
        if (task.sessionId && device === ui.device) { await loadSessions(); openSession(task.sessionId); }
      }
    } catch { clearInterval(timer); }
  }, 3000);
}

// --- One session's conversation, with a reply box ---------------------------------------------------------------------
async function openSession(id) { ui.session = { id }; ui.messages = []; renderSessions(); await loadConversation(); $('#mesh-conversation').scrollIntoView({ block:'nearest', behavior:'smooth' }); }
async function loadConversation() {
  const { id } = ui.session || {}; const device = ui.device;
  if (!id) return;
  try {
    const { session, messages } = await h.api(`/api/mesh/d/${enc(device)}/sessions/${enc(id)}`);
    if (ui.session?.id !== id || device !== ui.device) return;
    ui.session = session; ui.messages = messages; renderConversation();
  } catch (error) { $('#mesh-conversation').classList.remove('hidden'); $('#mesh-conversation').dataset.html = ''; $('#mesh-conversation').innerHTML = `<p class="mesh-bad">${esc(error.message)}</p>`; }
}
function renderConversation() {
  const s = ui.session, box = $('#mesh-conversation');
  box.classList.remove('hidden');
  const body = ui.messages.slice(-30).map(m => `<div class="message ${esc(m.role)}"><div class="message-label">${m.role === 'user' ? 'YOU' : esc(String(s.harness).toUpperCase())}${m.at ? ` · ${esc(h.relative(m.at))}` : ''}</div>${m.role === 'user' ? `<div class="message-body">${esc(m.text)}</div>` : `<div class="message-body md">${h.renderMarkdown(m.text)}</div>`}</div>`).join('') || '<p class="settings-note">No messages yet.</p>';
  const html = `<div class="mesh-panel-head"><h4>${h.symbol(s.harness)} ${esc(s.title)}</h4><button class="pill" type="button" data-act="close-session">Close</button></div><div class="drawer-path">${esc(ui.device)} · ${esc(s.cwd || '')}${stateLabel(s) ? ` · ${esc(stateLabel(s))}` : ''}</div><div class="mesh-messages">${body}</div>
    <form class="mesh-reply" data-form="reply"><textarea rows="2" placeholder="Message this session on ${esc(ui.device)}…"></textarea><label class="skip-permissions" title="Used when Shed has to start or resume the agent. One already open in a terminal keeps its own permissions."><input type="checkbox" name="skip"> Skip permissions</label><button class="send-button" type="submit">Send ↗</button></form>`;
  if (box.dataset.html !== html) {
    const draft = box.querySelector('textarea')?.value || '', skip = Boolean(box.querySelector('[name=skip]')?.checked);
    const list = box.querySelector('.mesh-messages'), atBottom = !list || list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    box.innerHTML = html; box.dataset.html = html;
    box.querySelector('textarea').value = draft; box.querySelector('[name=skip]').checked = skip;
    const fresh = box.querySelector('.mesh-messages'); if (atBottom) fresh.scrollTop = fresh.scrollHeight;
  }
}
async function reply(form) {
  const text = form.querySelector('textarea').value.trim();
  if (!text || !ui.session) return;
  const button = form.querySelector('button'); button.disabled = true;
  try {
    const res = await h.api(`/api/mesh/d/${enc(ui.device)}/tasks`, { method:'POST', body:JSON.stringify({ prompt:text, sessionId:ui.session.id, ...(form.querySelector('[name=skip]').checked ? { skipPermissions:true } : {}) }), timeout:70000 });
    form.querySelector('textarea').value = '';
    h.showFeedback(res.queued ? 'Queued: it is still working on the last message.' : `Sent to ${ui.device}.`);
    setTimeout(loadConversation, 1500);
  } catch (error) { h.showFeedback(error.message); }
  finally { button.disabled = false; }
}

// --- Moving a session to another device ---------------------------------------------------------------------------------
function moveDialog(id) {
  const s = ui.sessions.find(x => x.id === id); if (!s) return;
  const to = document.querySelector(`[data-move-target="${CSS.escape(id)}"]`)?.value;
  const box = $('#mesh-conversation');
  ui.session = null;
  box.classList.remove('hidden'); box.dataset.html = '';
  box.innerHTML = `<div class="mesh-panel-head"><h4>Continue on ${esc(to)}</h4><button class="pill" type="button" data-act="close-session">Cancel</button></div>
    <p>${h.symbol(s.harness)} <b>${esc(s.title)}</b> moves from ${esc(ui.device)} to ${esc(to)}. ${s.harness === 'claude' ? 'Its transcript is copied there and the session resumes in a Terminal window on that device, with its full history.' : `${esc(h.harnessNames[s.harness] || s.harness)} keeps sessions in its own database, so ${esc(to)} starts a new session that reads this one's transcript first.`} The session on ${esc(ui.device)} is left as it is.</p>
    <form data-form="move" data-id="${esc(id)}" data-to="${esc(to)}"><label class="remote-field"><span>FIRST MESSAGE THERE (OPTIONAL)</span><textarea rows="2" placeholder="Continue where you left off."></textarea></label>
    <div class="notify-prefs"><label><input type="checkbox" name="folder"> Bring the project folder too (${esc(h.projectName(s.cwd))}, without node_modules and similar)</label><label title="It edits files, runs commands and uses the web there without asking"><input type="checkbox" name="skip"> Skip permissions there</label></div>
    <button class="send-button" type="submit">Move and continue on ${esc(to)} ↗</button></form><p class="settings-note" data-move-result></p>`;
  box.scrollIntoView({ block:'nearest', behavior:'smooth' });
}
async function move(form) {
  const button = form.querySelector('button[type=submit]'), result = form.parentElement.querySelector('[data-move-result]');
  button.disabled = true; note(result, form.querySelector('[name=folder]').checked ? 'Sending the folder and the session… large folders take a while.' : 'Moving the session…');
  try {
    const res = await h.api('/api/mesh/handoff', { method:'POST', body:JSON.stringify({ sessionId:form.dataset.id, from:ui.device, to:form.dataset.to, prompt:form.querySelector('textarea').value.trim(), bringFolder:form.querySelector('[name=folder]').checked, ...(form.querySelector('[name=skip]').checked ? { skipPermissions:true } : {}) }), timeout:30 * 60 * 1000 });
    note(result, `${res.resumed ? 'Resumed' : 'Continued'} on ${res.device}${res.cwd ? ` in ${res.cwd}` : ''}.${res.folder ? ' The project folder went with it.' : ''}`);
    const target = form.dataset.to;
    setTimeout(() => { selectDevice(target); if (res.sessionId) setTimeout(() => openSession(res.sessionId), 1500); else if (res.task) watchTask(target, res.task.id); }, 1200);
  } catch (error) { note(result, error.message, true); button.disabled = false; }
}

// --- Files ----------------------------------------------------------------------------------------------------------
async function browse() {
  const box = $('#mesh-browser');
  box.classList.remove('hidden'); box.innerHTML = '<p class="settings-note">Loading…</p>';
  try {
    const listing = await h.api(`/api/mesh/d/${enc(ui.browse.device)}/files?path=${enc(ui.browse.path)}`);
    ui.browse.path = listing.path;
    if (listing.file) { $('#mesh-from-path').value = listing.path; box.classList.add('hidden'); return; }
    const isWin = /^[A-Za-z]:[\\/]/.test(listing.path);
    const trimmed = isWin ? listing.path.replace(/[\\/]+$/, '') : listing.path.replace(/\/+$/, '');
    const up = isWin
      ? (/^[A-Za-z]:$/.test(trimmed) ? `${trimmed}\\` : `${trimmed.split(/[\\/]/).slice(0, -1).join('\\').replace(/^([A-Za-z]:)$/, '$1\\')}`)
      : (trimmed.split('/').slice(0, -1).join('/') || '/');
    const joinEntry = name => isWin ? `${trimmed}\\${name}` : `${trimmed}/${name}`;
    box.innerHTML = `<div class="mesh-browser-head"><button class="pill" type="button" data-act="browse-to" data-path="${esc(up)}">↑ Up</button><code>${esc(listing.path)}</code><button class="pill" type="button" data-act="browse-pick" data-path="${esc(listing.path)}">Use this folder</button></div>${listing.entries.map(e => `<button type="button" class="mesh-entry" data-act="${e.dir ? 'browse-to' : 'browse-pick'}" data-path="${esc(joinEntry(e.name))}">${e.dir ? '📁' : '📄'} ${esc(e.name)}${e.dir ? '/' : `<small>${size(e.size)}</small>`}</button>`).join('') || '<p class="settings-note">Empty folder.</p>'}`;
  } catch (error) { box.innerHTML = `<p class="mesh-bad">${esc(error.message)}</p>`; }
}
const size = n => n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1e3 ? `${Math.round(n / 1e3)} KB` : `${n || 0} B`;
async function sendFiles(e) {
  e.preventDefault();
  const from = { device:$('#mesh-from-device').value, path:$('#mesh-from-path').value.trim() }, to = { device:$('#mesh-to-device').value, path:$('#mesh-to-path').value.trim() || '~/Shed Inbox' };
  if (!from.path) return $('#mesh-from-path').focus();
  const moving = $('#mesh-move').checked;
  if (moving && !confirm(`Move ${from.path} from ${from.device} to ${to.device}? It is deleted from ${from.device} once it has arrived.`)) return;
  $('#mesh-send').disabled = true; note($('#mesh-transfer-result'), 'Sending…');
  try {
    const res = await h.api('/api/mesh/transfer', { method:'POST', body:JSON.stringify({ from, to, move:moving }), timeout:6 * 3600 * 1000 });
    note($('#mesh-transfer-result'), `${res.moved ? 'Moved' : 'Copied'} to ${res.device}: ${res.path}${res.bytes ? ` (${size(res.bytes)})` : ''}${res.via === 'taildrop' ? ', by Taildrop: accept it on that device' : ''}.`);
  } catch (error) { note($('#mesh-transfer-result'), error.message, true); }
  finally { $('#mesh-send').disabled = false; }
}
async function addPipe(e) {
  e.preventDefault();
  const source = $('#mesh-pipe-source').value.trim();
  if (!source) return $('#mesh-pipe-source').focus();
  if ($('#mesh-pipe-mode').value === 'move' && !confirm(`Everything that lands in ${source} will be moved off this device. Continue?`)) return;
  try {
    await h.api('/api/mesh/pipes', { method:'POST', body:JSON.stringify({ source, device:$('#mesh-pipe-device').value, dest:$('#mesh-pipe-dest').value.trim() || '~/Shed Inbox', mode:$('#mesh-pipe-mode').value, every:Number($('#mesh-pipe-every').value) }) });
    $('#mesh-pipe-source').value = ''; h.showFeedback('Folder link added.');
    loadMesh();
  } catch (error) { h.showFeedback(error.message); }
}

// --- Clicks -----------------------------------------------------------------------------------------------------------
async function onClick(e) {
  const el = e.target.closest('[data-act]'); if (!el || el.tagName === 'INPUT') return;
  const act = el.dataset.act;
  try {
    if (act === 'copy') { await navigator.clipboard.writeText(el.dataset.text); h.showFeedback('Copied.'); }
    else if (act === 'device') selectDevice(el.dataset.name);
    else if (act === 'trust') { if (el.dataset.on === '1' && !confirm(`Let ${el.dataset.name} start sessions and read and write files on this device? It is not signed in to your Tailscale account.`)) return; await h.api('/api/mesh/trust', { method:'POST', body:JSON.stringify({ name:el.dataset.name, trusted:el.dataset.on === '1' }) }); loadMesh(true); }
    else if (act === 'session') h.openSession(ui.device, el.dataset.id, ui.device === ui.mesh?.self?.name);
    else if (act === 'close-session') { ui.session = null; $('#mesh-conversation').classList.add('hidden'); renderSessions(); }
    else if (act === 'move-open') moveDialog(el.dataset.id);
    else if (act === 'browse-to') { ui.browse.path = el.dataset.path; browse(); }
    else if (act === 'browse-pick') { $('#mesh-from-path').value = el.dataset.path; $('#mesh-browser').classList.add('hidden'); }
    else if (act === 'pipe-remove') { if (confirm('Remove this folder link? Files already sent stay where they are.')) { await h.api(`/api/mesh/pipes/${enc(el.dataset.id)}/remove`, { method:'POST', body:'{}' }); loadMesh(); } }
    else if (act === 'pipe-toggle') { await h.api(`/api/mesh/pipes/${enc(el.dataset.id)}/toggle`, { method:'POST', body:'{}' }); loadMesh(); }
    else if (act === 'pipe-run') { el.disabled = true; try { const r = await h.api(`/api/mesh/pipes/${enc(el.dataset.id)}/run`, { method:'POST', body:'{}', timeout:30 * 60 * 1000 }); h.showFeedback(r.error ? r.error : `Sent ${r.sent} item${r.sent === 1 ? '' : 's'}.`); loadMesh(); } finally { el.disabled = false; } }
  } catch (error) { h.showFeedback(error.message); }
}
async function onChange(e) {
  if (e.target.dataset.act === 'mesh-enabled') {
    const on = e.target.checked;
    if (!on || confirm('Let your other Tailscale devices start sessions here and read and write files in your home folder (hidden folders like ~/.ssh stay off limits)?')) {
      try { await h.api('/api/mesh/settings', { method:'POST', body:JSON.stringify({ enabled:on }) }); } catch (error) { h.showFeedback(error.message); }
    }
    loadMesh(true);
  }
}
function onSubmit(e) {
  const form = e.target.closest('[data-form]'); if (!form) return;
  e.preventDefault();
  if (form.dataset.form === 'reply') reply(form);
  if (form.dataset.form === 'move') move(form);
}
