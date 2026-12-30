// Software Factories: visual drag-and-drop multi-agent studio, per-factory common storage,
// reusable factory library, live factory monitor, and Orchestrator-only chat mission control.

let h = null; // helpers injected from app.js
const $ = s => document.querySelector(s);
const enc = encodeURIComponent;

const fState = {
  on: false,
  mode: 'home', // 'home' | 'studio' | 'run'
  factories: [],
  presets: [],
  templates: [],
  runs: [],
  runsV: '',
  timers: [],

  // Studio draft state
  draft: null,
  selectedNodeId: null,
  selectedEdgeId: null,
  inspectorTab: 'team', // 'team' | 'agent' (the map) | 'factory' | 'storage'
  openAgentId: null, // agent whose name and instructions are open in the Team list
  mesh: null, // this device and the others on the tailnet
  devicesPrint: '',
  studioStorage: { dir: '', files: [] },
  studioOpenFile: null, // { path, content, editable, dirty, isNew }
  dragState: null, // { nodeId, offsetX, offsetY, moved }
  wireState: null, // { fromId, x, y }

  // Run Mission Control state
  activeRunId: null,
  runDetail: null,
  runDetailV: '',
  phoneChat: true, // phone only: the run shows the chat, or one of the side tabs
  runSideTab: 'squad', // 'squad' | 'files' | 'storage' | 'activity'
  runFiles: { runId: '', list: [], root: '', total: 0, loaded: false, all: false, query: '', at: 0 },
  runStorageScope: 'run', // 'run' | 'shared'
  runOpenFile: null, // { scope, path, content, editable, dirty, isNew }
  controlledAgentId: null, // subagent card expanded for direct instructions
  editingAgentId: null, // subagent card showing inline role/harness/instructions editor
  instrDrafts: {}, // nodeId -> edited role instructions not saved yet
  forceSide: false, // redraw the side panel even while something in it is open (after the user's own click)
  agentDrafts: {}, // nodeId -> draft text preserved across live polls
  pendingOrchMsgs: [], // optimistic user messages sent to orchestrator
  sendingOrch: false,

  // Run Launcher dialog
  launchFactoryId: null,
  launchNodes: [], // the agents as set up for this launch
  uploadTarget: null, // { factoryId, runId }
};

const NODE_W = 216;
const NODE_H = 104;
const CANVAS_W = 920;
const CANVAS_H = 560;
const GRID = 12;

const RUN_STATUS_META = {
  asking: { mood: 'asking', label: 'NEEDS YOUR OK', cls: 'asking' },
  running: { mood: 'working', label: 'WORKING', cls: 'working' },
  open: { mood: 'open', label: 'READY', cls: 'open' },
  completed: { mood: 'open', label: 'COMPLETED', cls: 'completed' },
  failed: { mood: 'asking', label: 'FAILED', cls: 'failed' },
  stopped: { mood: 'open', label: 'STOPPED', cls: 'stopped' },
};

const AGENT_STATUS_META = {
  asking: { mood: 'asking', label: 'Needs OK' },
  working: { mood: 'working', label: 'Working' },
  open: { mood: 'open', label: 'Ready' },
  standby: { mood: 'open', label: 'Standby' },
  history: { mood: 'open', label: 'Done' },
};

const esc = v => h.escapeHtml(v);
const fmtSize = n => n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1e3 ? `${Math.round(n / 1e3)} KB` : `${n || 0} B`;
const fileIcon = kind => ({ video:'▶', image:'▣', audio:'♪', application:'⇩', text:'≡' })[kind] || '⇩';
const facFileUrl = (runId, file, download) => `/api/factory-runs/${enc(runId)}/file?path=${enc(file)}${download ? '&download=1' : ''}`;
const facFileBase = p => String(p || 'download').split('/').pop() || 'download';
function facFileChips(text, runId) {
  const rf = fState.runFiles;
  if (!runId || rf.runId !== runId || !rf.list?.length || !text) return '';
  const mentioned = new Set((String(text).match(/[\w.~\-/]+\.(?:mp4|mov|webm|m4v|gif|png|jpe?g|webp|svg|mp3|wav|m4a|pdf|zip|csv|srt|pptx|docx|xlsx)\b/gi) || []).map(m => m.split('/').pop().toLowerCase()));
  const hits = rf.list.filter(f => mentioned.has(facFileBase(f.path).toLowerCase())).slice(0, 6);
  return hits.length ? `<div class="file-chips">${hits.map(f => { const name = facFileBase(f.path); return `<a class="file-chip" href="${facFileUrl(runId, f.path, true)}" download="${esc(name)}" data-download data-filename="${esc(name)}" data-size="${f.size}" title="Download ${esc(f.path)}"><span>${fileIcon(f.kind)}</span>${esc(name)}<small>${fmtSize(f.size)}</small></a>`; }).join('')}</div>` : '';
}
async function loadRunFiles(runId, force = false) {
  if (!runId) return;
  const rf = fState.runFiles;
  if (!force && rf.runId === runId && rf.loaded && Date.now() - rf.at < 8000) return;
  try {
    const data = await h.api(`/api/factory-runs/${enc(runId)}/files`);
    if (fState.activeRunId !== runId) return;
    const prevKey = rf.runId === runId ? rf.list.map(f => `${f.path}:${f.modifiedAt}:${f.size}`).join('|') : '';
    const list = data.files || [];
    const nextKey = list.map(f => `${f.path}:${f.modifiedAt}:${f.size}`).join('|');
    fState.runFiles = { runId, list, root: data.root || '', total: data.total || list.length, loaded: true, all: rf.runId === runId ? rf.all : false, query: rf.runId === runId ? rf.query : '', at: Date.now() };
    const flTab = document.querySelector('[data-act="run-side-tab"][data-tab="files"]');
    if (flTab) flTab.textContent = `Files (${list.length})`;
    if (prevKey !== nextKey && fState.mode === 'run' && fState.runDetail?.run?.id === runId) {
      if (fState.runSideTab === 'files') fState.forceSide = true;
      renderRunView(true);
    }
  } catch {
    if (fState.activeRunId !== runId) return;
    fState.runFiles = { runId, list: [], root: '', total: 0, loaded: true, all: false, query: '', at: Date.now() };
    if (fState.runSideTab === 'files' && fState.mode === 'run') { fState.forceSide = true; renderRunView(true); }
  }
}
const harnessLabel = id => id === 'auto' ? '✦ Auto' : (h.harnessNames[id] || id);
const effectiveSpriteHarness = id => (!id || id === 'auto') ? 'gemini' : id;

export function initFactories(helpers) {
  h = helpers;
  const root = $('#factories-root');
  if (root) {
    root.addEventListener('click', onRootClick);
    root.addEventListener('change', onRootChange);
    root.addEventListener('input', onRootInput);
    root.addEventListener('keydown', onRootKeydown);
    root.addEventListener('dragstart', onPaletteDragStart);
    root.addEventListener('dragover', onCanvasDragOver);
    root.addEventListener('dragleave', onCanvasDragLeave);
    root.addEventListener('drop', onCanvasDrop);
    root.addEventListener('pointerdown', onCanvasPointerDown);
  }
  window.addEventListener('pointermove', onWindowPointerMove);
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerUp);

  // Run launcher dialog
  $('#factory-run-team')?.addEventListener('change', onPick);
  $('#factory-run-close')?.addEventListener('click', () => $('#factory-run-dialog').close());
  $('#factory-run-cancel')?.addEventListener('click', () => $('#factory-run-dialog').close());
  $('#factory-run-standby')?.addEventListener('click', () => launchFromDialog(true));
  $('#factory-run-dialog')?.addEventListener('click', e => { if (e.target === $('#factory-run-dialog')) $('#factory-run-dialog').close(); });
  $('#factory-run-project')?.addEventListener('change', () => {
    $('#factory-run-new-ws-wrap')?.classList.toggle('hidden', $('#factory-run-project').value !== '__new__');
  });
  $('#factory-run-form')?.addEventListener('submit', onLaunchSubmit);

  // Hidden file input for storage uploads
  $('#factory-storage-upload')?.addEventListener('change', onStorageUploadPicked);

  // Inbox live factories strip click
  $('#inbox-factories')?.addEventListener('click', e => {
    const card = e.target.closest('[data-open-factory-run]');
    if (card) openFactoryRunFromAnywhere(card.dataset.openFactoryRun);
    if (e.target.closest('[data-goto-factories]')) h.setView('factories');
  });
}

export function showFactories(on) {
  if (!h) return;
  fState.on = on;
  fState.timers.forEach(clearInterval);
  fState.timers = [];
  if (!on) return;
  loadAll(true); loadDevices();
  fState.timers.push(setInterval(() => { if (!document.hidden) loadDevices(); }, 20000));
  fState.timers.push(setInterval(() => {
    if (document.hidden || !fState.on) return;
    if (fState.mode === 'run' && fState.activeRunId) loadRunDetail(fState.activeRunId, true);
    else if (fState.mode === 'home') loadRuns(false);
  }, 3000));
}

export function onFactoriesUpdate(bootRuns) {
  if (!h) return;
  if (Array.isArray(bootRuns)) {
    fState.runs = bootRuns;
    updateNavBadge();
    renderInboxFactories();
  }
  if (fState.on) {
    if (fState.mode === 'run' && fState.activeRunId) loadRunDetail(fState.activeRunId, true);
    else if (fState.mode === 'home') loadAll(false);
  } else {
    loadRuns(false);
  }
}

function enterRun(runId) {
  fState.mode = 'run';
  fState.activeRunId = runId;
  fState.runDetailV = '';
  fState.runSideTab = 'squad';
  fState.runFiles = { runId, list: [], root: '', total: 0, loaded: false, all: false, query: '', at: 0 };
  fState.phoneChat = true;
  fState.runOpenFile = null;
  fState.controlledAgentId = null;
  fState.editingAgentId = null;
  fState.instrDrafts = {};
  fState.agentDrafts = {};
  fState.pendingOrchMsgs = [];
  fState.forceSide = true;
}

export function openFactoryRunFromAnywhere(runId) {
  if (!h || !runId) return;
  enterRun(runId);
  h.setView('factories');
  loadRunDetail(runId, false);
}

function updateNavBadge() {
  const active = fState.runs.filter(r => ['running', 'asking', 'open'].includes(r.status)).length;
  const badge = $('#nav-factory-count');
  if (badge) {
    badge.textContent = String(active);
    badge.classList.toggle('hidden', !active);
  }
}

export function renderInboxFactories() {
  const box = $('#inbox-factories');
  if (!box || !h) return;
  const active = fState.runs.filter(r => ['running', 'asking', 'open'].includes(r.status));
  if (!active.length) {
    box.classList.add('hidden');
    box.innerHTML = '';
    box.dataset.print = '';
    return;
  }
  const html = `
    <div class="fac-inbox-head">
      <div><h3>Live factories <span class="section-count">${active.length}</span></h3><p>Active multi-agent squads. Tap any factory to talk to its main Orchestrator.</p></div>
      <button class="text-action" type="button" data-goto-factories="1">All factories <span>↗</span></button>
    </div>
    <div class="fac-live-grid compact">
      ${active.slice(0, 4).map(r => liveFactoryCardHtml(r)).join('')}
    </div>`;
  const print = h.fingerprint(html);
  if (box.dataset.print !== print) {
    box.innerHTML = html;
    box.dataset.print = print;
  }
  box.classList.remove('hidden');
}

async function loadAll(force = false) {
  try {
    const [facData, runData] = await Promise.all([
      h.api('/api/factories'),
      h.api(`/api/factory-runs?v=${force ? '' : fState.runsV}`),
    ]);
    fState.factories = facData.factories || [];
    fState.presets = facData.presets || [];
    fState.templates = facData.templates || [];
    if (!runData.same) {
      fState.runs = runData.runs || [];
      fState.runsV = runData.v || '';
    }
    updateNavBadge();
    renderInboxFactories();
    if (fState.on && fState.mode === 'home') renderHome();
  } catch (err) {
    if (fState.on) h.showFeedback(err.message);
  }
}

async function loadRuns(force = false) {
  try {
    const runData = await h.api(`/api/factory-runs?v=${force ? '' : fState.runsV}`);
    if (!runData.same) {
      fState.runs = runData.runs || [];
      fState.runsV = runData.v || '';
      updateNavBadge();
      renderInboxFactories();
      if (fState.on && fState.mode === 'home') renderHome();
    }
  } catch {}
}

async function loadRunDetail(runId, silent = false) {
  try {
    const data = await h.api(`/api/factory-runs/${enc(runId)}?v=${silent ? fState.runDetailV : ''}`);
    if (data.same) return;
    fState.runDetail = data;
    fState.runDetailV = data.v || '';
    // Keep runs list synced with latest summary
    const idx = fState.runs.findIndex(r => r.id === runId);
    if (idx >= 0) fState.runs[idx] = { ...fState.runs[idx], ...data.run };
    else fState.runs.unshift(data.run);
    updateNavBadge();
    renderInboxFactories();
    loadRunFiles(runId, !silent);
    // Clear pending optimistic messages once transcript/task has moved
    if (fState.pendingOrchMsgs.length) {
      const msgTexts = (data.orchestrator?.messages || []).filter(m => m.role === 'user').map(m => m.text);
      fState.pendingOrchMsgs = fState.pendingOrchMsgs.filter(p => !msgTexts.some(t => t.includes(p.text.slice(0, 60))) && Date.now() - p.at < 25000);
    }
    if (fState.on && fState.mode === 'run' && fState.activeRunId === runId) renderRunView(silent);
  } catch (err) {
    if (!silent) h.showFeedback(err.message);
  }
}

async function loadStudioStorage(factoryId) {
  if (!factoryId) { fState.studioStorage = { dir: '', files: [] }; return; }
  try {
    fState.studioStorage = await h.api(`/api/factories/${enc(factoryId)}/storage`);
    if (fState.on && fState.mode === 'studio') renderStudioInspector();
  } catch {}
}

// --- Mini SVG Topology Thumbnail for Saved Factory Cards ------------------------------------------------------------
function miniTopologySvg(nodes = [], edges = []) {
  if (!nodes.length) return '';
  const xs = nodes.map(n => n.x || 0), ys = nodes.map(n => n.y || 0);
  const minX = Math.min(...xs), maxX = Math.max(...xs) + NODE_W;
  const minY = Math.min(...ys), maxY = Math.max(...ys) + NODE_H;
  const w = Math.max(240, maxX - minX + 40);
  const ht = Math.max(140, maxY - minY + 40);
  const ox = minX - 20, oy = minY - 20;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const lines = edges.map(e => {
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) return '';
    const x1 = a.x + NODE_W / 2 - ox, y1 = a.y + NODE_H / 2 - oy;
    const x2 = b.x + NODE_W / 2 - ox, y2 = b.y + NODE_H / 2 - oy;
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#cbbba9" stroke-width="4" stroke-linecap="round"/>`;
  }).join('');
  const rects = nodes.map(n => {
    const x = n.x - ox, y = n.y - oy;
    return `<rect x="${x}" y="${y}" width="${NODE_W}" height="${NODE_H}" rx="18" fill="${n.isOrchestrator ? '#f5e7df' : '#fffefa'}" stroke="${n.isOrchestrator ? '#a6573d' : '#d8d3c8'}" stroke-width="${n.isOrchestrator ? '6' : '4'}"/>`;
  }).join('');
  return `<svg class="fac-mini-svg" viewBox="0 0 ${w} ${ht}" preserveAspectRatio="xMidYMid meet" aria-hidden="true">${lines}${rects}</svg>`;
}

// --- Live Factory Card (used in Home Monitor & Command Center) ------------------------------------------------------
function liveFactoryCardHtml(run) {
  const meta = RUN_STATUS_META[run.status] || RUN_STATUS_META.open;
  const orch = (run.agents || []).find(a => a.isOrchestrator) || run.agents?.[0];
  const workers = (run.agents || []).filter(a => !a.isOrchestrator);
  const squad = [orch, ...workers].filter(Boolean);
  const workingCount = squad.filter(a => a.liveState === 'working' || a.status === 'running').length;
  return `<button class="fac-live-card ${meta.cls}" type="button" data-open-factory-run="${esc(run.id)}">
    <div class="fac-live-top">
      <span class="fac-live-name">⬡ ${esc(run.factoryName)}</span>
      <span class="fac-status-pill ${meta.cls}"><i></i>${meta.label}</span>
    </div>
    <div class="fac-live-title">${esc(run.title)}</div>
    <div class="fac-live-meta">${esc(h.projectName(run.cwd))}${run.branch ? ` · <code>${esc(run.branch)}</code>` : ''} · ${workingCount ? `${workingCount} active` : `${squad.length} agents`} · ${h.relative(run.updatedAt)}</div>
    <div class="fac-squad-strip">
      ${squad.map(a => {
        const m = AGENT_STATUS_META[a.liveState] || AGENT_STATUS_META.standby;
        const standby = a.liveState === 'standby' && a.status === 'standby';
        return `<span class="fac-mini-agent ${a.isOrchestrator ? 'is-orch' : ''} ${standby ? 'is-standby' : m.mood}" title="${esc(`${a.name} (${a.role}) · ${m.label}`)}">
          ${h.agentSvg(effectiveSpriteHarness(a.harness), standby ? 'open' : m.mood)}
          <span class="fac-mini-role">${a.isOrchestrator ? '★ ' : ''}${esc(a.role)}</span>
        </span>`;
      }).join('')}
    </div>
    ${run.latestActivity ? `<div class="fac-live-ticker">${esc(run.latestActivity)}</div>` : ''}
    <div class="fac-live-foot"><span>Talk to ${esc(orch?.name || 'Orchestrator')}</span><span>Open mission control ↗</span></div>
  </button>`;
}

// --- HOME VIEW: Live Monitor + Saved Factories + Templates + History ------------------------------------------------
function renderHome() {
  const root = $('#factories-root');
  if (!root) return;
  const activeRuns = fState.runs.filter(r => ['running', 'asking', 'open'].includes(r.status));
  const pastRuns = fState.runs.filter(r => !['running', 'asking', 'open'].includes(r.status));

  const html = `
    <div class="fac-page-head">
      <div class="page-heading">
        <div class="eyebrow">TEAMS OF AGENTS</div>
        <h1>Factories</h1>
        <p>A factory is a team of agents you can reuse. Pick the device, harness and model for each one, give the team a task, and talk to its lead.</p>
      </div>
      <div class="fac-head-actions">
        <button class="send-button" type="button" data-act="new-factory">+ New factory</button>
      </div>
    </div>

    <div class="section-head fac-section-head">
      <div><h2>Live factories <span class="section-count">${activeRuns.length}</span></h2><p>Open one to talk to its lead or direct any agent.</p></div>
    </div>
    ${activeRuns.length
      ? `<div class="fac-live-grid">${activeRuns.map(liveFactoryCardHtml).join('')}</div>`
      : `<div class="empty-panel fac-empty"><span class="empty-symbol">⬡</span><div><strong>No factories running right now</strong><p>Press <b>Run</b> on a factory below, or make a new one.</p></div></div>`}

    <div class="section-head fac-section-head">
      <div><h2>Your factories <span class="section-count">${fState.factories.length}</span></h2><p>Press Run to give a team a task. Set up changes who is on it and where they run.</p></div>
    </div>
    ${fState.factories.length ? `
      <div class="fac-blueprint-grid">
        ${fState.factories.map(f => {
          const orch = (f.nodes || []).find(n => n.isOrchestrator);
          return `<div class="fac-blueprint-card" data-factory-id="${esc(f.id)}">
            <div class="fac-bp-preview">${miniTopologySvg(f.nodes, f.edges)}</div>
            <div class="fac-bp-body">
              <div class="fac-bp-top">
                <h3>${esc(f.name)}</h3>
                ${f.activeRuns ? `<span class="live-pill working">${f.activeRuns} LIVE</span>` : ''}
              </div>
              <p class="fac-bp-desc">${esc(f.description || 'Custom multi-agent software factory.')}</p>
              <div class="fac-role-chips">
                ${(f.nodes || []).map(n => `<span class="fac-role-chip ${n.isOrchestrator ? 'is-orch' : ''}">${n.isOrchestrator ? '★ ' : ''}${esc(n.role)} <small>${esc(n.harness === 'auto' ? 'auto' : n.harness)}${n.device ? ` · ${esc(n.device)}` : ''}${n.skipPermissions || skipByDefault(n.harness) ? ' · ⚡' : ''}</small></span>`).join('')}
              </div>
              <div class="fac-bp-meta">
                <span>Lead: <b>${esc(orch?.name || 'Orchestrator')}</b></span>
                <span>Common storage: <b>${f.storageCount || 0}</b> file${f.storageCount === 1 ? '' : 's'}</span>
                <span>Runs: <b>${f.runCount || 0}</b></span>
              </div>
              <div class="fac-bp-actions">
                <button class="send-button" type="button" data-act="launch-factory" data-id="${esc(f.id)}">Run ↗</button>
                <button class="pill" type="button" data-act="edit-factory" data-id="${esc(f.id)}">Set up</button>
                <button class="pill" type="button" data-act="storage-factory" data-id="${esc(f.id)}">Files</button>
                <button class="pill" type="button" data-act="dup-factory" data-id="${esc(f.id)}" title="Duplicate factory and its common storage">Copy</button>
                <button class="pill danger" type="button" data-act="del-factory" data-id="${esc(f.id)}" title="Delete factory blueprint">×</button>
              </div>
            </div>
          </div>`;
        }).join('')}
      </div>
    ` : ''}

    <div class="section-head fac-section-head">
      <div><h2>Starter templates</h2><p>Start from a ready-made team and change what you like.</p></div>
    </div>
    <div class="fac-template-grid">
      ${(fState.templates || []).map(t => `
        <button class="fac-template-card" type="button" data-act="use-template" data-template="${esc(t.key)}">
          <div class="fac-tpl-top"><strong>${esc(t.name)}</strong><span class="pill">Use template ↗</span></div>
          <p>${esc(t.description)}</p>
          <div class="fac-role-chips">${(t.nodes || []).map(n => `<span class="fac-role-chip ${n.isOrchestrator ? 'is-orch' : ''}">${n.isOrchestrator ? '★ ' : ''}${esc(n.role)}</span>`).join('')}</div>
        </button>`).join('')}
    </div>

    ${pastRuns.length ? `
      <div class="section-head fac-section-head">
        <div><h2>Recent factory runs</h2><p>Reopen any past run to inspect its Orchestrator thread, delegations, and saved storage artifacts.</p></div>
      </div>
      <div class="session-table">
        ${pastRuns.slice(0, 20).map(r => {
          const meta = RUN_STATUS_META[r.status] || RUN_STATUS_META.completed;
          return `<button class="session-row fac-run-row" type="button" data-open-factory-run="${esc(r.id)}">
            <span class="harness-symbol claude">⬡</span>
            <div>
              <div class="title"><span class="title-copy">${esc(r.title)}</span><span class="badge ${esc(r.status)}">${esc(meta.label)}</span></div>
              <div class="sub">${esc(r.factoryName)} · ${esc(h.projectName(r.cwd))}${r.totalDelegations ? ` · ${r.totalDelegations} handoff${r.totalDelegations === 1 ? '' : 's'}` : ''}</div>
            </div>
            <span class="harness-name">${(r.agents || []).length} agents</span>
            <span class="time">${h.relative(r.updatedAt)}</span>
            <span class="arrow">↗</span>
          </button>`;
        }).join('')}
      </div>
    ` : ''}
  `;
  const print = h.fingerprint(html);
  if (root.dataset.homePrint !== print || root.dataset.mode !== 'home') {
    root.innerHTML = html;
    root.dataset.homePrint = print;
    root.dataset.mode = 'home';
  }
}

// --- Who runs where: one row of controls per agent (device, harness, model, permissions) ----------------------------
// The same controls are used in the studio ('draft'), the launch dialog ('launch') and a live run ('run').
async function loadDevices() {
  try { fState.mesh = await h.api('/api/mesh', { timeout: 30000 }); } catch { return; }
  const print = JSON.stringify(otherDevices().map(d => [d.name, d.online, d.harnesses]));
  if (print === fState.devicesPrint) return;
  fState.devicesPrint = print;
  if (fState.mode === 'studio' && ['team', 'agent'].includes(fState.inspectorTab) && !typingIn('#factories-root')) renderStudioInspector();
  if ($('#factory-run-dialog')?.open && !typingIn('#factory-run-team')) renderLaunchTeam();
}
const typingIn = sel => Boolean(document.activeElement?.closest?.(sel) && document.activeElement.matches('input, textarea, select'));
const otherDevices = () => (fState.mesh?.peers || []).filter(d => d.shed);
const deviceOf = name => otherDevices().find(d => d.name === name);
const harnessesOn = device => device ? (deviceOf(device)?.harnesses || []) : h.getAvailableHarnesses();
const NEVER_ASKS = ['pi'];
// People know Antigravity by its command, agy.
const pickName = id => id === 'antigravity' ? 'Antigravity (agy)' : h.harnessNames[id] || id;
// What an agent can run on its device. One this Mac has but that device lacks is shown greyed out, so nothing just goes missing.
function harnessOptions(current, device) {
  const ready = harnessesOn(device), here = h.getAvailableHarnesses();
  return Object.keys(h.harnessNames).filter(id => ready.includes(id) || id === current || here.includes(id))
    .map(id => option(id, `${pickName(id)}${ready.includes(id) ? '' : device ? ` (not ready on ${device})` : ' (not ready)'}`, current, !ready.includes(id) && id !== current)).join('');
}
const skipByDefault = harness => Boolean(h.getDefaultSkip()[harness]);

function pickNodes(ctx) {
  return ctx === 'draft' ? fState.draft?.nodes || [] : ctx === 'launch' ? fState.launchNodes : fState.runDetail?.run?.nodes || [];
}
const option = (value, text, current, off = false) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''} ${off ? 'disabled' : ''}>${esc(text)}</option>`;

function deviceSelect(attrs, node) {
  if (node.isOrchestrator) return `<select ${attrs} disabled title="The lead always runs on this Mac, because it directs the other agents from here"><option>This Mac (lead)</option></select>`;
  const current = node.device || '';
  const others = otherDevices();
  return `<select ${attrs}>${option('', 'This Mac', current)}${others.map(d => option(d.name, d.name, current)).join('')}${current && !deviceOf(current) ? option(current, `${current} (offline)`, current) : ''}${others.length ? '' : option('-', 'No other device runs Shed right now', '', true)}</select>`;
}
function resolvedNodeHarness(node) {
  const cur = node?.harness;
  return cur && cur !== 'auto' ? cur : pickReadyHarness('', node?.device || '');
}
function harnessSelect(attrs, node) {
  const current = resolvedNodeHarness(node);
  return `<select ${attrs}>${harnessOptions(current, node.device)}</select>`;
}
function modelSelect(attrs, node) {
  const harness = resolvedNodeHarness(node);
  const models = harness ? h.getModels(harness) : [];
  if (!models.length) return `<select ${attrs}><option value="">Default</option></select>`;
  const current = node.model || h.getDefaultModel?.(harness) || models[0]?.id || '';
  return `<select ${attrs}>${models.map(m => option(m.id, m.label || m.id, current)).join('')}${current && !models.some(m => m.id === current) ? option(current, current, current) : ''}</select>`;
}
function skipToggle(attrs, node, runSkips = false) {
  if (NEVER_ASKS.includes(node.harness)) return '<span class="fac-skip is-fixed" title="Pi has no permission prompts">Never asks</span>';
  if (skipByDefault(node.harness)) return `<label class="fac-skip is-on" title="Always on for ${esc(h.harnessNames[node.harness])}. Change it in Settings → Skip permissions by default."><input type="checkbox" checked disabled> Skip (Settings)</label>`;
  const on = Boolean(node.skipPermissions || runSkips);
  return `<label class="fac-skip ${on ? 'is-on' : ''}" title="Starts this agent without approval prompts: it edits files, runs commands and uses the web without asking"><input type="checkbox" ${attrs} ${on ? 'checked' : ''}> Skip</label>`;
}
function picksHtml(ctx, node, runSkips = false) {
  const at = field => `data-pick="${field}" data-ctx="${ctx}" data-for="${esc(node.id)}" aria-label="${field === 'skipPermissions' ? 'Skip permissions' : field[0].toUpperCase() + field.slice(1)} for ${esc(node.name)}"`;
  return `<div class="fac-picks">
    <label class="fac-pick"><span>Device</span>${deviceSelect(at('device'), node)}</label>
    <label class="fac-pick"><span>Harness</span>${harnessSelect(at('harness'), node)}</label>
    <label class="fac-pick"><span>Model</span>${modelSelect(at('model'), node)}</label>
    <div class="fac-pick"><span>Permissions</span>${skipToggle(at('skipPermissions'), node, runSkips)}</div>
  </div>`;
}
// The first row sets every agent at once. A select there shows a value only when all agents share it.
function setAllHtml(ctx) {
  const nodes = pickNodes(ctx), workers = nodes.filter(n => !n.isOrchestrator);
  if (nodes.length < 2) return '';
  const shared = (list, get) => list.length && list.every(n => get(n) === get(list[0])) ? get(list[0]) : null;
  const at = field => `data-pick="${field}" data-ctx="${ctx}" data-for="*"`;
  const mixed = value => value === null ? '<option value="*" selected disabled>Mixed</option>' : '';
  const device = shared(workers, n => n.device || ''), harness = shared(nodes, n => resolvedNodeHarness(n)), model = shared(nodes, n => n.model || (harness ? (h.getDefaultModel?.(harness) || '') : ''));
  const canSkip = nodes.filter(n => !NEVER_ASKS.includes(n.harness) && !skipByDefault(n.harness));
  const allSkip = canSkip.every(n => n.skipPermissions);
  const sharedModels = harness ? h.getModels(harness) : [];
  return `<div class="fac-team-row is-all">
    <div class="fac-team-who"><strong>Everyone</strong><small>Set all agents at once</small></div>
    <div class="fac-picks">
      <label class="fac-pick"><span>Device</span><select ${at('device')} aria-label="Device for all agents except the lead" title="Applies to everyone except the lead">${mixed(device)}${option('', 'This Mac', device)}${otherDevices().map(d => option(d.name, d.name, device)).join('')}</select></label>
      <label class="fac-pick"><span>Harness</span><select ${at('harness')} aria-label="Harness for all agents">${mixed(harness)}${harnessOptions(harness || '', '')}</select></label>
      <label class="fac-pick"><span>Model</span>${harness ? (sharedModels.length ? `<select ${at('model')} aria-label="Model for all agents">${mixed(model)}${sharedModels.map(m => option(m.id, m.label || m.id, model)).join('')}</select>` : `<select ${at('model')} aria-label="Model for all agents"><option value="">Default</option></select>`) : '<select disabled aria-label="Model for all agents"><option>Pick one harness first</option></select>'}</label>
      <div class="fac-pick"><span>Permissions</span><label class="fac-skip ${allSkip ? 'is-on' : ''}" title="Starts every agent without approval prompts"><input type="checkbox" ${at('skipPermissions')} aria-label="Skip permissions for all agents" ${allSkip ? 'checked' : ''} ${canSkip.length ? '' : 'disabled'}> Skip all</label></div>
    </div>
  </div>`;
}
// Changes one agent in place and returns what changed. If a chosen device doesn't have the agent's harness, switches to one it has.
function applyPick(node, field, value) {
  const change = { [field]: value };
  if (field === 'device' && node.isOrchestrator) return null;
  if (field === 'harness') {
    if (!harnessesOn(node.device).includes(value) && value !== node.harness) return null;
    if (value !== node.harness) change.model = h.getDefaultModel?.(value) || '';
  }
  if (field === 'device') {
    const onTarget = harnessesOn(value);
    const curHarness = resolvedNodeHarness(node);
    if (onTarget.length && !onTarget.includes(curHarness)) Object.assign(change, { harness: onTarget[0], model: h.getDefaultModel?.(onTarget[0]) || '' });
  }
  Object.assign(node, change);
  return change;
}
async function onPick(e) {
  const el = e.target.closest?.('[data-pick]');
  if (!el) return false;
  const { pick: field, ctx, for: target } = el.dataset;
  const value = el.type === 'checkbox' ? el.checked : el.value;
  const wanted = pickNodes(ctx).filter(n => target === '*' ? !(field === 'device' && n.isOrchestrator) : n.id === target);
  const missed = [], changes = [];
  for (const node of wanted) {
    const hadHarness = node.harness;
    const change = applyPick(ctx === 'run' ? { ...node } : node, field, value);
    if (!change) { missed.push(node.name); continue; }
    changes.push([node, change]);
    if (field === 'device' && change.harness && change.harness !== hadHarness) h.showFeedback(`${h.harnessNames[hadHarness] || hadHarness} is not on ${value || 'this Mac'}, so ${node.name} switched to ${h.harnessNames[change.harness] || change.harness}.`);
  }
  if (missed.length) h.showFeedback(`${h.harnessNames[value] || value} is not on the device of ${missed.join(', ')}, so that was left as it was.`);
  if (ctx === 'run') {
    try {
      for (const [node, change] of changes) await h.api(`/api/factory-runs/${enc(fState.activeRunId)}/agents/${enc(node.id)}`, { method: 'PATCH', body: JSON.stringify({ ...change, saveToBlueprint: true }) });
      if (changes.length) h.showFeedback('Saved. It applies from the next instruction.');
    } catch (err) { h.showFeedback(err.message); }
    fState.runDetailV = ''; fState.forceSide = true;
    await loadRunDetail(fState.activeRunId, false);
  } else if (ctx === 'draft') {
    markDirty(); renderStudioInspector(); renderCanvasNodes();
  } else renderLaunchTeam();
  // The row was redrawn: put the keyboard back where it was.
  document.querySelector(`[data-pick="${field}"][data-ctx="${ctx}"][data-for="${CSS.escape(target)}"]`)?.focus({ preventScroll: true });
  return true;
}
const teamHead = '<div class="fac-team-head" aria-hidden="true"><span>Agent</span><div class="fac-picks"><span>Device</span><span>Harness</span><span>Model</span><span>Permissions</span></div></div>';
const remoteNote = nodes => nodes.some(n => n.device) ? '<p class="fac-team-note">Agents on another device use that device’s copy of the project. If it has none, Shed copies the project folder there. Their code changes stay on that device; files they save in shared storage come back here.</p>' : '';

// The studio's Team tab: every agent in a list, with its setup in the row and its instructions one click away.
function renderTeam(body) {
  const nodes = fState.draft.nodes;
  const lead = nodes.find(n => n.isOrchestrator);
  const ordered = [lead, ...nodes.filter(n => n !== lead)].filter(Boolean);
  body.innerHTML = `
    <div class="fac-team">
      ${teamHead}
      ${setAllHtml('draft')}
      ${ordered.map(n => {
        const open = fState.openAgentId === n.id;
        return `<div class="fac-team-row ${n.isOrchestrator ? 'is-orch' : ''}" data-agent-row="${esc(n.id)}">
          <button class="fac-team-who" type="button" data-act="open-agent" data-node="${esc(n.id)}" aria-expanded="${open}" title="Edit name, role and instructions">
            ${h.agentSvg(effectiveSpriteHarness(n.harness), 'open')}
            <span><strong>${esc(n.name)}</strong><small>${n.isOrchestrator ? '★ Lead · you talk to this one' : esc(n.role)} · <u>${open ? 'Close' : 'Edit'}</u></small></span>
          </button>
          ${picksHtml('draft', n)}
          ${open ? `<div class="fac-team-edit">
            <div class="fac-field-row">
              <label class="fac-field"><span>NAME</span><input type="text" data-node-field="name" value="${esc(n.name)}" maxlength="60"></label>
              <label class="fac-field"><span>ROLE</span><input type="text" data-node-field="role" value="${esc(n.role)}" maxlength="48"></label>
            </div>
            <label class="fac-field"><span>INSTRUCTIONS</span><textarea data-node-field="instructions" rows="6" maxlength="8000" placeholder="What does this agent own?">${esc(n.instructions || '')}</textarea></label>
            <div class="fac-team-edit-foot">
              ${n.isOrchestrator ? '' : `<button class="pill" type="button" data-act="make-lead" data-node="${esc(n.id)}">Make this the lead</button>`}
              ${nodes.length > 1 ? `<button class="pill danger" type="button" data-act="remove-node" data-node="${esc(n.id)}">Remove agent</button>` : ''}
            </div>
          </div>` : ''}
        </div>`;
      }).join('')}
      <div class="fac-team-add"><span>Add an agent</span>${(fState.presets || []).filter(p => !p.isOrchestrator).map(p => `<button class="pill" type="button" data-act="add-preset" data-preset="${esc(p.key)}">+ ${esc(p.role)}</button>`).join('')}</div>
      ${remoteNote(nodes)}
    </div>`;
}
function renderLaunchTeam() {
  const box = $('#factory-run-team');
  if (box) box.innerHTML = `${teamHead}${setAllHtml('launch')}${fState.launchNodes.map(n => `<div class="fac-team-row ${n.isOrchestrator ? 'is-orch' : ''}"><div class="fac-team-who">${h.agentSvg(effectiveSpriteHarness(n.harness), 'open')}<span><strong>${esc(n.name)}</strong><small>${n.isOrchestrator ? '★ Lead' : esc(n.role)}</small></span></div>${picksHtml('launch', n)}</div>`).join('')}${remoteNote(fState.launchNodes)}`;
}

// --- DRAG-AND-DROP STUDIO -------------------------------------------------------------------------------------------
function openStudio(factory = null, initialTab = 'team') {
  fState.openAgentId = null;
  fState.mode = 'studio';
  fState.selectedEdgeId = null;
  fState.studioOpenFile = null;
  fState.inspectorTab = initialTab;
  if (factory) {
    fState.draft = {
      id: factory.id,
      name: factory.name,
      description: factory.description || '',
      defaultCwd: factory.defaultCwd || '',
      ownBranch: Boolean(factory.ownBranch),
      nodes: structuredClone(factory.nodes || []),
      edges: structuredClone(factory.edges || []),
      dirty: false,
    };
    fState.selectedNodeId = fState.draft.nodes[0]?.id || null;
    loadStudioStorage(factory.id);
  } else {
    const orch = fState.presets[0] || { role: 'Orchestrator', name: 'Factory Lead', instructions: '', defaultHarness: 'auto' };
    const orchId = 'n-orch';
    fState.draft = {
      id: null,
      name: 'New factory',
      description: '',
      defaultCwd: '',
      ownBranch: false,
      nodes: [{
        id: orchId,
        name: orch.name,
        role: orch.role,
        harness: pickReadyHarness(orch.defaultHarness),
        model: '',
        instructions: orch.instructions,
        isOrchestrator: true,
        skipPermissions: false,
        x: 336,
        y: 48,
      }],
      edges: [],
      dirty: true,
    };
    fState.selectedNodeId = orchId;
    fState.studioStorage = { dir: '', files: [] };
  }
  renderStudio();
}

function openStudioFromTemplate(key) {
  const tpl = fState.templates.find(t => t.key === key);
  if (!tpl) return openStudio(null);
  fState.mode = 'studio';
  fState.selectedEdgeId = null;
  fState.studioOpenFile = null;
  fState.inspectorTab = 'team';
  fState.openAgentId = null;
  fState.draft = {
    id: null,
    name: tpl.name,
    description: tpl.description || '',
    nodes: structuredClone(tpl.nodes || []).map(n => ({ ...n, harness: pickReadyHarness(n.harness, n.device) })),
    edges: structuredClone(tpl.edges || []),
    dirty: true,
  };
  fState.selectedNodeId = fState.draft.nodes[0]?.id || null;
  fState.studioStorage = { dir: '', files: [] };
  renderStudio();
}

function pickReadyHarness(preferred, device = '') {
  const avail = harnessesOn(device);
  if (preferred && preferred !== 'auto' && avail.includes(preferred)) return preferred;
  return avail[0] || h.getAvailableHarnesses()[0] || Object.keys(h.harnessNames || {})[0] || 'claude';
}

function renderStudio() {
  const root = $('#factories-root');
  if (!root || !fState.draft) return;
  const d = fState.draft, tab = fState.inspectorTab;
  const oldMap = $('#fac-canvas-wrap'), mapAt = oldMap && { left: oldMap.scrollLeft, top: oldMap.scrollTop };
  root.dataset.mode = 'studio';
  root.dataset.homePrint = '';
  root.innerHTML = `
    <div class="fac-studio-bar ${tab === 'agent' ? 'on-map' : ''}">
      <button class="pill" type="button" data-act="back-home" aria-label="Back to factories">←<span class="fac-back-text"> Factories</span></button>
      <input class="fac-studio-title-input" id="fac-draft-name" value="${esc(d.name)}" maxlength="80" placeholder="Factory name" aria-label="Factory name">
      <span class="fac-dirty-tag ${d.dirty ? '' : 'hidden'}" id="fac-dirty-tag">Unsaved</span>
      <div class="fac-studio-bar-right">
        <select class="fac-tpl-select" id="fac-studio-tpl" aria-label="Load starter template">
          <option value="">Load template…</option>
          ${(fState.templates || []).map(t => `<option value="${esc(t.key)}">${esc(t.name)}</option>`).join('')}
        </select>
        ${tab === 'agent' ? '<button class="pill" type="button" data-act="auto-layout" title="Arrange agents cleanly">Auto-layout</button>' : ''}
        <button class="pill" type="button" data-act="save-factory" id="fac-save-btn">Save</button>
        <button class="send-button" type="button" data-act="save-and-run" id="fac-save-run-btn">Save &amp; run ↗</button>
      </div>
    </div>

    <div class="fac-studio-tabs" role="tablist">
      ${[['team', `Team (${d.nodes.length})`], ['agent', 'Map'], ['storage', `Files (${fState.studioStorage.files.length})`], ['factory', 'Settings']].map(([key, text]) => `<button type="button" role="tab" aria-selected="${tab === key}" class="${tab === key ? 'active' : ''}" data-act="insp-tab" data-tab="${key}">${text}</button>`).join('')}
    </div>

    ${tab === 'agent' ? `<div class="fac-studio-shell">
      <aside class="fac-palette" aria-label="Agent role palette">
        <div class="fac-pane-label">ADD AN AGENT</div>
        <div class="fac-palette-list">
          ${(fState.presets || []).map(p => `
            <div class="fac-palette-item ${p.isOrchestrator ? 'is-orch' : ''}" draggable="true" data-preset="${esc(p.key)}" title="Drag onto the canvas or click + to add">
              <span class="fac-pal-icon">${esc(p.icon || '●')}</span>
              <span class="fac-pal-copy"><strong>${esc(p.role)}</strong><small>${esc(p.name)}</small></span>
              <button class="fac-pal-add" type="button" data-act="add-preset" data-preset="${esc(p.key)}" aria-label="Add ${esc(p.role)}">+</button>
            </div>`).join('')}
        </div>
        <div class="fac-palette-tip">
          <b>Tip:</b> Drag nodes to arrange your factory. Drag from a node’s bottom <b>●</b> handle onto another node to connect their handoff wire.
        </div>
      </aside>

      <div class="fac-canvas-wrap" id="fac-canvas-wrap">
        <div class="fac-canvas" id="fac-canvas" style="width:${CANVAS_W}px;height:${CANVAS_H}px">
          <svg class="fac-wires" id="fac-wires" width="${CANVAS_W}" height="${CANVAS_H}" viewBox="0 0 ${CANVAS_W} ${CANVAS_H}">
            <defs>
              <marker id="fac-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#9c8a7a"/>
              </marker>
              <marker id="fac-arrow-active" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#a6573d"/>
              </marker>
            </defs>
            <g id="fac-wires-group"></g>
            <path id="fac-wire-preview" class="fac-wire-preview hidden" d=""></path>
          </svg>
          <div class="fac-nodes" id="fac-nodes"></div>
        </div>
      </div>

      <aside class="fac-inspector" id="fac-inspector">
        <div class="fac-insp-body" id="fac-insp-body"></div>
      </aside>
    </div>` : `<div class="${tab === 'team' ? 'fac-team-body' : 'fac-solo-body'}" id="fac-insp-body"></div>`}
  `;
  renderCanvasNodes();
  renderCanvasWires();
  renderStudioInspector();
  const map = $('#fac-canvas-wrap'), lead = d.nodes.find(n => n.isOrchestrator) || d.nodes[0];
  if (map && mapAt) { map.scrollLeft = mapAt.left; map.scrollTop = mapAt.top; }
  else if (map && lead) map.scrollLeft = Math.max(0, lead.x + 108 - map.clientWidth / 2); // a node is 216 wide
}

function renderCanvasNodes() {
  const container = $('#fac-nodes');
  if (!container || !fState.draft) return;
  container.innerHTML = fState.draft.nodes.map(n => {
    const selected = n.id === fState.selectedNodeId;
    return `<div class="fac-node ${n.isOrchestrator ? 'is-orch' : ''} ${selected ? 'is-selected' : ''}" data-node-id="${esc(n.id)}" style="left:${n.x}px;top:${n.y}px;width:${NODE_W}px">
      <div class="fac-port-in" data-port-in="${esc(n.id)}" title="Drop wire here"></div>
      <div class="fac-node-head">
        <span class="fac-node-critter">${h.agentSvg(effectiveSpriteHarness(n.harness), 'open')}</span>
        <div class="fac-node-titles">
          <div class="fac-node-role">${n.isOrchestrator ? '<span class="fac-orch-tag">★ ORCHESTRATOR</span>' : esc(n.role)}</div>
          <div class="fac-node-name">${esc(n.name)}</div>
        </div>
        <button class="fac-node-del" type="button" data-act="remove-node" data-node="${esc(n.id)}" title="Remove agent">×</button>
      </div>
      <div class="fac-node-meta">
        <span>${esc(harnessLabel(n.harness))}${n.device ? ` · ${esc(n.device)}` : ''}</span>
        ${n.model ? `<span class="fac-node-model">${esc(n.model)}</span>` : ''}
        ${n.skipPermissions || skipByDefault(n.harness) ? '<span class="fac-node-skip">⚡ skip</span>' : ''}
      </div>
      <div class="fac-port-out" data-port-out="${esc(n.id)}" title="Drag to another agent to connect"><span>●</span></div>
    </div>`;
  }).join('');
}

function bezierPath(x1, y1, x2, y2) {
  const dy = Math.max(40, Math.abs(y2 - y1) * 0.55);
  return `M ${x1} ${y1} C ${x1} ${y1 + dy}, ${x2} ${y2 - dy}, ${x2} ${y2}`;
}

function renderCanvasWires() {
  const group = $('#fac-wires-group');
  if (!group || !fState.draft) return;
  const byId = new Map(fState.draft.nodes.map(n => [n.id, n]));
  group.innerHTML = fState.draft.edges.map(e => {
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) return '';
    const x1 = a.x + NODE_W / 2, y1 = a.y + NODE_H;
    const x2 = b.x + NODE_W / 2, y2 = b.y;
    const d = bezierPath(x1, y1, x2, y2);
    const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    const sel = e.id === fState.selectedEdgeId;
    return `<g class="fac-wire-g ${sel ? 'is-selected' : ''}" data-edge-id="${esc(e.id)}">
      <path class="fac-wire-hit" d="${d}"/>
      <path class="fac-wire-line" d="${d}" marker-end="url(#${sel ? 'fac-arrow-active' : 'fac-arrow'})"/>
      ${e.label ? `<g transform="translate(${mx},${my})"><rect x="-48" y="-10" width="96" height="20" rx="10" class="fac-wire-pill"/><text text-anchor="middle" dy="4" class="fac-wire-label">${esc(e.label.slice(0, 18))}</text></g>` : ''}
    </g>`;
  }).join('');
}

function renderStudioInspector() {
  const body = $('#fac-insp-body');
  if (!body || !fState.draft) return;
  // Sync tab button counts/active
  document.querySelectorAll('[data-act="insp-tab"]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === fState.inspectorTab);
    if (btn.dataset.tab === 'storage') btn.textContent = `Files (${fState.studioStorage.files.length})`;
    if (btn.dataset.tab === 'team') btn.textContent = `Team (${fState.draft.nodes.length})`;
  });
  if (fState.inspectorTab === 'team') return renderTeam(body);

  if (fState.inspectorTab === 'factory') {
    body.innerHTML = `
      <div class="fac-insp-section">
        <label class="fac-field"><span>FACTORY NAME</span><input type="text" id="fac-insp-name" value="${esc(fState.draft.name)}" maxlength="80"></label>
        <label class="fac-field"><span>DESCRIPTION</span><textarea id="fac-insp-desc" rows="3" maxlength="400" placeholder="What kind of tasks is this factory built for?">${esc(fState.draft.description || '')}</textarea></label>
        <label class="fac-field"><span>DEFAULT PROJECT FOLDER (OPTIONAL)</span><input type="text" id="fac-insp-cwd" value="${esc(fState.draft.defaultCwd || '')}" maxlength="400" placeholder="/Users/.../Shed Workspaces/my-project"></label>
        <label class="fac-check-row"><input type="checkbox" id="fac-insp-branch" ${fState.draft.ownBranch ? 'checked' : ''}> Create isolated git branch per run (opt-in; leave unchecked to work directly in the folder)</label>
        <div class="fac-insp-stats">
          <div><strong>${fState.draft.nodes.length}</strong><small>Agents</small></div>
          <div><strong>${fState.draft.edges.length}</strong><small>Connections</small></div>
          <div><strong>${fState.studioStorage.files.length}</strong><small>Storage files</small></div>
        </div>
        ${fState.draft.id ? `<button class="pill danger" type="button" data-act="del-factory" data-id="${esc(fState.draft.id)}">Delete this factory</button>` : '<p class="settings-note">Save this factory to initialize its persistent common storage folder.</p>'}
      </div>`;
    return;
  }

  if (fState.inspectorTab === 'storage') {
    if (!fState.draft.id) {
      body.innerHTML = `<div class="fac-insp-section"><p class="settings-note">Common storage is created as soon as you save this factory. Every run of this factory shares these files.</p><button class="send-button" type="button" data-act="save-factory">Save factory now ↗</button></div>`;
      return;
    }
    body.innerHTML = renderStoragePanelHtml({
      factoryId: fState.draft.id,
      runId: '',
      dir: fState.studioStorage.dir,
      files: fState.studioStorage.files,
      openFile: fState.studioOpenFile,
      context: 'studio',
    });
    return;
  }

  // Edge selected?
  if (fState.selectedEdgeId) {
    const edge = fState.draft.edges.find(e => e.id === fState.selectedEdgeId);
    if (edge) {
      const from = fState.draft.nodes.find(n => n.id === edge.from);
      const to = fState.draft.nodes.find(n => n.id === edge.to);
      body.innerHTML = `
        <div class="fac-insp-section">
          <div class="fac-pane-label">CONNECTION WIRE</div>
          <p class="fac-edge-summary"><b>${esc(from?.name || edge.from)}</b> → <b>${esc(to?.name || edge.to)}</b></p>
          <label class="fac-field"><span>HANDOFF LABEL</span><input type="text" id="fac-edge-label" value="${esc(edge.label || '')}" maxlength="60" placeholder="e.g. delegates API, reviews diff"></label>
          <button class="pill danger" type="button" data-act="remove-edge" data-edge="${esc(edge.id)}">Remove connection</button>
        </div>`;
      return;
    }
  }

  const node = fState.draft.nodes.find(n => n.id === fState.selectedNodeId);
  if (!node) {
    body.innerHTML = `<div class="fac-insp-section"><p class="settings-note">Select an agent on the canvas to configure its role, harness, model, and instructions — or drag a new agent from the left palette.</p></div>`;
    return;
  }

  const outgoing = fState.draft.edges.filter(e => e.from === node.id);
  const connectable = fState.draft.nodes.filter(n => n.id !== node.id && !outgoing.some(e => e.to === n.id));

  body.innerHTML = `
    <div class="fac-insp-section">
      <div class="fac-insp-agent-head">
        ${h.agentSvg(effectiveSpriteHarness(node.harness), 'open')}
        <div><strong>${esc(node.name)}</strong><small>${node.isOrchestrator ? 'Main Orchestrator (you chat with this agent)' : esc(node.role)}</small></div>
      </div>
      <label class="fac-field"><span>AGENT NAME</span><input type="text" data-node-field="name" value="${esc(node.name)}" maxlength="60"></label>
      <label class="fac-field"><span>ROLE</span><input type="text" data-node-field="role" value="${esc(node.role)}" maxlength="48" placeholder="e.g. Architect, Backend, Reviewer"></label>
      <label class="fac-check-row"><input type="checkbox" data-node-field="isOrchestrator" ${node.isOrchestrator ? 'checked' : ''}> Main Orchestrator (your single point of contact)</label>
      ${picksHtml('draft', node)}
      <label class="fac-field"><span>ROLE INSTRUCTIONS &amp; OWNERSHIP</span>
        <textarea data-node-field="instructions" rows="5" maxlength="8000" placeholder="What does this agent own? What should it read/write in common storage?">${esc(node.instructions || '')}</textarea>
      </label>

      <div class="fac-pane-label" style="margin-top:12px">DELEGATES / CONNECTS TO</div>
      <div class="fac-conn-list">
        ${outgoing.length ? outgoing.map(e => {
          const target = fState.draft.nodes.find(n => n.id === e.to);
          return `<div class="fac-conn-row"><span>→ <b>${esc(target?.name || e.to)}</b>${e.label ? ` <small>(${esc(e.label)})</small>` : ''}</span><button class="pill" type="button" data-act="remove-edge" data-edge="${esc(e.id)}">×</button></div>`;
        }).join('') : '<p class="settings-note">No outgoing connections yet.</p>'}
        ${connectable.length ? `<div class="fac-conn-add">
          <select id="fac-connect-target">${connectable.map(n => `<option value="${esc(n.id)}">${esc(n.name)} (${esc(n.role)})</option>`).join('')}</select>
          <button class="pill" type="button" data-act="connect-node">+ Connect</button>
        </div>` : ''}
      </div>

      ${fState.draft.nodes.length > 1 ? `<button class="pill danger" style="margin-top:14px" type="button" data-act="remove-node" data-node="${esc(node.id)}">Remove agent</button>` : ''}
    </div>`;
}

// --- Shared Common Storage Panel HTML (used in Studio & Run Mission Control) ----------------------------------------
function renderStoragePanelHtml({ factoryId, runId, dir, files, openFile, context }) {
  return `
    <div class="fac-storage-panel" data-storage-ctx="${context}" data-factory-id="${esc(factoryId)}" data-run-id="${esc(runId || '')}">
      <div class="fac-storage-bar">
        <button class="pill" type="button" data-act="storage-new" data-ctx="${context}">+ New note</button>
        <button class="pill" type="button" data-act="storage-upload" data-ctx="${context}" data-factory-id="${esc(factoryId)}" data-run-id="${esc(runId || '')}">Upload file</button>
      </div>
      ${dir ? `<div class="fac-storage-path" title="${esc(dir)}">Folder: <code>${esc(dir)}</code></div>` : ''}
      ${openFile ? `
        <div class="fac-file-editor">
          <div class="fac-file-ed-head">
            ${openFile.isNew
              ? `<input type="text" id="fac-file-path-${context}" class="fac-file-name-input" value="${esc(openFile.path)}" placeholder="e.g. SPEC.md or notes/api.md">`
              : `<strong>${esc(openFile.path)}</strong>`}
            <button class="pill" type="button" data-act="storage-close-file" data-ctx="${context}">Close</button>
          </div>
          ${openFile.editable
            ? `<textarea id="fac-file-content-${context}" class="fac-file-textarea" rows="10" placeholder="Write markdown, specs, or shared notes…">${esc(openFile.content || '')}</textarea>
               <div class="fac-file-ed-actions">
                 <button class="send-button" type="button" data-act="storage-save-file" data-ctx="${context}">Save to storage</button>
                 ${!openFile.isNew ? `<a class="pill" href="/api/factories/${enc(factoryId)}/storage/file?path=${enc(openFile.path)}${runId ? `&runId=${enc(runId)}` : ''}&download=1" download="${esc(openFile.path.split('/').pop())}" data-download data-filename="${esc(openFile.path.split('/').pop())}" data-size="${Number(openFile.size) || 0}">Download</a>` : ''}
                 ${!openFile.isNew ? `<button class="pill danger" type="button" data-act="storage-del-file" data-ctx="${context}" data-path="${esc(openFile.path)}">Delete</button>` : ''}
               </div>`
            : `${(() => {
                 const fname = openFile.path.split('/').pop();
                 const rawUrl = `/api/factories/${enc(factoryId)}/storage/file?path=${enc(openFile.path)}${runId ? `&runId=${enc(runId)}` : ''}&raw=1`;
                 const dlUrl = `/api/factories/${enc(factoryId)}/storage/file?path=${enc(openFile.path)}${runId ? `&runId=${enc(runId)}` : ''}&download=1`;
                 const mime = String(openFile.mime || '');
                 const preview = mime.startsWith('image/') ? `<div class="fac-file-preview"><img src="${rawUrl}" alt="${esc(fname)}"></div>`
                   : mime.startsWith('video/') ? `<div class="fac-file-preview"><video src="${rawUrl}" controls playsinline preload="metadata"></video></div>`
                   : mime.startsWith('audio/') ? `<div class="fac-file-preview"><audio src="${rawUrl}" controls></audio></div>`
                   : '';
                 return `${preview}<p class="settings-note">Binary file (${fmtSize(openFile.size)}).</p>
                   <div class="fac-file-ed-actions">
                     ${mime === 'application/pdf' ? `<button class="pill" type="button" data-open-file-viewer="${esc(rawUrl)}" data-download-url="${esc(dlUrl)}" data-filename="${esc(fname)}" data-size="${Number(openFile.size) || 0}">Preview PDF</button>` : ''}
                     <a class="send-button" href="${dlUrl}" download="${esc(fname)}" data-download data-filename="${esc(fname)}" data-size="${Number(openFile.size) || 0}">Download</a>
                     <button class="pill danger" type="button" data-act="storage-del-file" data-ctx="${context}" data-path="${esc(openFile.path)}">Delete</button>
                   </div>`;
               })()}`}
        </div>
      ` : ''}
      <div class="fac-file-list">
        ${files.length ? files.map(f => `
          <button class="fac-file-row ${openFile?.path === f.path ? 'active' : ''}" type="button" data-act="storage-open" data-ctx="${context}" data-path="${esc(f.path)}">
            <span class="fac-file-ico">${f.editable ? '▤' : '📎'}</span>
            <span class="fac-file-name">${esc(f.path)}</span>
            <small>${fmtSize(f.size)}</small>
          </button>`).join('') : '<p class="settings-note">No files in this storage folder yet.</p>'}
      </div>
    </div>`;
}

// --- RUN MISSION CONTROL VIEW (Orchestrator Chat + Live Squad + Common Storage + Activity) --------------------------
function cleanOrchUserMessage(text, runPrompt) {
  const s = String(text || '').trim();
  // Strip Shed's orchestrator system wrapper on the initial prompt so the user sees their own clean prompt!
  const marker = '## User Task\n\n';
  if (s.includes(marker) && s.startsWith('You are **')) {
    const after = s.slice(s.indexOf(marker) + marker.length);
    const tail = '\n\nStart by reviewing the project and common storage';
    const cut = after.indexOf(tail);
    return (cut >= 0 ? after.slice(0, cut) : after).trim() || runPrompt || s;
  }
  const followMark = '## Follow-up from User\n';
  if (s.includes(followMark) && s.startsWith('You are **')) {
    return s.slice(s.indexOf(followMark) + followMark.length).trim();
  }
  return s;
}

function renderRunView(silent = false) {
  const root = $('#factories-root');
  const detail = fState.runDetail;
  if (!root || !detail?.run) return;
  const run = detail.run;
  const orchInfo = detail.orchestrator || {};
  const orchAgent = (run.agents || []).find(a => a.isOrchestrator) || run.agents?.[0];
  const meta = RUN_STATUS_META[run.status] || RUN_STATUS_META.open;
  const orchMood = AGENT_STATUS_META[orchAgent?.liveState] || AGENT_STATUS_META.open;
  const isLive = ['running', 'asking', 'open'].includes(run.status);

  // Preserve composer text & scroll when refreshing silently
  const existingComposer = $('#fac-orch-input')?.value ?? '';
  const existingMode = $('#fac-orch-mode')?.value ?? 'build';
  const prevStream = $('#fac-orch-messages');
  const wasAtBottom = !prevStream || (prevStream.scrollHeight - prevStream.scrollTop - prevStream.clientHeight < 60);
  const prevScrollTop = prevStream?.scrollTop || 0;

  // Build orchestrator chat messages
  const rawMsgs = orchInfo.messages || [];
  let chatHtml = '';
  if (rawMsgs.length) {
    chatHtml = rawMsgs.map(m => {
      const text = m.role === 'user' ? cleanOrchUserMessage(m.text, run.prompt) : m.text;
      return `<div class="message ${esc(m.role)}">
        <div class="message-label"><span>${m.role === 'user' ? 'YOU' : `★ ${esc((orchAgent?.name || 'ORCHESTRATOR').toUpperCase())}`} ${m.at ? `· ${h.relative(m.at)}` : ''}</span></div>
        ${m.role === 'user' ? `<div class="message-body">${esc(text)}</div>` : `<div class="message-body md">${h.renderMarkdown(text)}</div>${facFileChips(text, run.id)}`}
      </div>`;
    }).join('');
  } else {
    chatHtml = `
      <div class="message user">
        <div class="message-label"><span>YOU · ${h.relative(run.createdAt)}</span></div>
        <div class="message-body">${esc(run.prompt)}</div>
      </div>
      ${orchInfo.task?.output ? `<div class="message assistant">
        <div class="message-label"><span>★ ${esc((orchAgent?.name || 'ORCHESTRATOR').toUpperCase())} · ${esc((orchInfo.task.status || '').toUpperCase())}</span></div>
        <div class="message-body md">${h.renderMarkdown(orchInfo.task.output)}</div>${facFileChips(orchInfo.task.output, run.id)}
      </div>` : ''}
      ${orchInfo.task?.error ? `<div class="message"><div class="message-label">DETAILS</div><div class="message-body">${esc(orchInfo.task.error)}</div></div>` : ''}`;
  }

  for (const p of fState.pendingOrchMsgs) {
    chatHtml += `<div class="message user"><div class="message-label"><span>YOU · sending…</span></div><div class="message-body">${esc(p.text)}</div></div>`;
  }

  if (orchAgent?.liveState === 'working' || orchAgent?.status === 'running') {
    chatHtml += `<div class="fac-orch-thinking">${h.agentSvg(effectiveSpriteHarness(orchAgent.harness), 'working')}<div><strong>${esc(orchAgent.name)} is working…</strong><small>${run.activeDelegations ? `Coordinating ${run.activeDelegations} active worker${run.activeDelegations === 1 ? '' : 's'}…` : 'Planning & updating shared storage…'}</small></div></div>`;
  } else if (orchAgent?.liveState === 'asking') {
    chatHtml += `<div class="fac-orch-asking">${h.agentSvg(effectiveSpriteHarness(orchAgent.harness), 'asking')}<div><strong>${esc(orchAgent.name)} needs your answer</strong><small>Its question is right below.</small></div></div>`;
  }

  // Side panel HTML
  const sideHtml = renderRunSidePanelHtml(detail);

  // If already rendered for this run, do targeted DOM updates so textarea focus & typing are NEVER interrupted!
  const orchHeadHtml = `${h.agentSvg(effectiveSpriteHarness(orchAgent?.harness), orchMood.mood)}
          <div class="fac-orch-id">
            <div><span class="fac-orch-tag">★ MAIN ORCHESTRATOR</span> <strong>${esc(orchAgent?.name || 'Orchestrator')}</strong></div>
            <small>${esc(harnessLabel(orchAgent?.harness || 'auto'))}${orchAgent?.model ? ` · ${esc(orchAgent.model)}` : ''} · ${esc(h.projectName(run.cwd))}${run.branch ? ` (${esc(run.branch)})` : ''}</small>
          </div>`;
  const orchHeadPrint = h.fingerprint(orchHeadHtml);
  if (root.dataset.mode === 'run' && root.dataset.runId === run.id) {
    const badgeEl = $('#fac-run-status-pill');
    if (badgeEl) { badgeEl.className = `fac-status-pill ${meta.cls}`; badgeEl.innerHTML = `<i></i>${meta.label}`; }
    const orchHeadEl = root.querySelector('.fac-orch-head');
    if (orchHeadEl && orchHeadEl.dataset.print !== orchHeadPrint) {
      orchHeadEl.innerHTML = orchHeadHtml;
      orchHeadEl.dataset.print = orchHeadPrint;
    }
    const stopBtn = $('#fac-run-stop-btn');
    if (stopBtn) stopBtn.classList.toggle('hidden', !isLive);
    const termBtn = $('#fac-orch-term-btn');
    if (termBtn) {
      termBtn.classList.toggle('hidden', !orchAgent?.sessionId);
      if (orchAgent?.sessionId) termBtn.dataset.session = orchAgent.sessionId;
    }
    const steerBtn = $('#fac-orch-steer');
    if (steerBtn) steerBtn.classList.toggle('hidden', !(orchAgent?.liveState === 'working' || orchAgent?.status === 'running'));
    const stream = $('#fac-orch-messages');
    const chatPrint = h.fingerprint(chatHtml);
    if (stream && stream.dataset.print !== chatPrint) {
      stream.innerHTML = chatHtml;
      stream.dataset.print = chatPrint;
      if (wasAtBottom) stream.scrollTop = stream.scrollHeight;
      else stream.scrollTop = prevScrollTop;
    }
    const sideBox = $('#fac-run-side-body');
    const sidePrint = h.fingerprint(sideHtml);
    // Avoid clobbering active inline storage editor, subagent control/settings editing, file search input, or open media previews!
    const hasUnsentAgentDraft = Boolean(fState.controlledAgentId && (fState.agentDrafts[fState.controlledAgentId] || '').trim());
    const watchingFilePreview = fState.runSideTab === 'files' && Boolean(sideBox?.querySelector('.file-preview:not(.hidden)') || document.activeElement?.closest('#fac-files-filter'));
    const editingInline = Boolean(document.activeElement?.closest('.fac-file-editor, .fac-worker-control')) || Boolean(fState.editingAgentId) || hasUnsentAgentDraft || watchingFilePreview;
    if (sideBox && (fState.forceSide || (!editingInline && sideBox.dataset.print !== sidePrint))) {
      sideBox.innerHTML = sideHtml;
      sideBox.dataset.print = sidePrint;
    }
    fState.forceSide = false;
    // Update side tab counters
    const sqTab = document.querySelector('[data-act="run-side-tab"][data-tab="squad"]');
    const flTab = document.querySelector('[data-act="run-side-tab"][data-tab="files"]');
    const stTab = document.querySelector('[data-act="run-side-tab"][data-tab="storage"]');
    const acTab = document.querySelector('[data-act="run-side-tab"][data-tab="activity"]');
    if (sqTab) sqTab.textContent = `Squad (${(run.agents || []).length})`;
    if (flTab) flTab.textContent = `Files (${fState.runFiles.runId === run.id ? fState.runFiles.list.length : 0})`;
    if (stTab) stTab.textContent = `Storage (${(detail.storage?.run?.files?.length || 0) + (detail.storage?.shared?.files?.length || 0)})`;
    if (acTab) acTab.textContent = `Activity (${(run.delegations?.length || 0) + (run.logs?.length || 0)})`;
    return;
  }

  root.dataset.mode = 'run';
  root.dataset.runId = run.id;
  root.dataset.homePrint = '';
  root.innerHTML = `
    <div class="fac-run-bar">
      <button class="pill" type="button" data-act="back-home" aria-label="Back to factories">←<span class="fac-back-text"> Factories</span></button>
      <div class="fac-run-bar-title">
        <strong>⬡ ${esc(run.factoryName)}</strong>
        <span>${esc(run.title)}</span>
      </div>
      <span class="fac-status-pill ${meta.cls}" id="fac-run-status-pill"><i></i>${meta.label}</span>
      <div class="fac-run-bar-actions">
        <button class="pill ${orchAgent?.sessionId ? '' : 'hidden'}" id="fac-orch-term-btn" type="button" data-act="inspect-agent" data-session="${esc(orchAgent?.sessionId || '')}">Orchestrator drawer ↗</button>
        <button class="pill" type="button" data-act="launch-factory" data-id="${esc(run.factoryId)}">Run again</button>
        <button class="pill danger ${isLive ? '' : 'hidden'}" id="fac-run-stop-btn" type="button" data-act="stop-run" data-run="${esc(run.id)}">Stop factory</button>
      </div>
    </div>

    <div class="fac-mission-grid ${fState.phoneChat ? 'show-chat' : ''}">
      <section class="fac-orch-pane" aria-label="Orchestrator conversation">
        <div class="fac-orch-head" data-print="${orchHeadPrint}">
          ${orchHeadHtml}
        </div>
        <div class="fac-orch-messages" id="fac-orch-messages" data-print="${h.fingerprint(chatHtml)}">${chatHtml}</div>
        <section class="ask-card hidden" id="fac-ask" aria-label="The orchestrator's question" aria-live="polite"></section>
        <form class="fac-orch-composer" id="fac-orch-form">
          <textarea id="fac-orch-input" rows="2" placeholder="Talk to ${esc(orchAgent?.name || 'the Orchestrator')}… (it coordinates the whole factory for you)">${esc(existingComposer)}</textarea>
          <div class="fac-orch-actions">
            <select id="fac-orch-mode" aria-label="Interaction mode">
              <option value="build" ${existingMode === 'build' ? 'selected' : ''}>Build</option>
              <option value="plan" ${existingMode === 'plan' ? 'selected' : ''}>Plan first</option>
            </select>
            <span class="composer-hint">Enter to send · Shift+Enter for new line</span>
            <button class="pill ${orchAgent?.liveState === 'working' || orchAgent?.status === 'running' ? '' : 'hidden'}" id="fac-orch-steer" type="button" data-act="steer-orch" title="Interrupt and steer the orchestrator now">Steer ↯</button>
            <button class="send-button" id="fac-orch-send" type="submit">Send to Lead ↗</button>
          </div>
        </form>
      </section>

      <aside class="fac-side-pane">
        <div class="fac-insp-tabs" role="tablist">
          <button type="button" class="fac-chat-tab" data-act="run-chat-tab">Chat</button>
          <button type="button" class="${fState.runSideTab === 'squad' ? 'active' : ''}" data-act="run-side-tab" data-tab="squad">Squad (${(run.agents || []).length})</button>
          <button type="button" class="${fState.runSideTab === 'files' ? 'active' : ''}" data-act="run-side-tab" data-tab="files">Files (${fState.runFiles.runId === run.id ? fState.runFiles.list.length : 0})</button>
          <button type="button" class="${fState.runSideTab === 'storage' ? 'active' : ''}" data-act="run-side-tab" data-tab="storage">Storage (${(detail.storage?.run?.files?.length || 0) + (detail.storage?.shared?.files?.length || 0)})</button>
          <button type="button" class="${fState.runSideTab === 'activity' ? 'active' : ''}" data-act="run-side-tab" data-tab="activity">Activity (${(run.delegations?.length || 0) + (run.logs?.length || 0)})</button>
        </div>
        <div class="fac-side-body" id="fac-run-side-body" data-print="${h.fingerprint(sideHtml)}">${sideHtml}</div>
      </aside>
    </div>`;

  const stream = $('#fac-orch-messages');
  if (stream && !silent) stream.scrollTop = stream.scrollHeight;
  $('#fac-orch-form')?.addEventListener('submit', e => { e.preventDefault(); sendOrchMessage(false); });
  mountLeadQuestion();
}
// The lead's question is answered right here; other agents' questions open with their chat.
let leadCard = null;
function mountLeadQuestion() {
  const box = $('#fac-ask');
  if (!box) return;
  leadCard?.stop();
  leadCard = h.createAskCard(box, {
    api:h.api, escapeHtml:h.escapeHtml, showFeedback:h.showFeedback, followUp:h.sendAfterNo,
    target:() => {
      const lead = fState.runDetail?.run?.agents?.find(a => a.isOrchestrator);
      if (!box.offsetParent && !box.classList.contains('hidden') || !lead?.sessionId || lead.liveState !== 'asking') return null;
      return { key:lead.sessionId, url:`/api/sessions/${encodeURIComponent(lead.sessionId)}/terminal`, name:lead.name, sessionId:lead.sessionId };
    },
    onChange:open => box.closest('.fac-orch-pane')?.classList.toggle('is-asking', open),
  });
}

function renderFacFilesRowsHtml(runId) {
  const rf = fState.runFiles, list = rf.runId === runId ? rf.list : [];
  const q = (rf.query || '').trim().toLowerCase();
  const matches = list.map((f, i) => [f, i]).filter(([f]) => !q || f.path.toLowerCase().includes(q));
  const shown = rf.all || q ? matches : matches.slice(0, 60);
  if (!shown.length) return '<div class="files-empty">No file matches that.</div>';
  return shown.map(([f, i]) => {
    const name = facFileBase(f.path);
    const dirPart = f.path.includes('/') ? `${f.path.slice(0, f.path.lastIndexOf('/'))} · ` : '';
    return `<div class="file-row" data-fac-file-index="${i}"><button class="file-main" type="button" data-act="fac-file-preview" data-idx="${i}"><span class="file-icon ${esc(f.kind)}">${fileIcon(f.kind)}</span><span class="file-name"><b>${esc(name)}</b><small>${esc(dirPart)}${fmtSize(f.size)} · ${h.relative(f.modifiedAt)}</small></span></button><a class="file-download" href="${facFileUrl(runId, f.path, true)}" download="${esc(name)}" data-download data-filename="${esc(name)}" data-size="${f.size}" aria-label="Download ${esc(f.path)}">Download</a><div class="file-preview hidden"></div></div>`;
  }).join('') + (shown.length < matches.length ? `<button class="pill files-more" type="button" data-act="fac-files-more">Show all ${matches.length} files</button>` : '');
}

function renderRunSidePanelHtml(detail) {
  const run = detail.run;
  if (fState.runSideTab === 'files') {
    const rf = fState.runFiles;
    if (rf.runId !== run.id || !rf.loaded) return '<div class="files-empty" style="padding:18px">Looking for files in this project…</div>';
    if (!rf.list.length) {
      return `<div class="fac-files-panel"><div class="fac-storage-bar"><button class="pill" type="button" data-act="fac-files-refresh">Refresh</button></div><div class="files-empty">No videos, images, PDFs or other shareable files in <b>${esc(rf.root || h.projectName(run.cwd))}</b> yet.</div></div>`;
    }
    return `<div class="fac-files-panel">
      <div class="fac-files-top">
        <div class="files-head" style="margin:0">${rf.list.length} file${rf.list.length === 1 ? '' : 's'} in <b>${esc(rf.root || h.projectName(run.cwd))}</b>, newest first${rf.total > rf.list.length ? ` (the ${rf.list.length} newest of ${rf.total})` : ''}</div>
        <button class="pill" type="button" data-act="fac-files-refresh">Refresh</button>
      </div>
      ${rf.list.length > 60 ? `<input class="files-filter" id="fac-files-filter" type="search" value="${esc(rf.query || '')}" placeholder="Find a file by name or folder…" autocomplete="off">` : ''}
      <div id="fac-files-list">${renderFacFilesRowsHtml(run.id)}</div>
    </div>`;
  }
  if (fState.runSideTab === 'storage') {
    const scope = fState.runStorageScope;
    const activeSt = scope === 'shared' ? (detail.storage?.shared || { dir: run.storageDir, files: [] }) : (detail.storage?.run || { dir: run.runStorageDir, files: [] });
    return `
      <div class="fac-scope-switch">
        <button class="pill ${scope === 'run' ? 'active' : ''}" type="button" data-act="storage-scope" data-scope="run">Run storage (${detail.storage?.run?.files?.length || 0})</button>
        <button class="pill ${scope === 'shared' ? 'active' : ''}" type="button" data-act="storage-scope" data-scope="shared">Factory shared (${detail.storage?.shared?.files?.length || 0})</button>
      </div>
      ${renderStoragePanelHtml({
        factoryId: run.factoryId,
        runId: scope === 'run' ? run.id : '',
        dir: activeSt.dir,
        files: activeSt.files,
        openFile: fState.runOpenFile && fState.runOpenFile.scope === scope ? fState.runOpenFile : null,
        context: 'run',
      })}`;
  }

  if (fState.runSideTab === 'activity') {
    const items = [
      ...(run.delegations || []).map(d => ({ kind: 'del', at: d.createdAt, data: d })),
      ...(run.logs || []).map(l => ({ kind: 'log', at: l.at, data: l })),
    ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
    if (!items.length) return '<p class="settings-note" style="padding:14px">No delegations or logs recorded yet.</p>';
    return `<div class="fac-activity-feed">${items.map(item => {
      if (item.kind === 'log') {
        const l = item.data;
        return `<div class="fac-feed-item log"><div class="fac-feed-top"><strong>${esc(l.fromName)}</strong><span>${h.relative(l.at)}</span></div><p>${esc(l.text)}</p></div>`;
      }
      const d = item.data;
      return `<div class="fac-feed-item del ${esc(d.status)}">
        <div class="fac-feed-top"><strong>${esc(d.fromName)} → ${esc(d.toName)}</strong><span class="badge ${esc(d.status)}">${esc(d.status)}</span><span>${h.relative(d.createdAt)}</span></div>
        <p class="fac-feed-msg">${esc(d.message)}</p>
        ${d.reply ? `<details class="fac-feed-reply"><summary>Reply (${d.reply.length} chars)</summary><pre>${esc(d.reply.slice(0, 4000))}</pre></details>` : ''}
        ${d.error ? `<div class="mesh-bad">${esc(d.error)}</div>` : ''}
      </div>`;
    }).join('')}</div>`;
  }

  // Default: Squad tab — live monitor + direct per-subagent control
  const activeDels = new Map();
  for (const d of run.delegations || []) {
    if (d.status === 'running' && !activeDels.has(d.toNodeId)) activeDels.set(d.toNodeId, d);
  }
  return `
    <div class="fac-squad-list">
      ${(run.agents || []).map(a => {
        const m = AGENT_STATUS_META[a.liveState] || AGENT_STATUS_META.standby;
        const standby = a.liveState === 'standby' && a.status === 'standby';
        const isWorking = a.liveState === 'working' || a.status === 'running' || a.liveState === 'asking';
        const activeDel = activeDels.get(a.nodeId);
        const isControlled = fState.controlledAgentId === a.nodeId;
        const isEditing = fState.editingAgentId === a.nodeId;
        return `<div class="fac-worker-card ${a.isOrchestrator ? 'is-orch' : ''} ${standby ? 'is-standby' : m.mood} ${isControlled ? 'is-controlled' : ''}" data-worker-card="${esc(a.nodeId)}">
          <div class="fac-worker-head">
            <span class="fac-worker-sprite">${h.agentSvg(effectiveSpriteHarness(a.harness), standby ? 'open' : m.mood)}</span>
            <div class="fac-worker-info">
              <div class="fac-worker-name">${a.isOrchestrator ? '<span class="fac-orch-tag">★ LEAD</span> ' : ''}<strong>${esc(a.name)}</strong></div>
              <small>${esc(a.role)} · ${esc(harnessLabel(a.harness))}${a.model ? ` · ${esc(a.model)}` : ''}${a.device ? ` · on ${esc(a.device)}` : ''}${a.skipPermissions || skipByDefault(a.harness) ? ' · ⚡ skip' : ''}</small>
            </div>
            <span class="fac-status-pill ${standby ? 'standby' : m.mood}"><i></i>${esc(m.label)}</span>
          </div>
          ${activeDel ? `<div class="fac-worker-task">↳ ${esc(activeDel.message.slice(0, 160))}</div>` : a.output ? `<div class="fac-worker-out">${esc(a.output.replace(/\s+/g, ' ').slice(0, 180))}</div>` : ''}
          ${a.error ? `<div class="fac-worker-err">${esc(a.error.slice(0, 160))}</div>` : ''}
          ${a.quickActions?.length ? `<div class="fac-quick-actions">${a.quickActions.map((qa, qi) => `<button class="fac-quick-chip" type="button" data-act="quick-agent" data-node="${esc(a.nodeId)}" data-qidx="${qi}" title="${esc(qa.prompt)}">▶ ${esc(qa.label)}</button>`).join('')}</div>` : ''}
          <div class="fac-worker-actions">
            <small>${a.delegationCount ? `${a.delegationCount} task${a.delegationCount === 1 ? '' : 's'}` : standby ? 'Standby' : 'Active'}</small>
            <button class="pill ${isControlled ? 'active' : ''}" type="button" data-act="toggle-control" data-node="${esc(a.nodeId)}">${isControlled ? 'Close' : 'Message ▾'}</button>
            <button class="pill ${isEditing ? 'active' : ''}" type="button" data-act="toggle-edit-agent" data-node="${esc(a.nodeId)}" title="Device, harness, model, permissions and instructions">${isEditing ? 'Close setup' : '⚙ Setup ▾'}</button>
            ${isWorking ? `<button class="pill danger" type="button" data-act="stop-agent" data-node="${esc(a.nodeId)}" title="Stop only ${esc(a.name)}">Stop</button>` : ''}
            ${a.sessionId ? `<button class="pill" type="button" data-act="inspect-agent" data-session="${esc(a.sessionId)}">Inspect ↗</button>` : a.device && a.remoteSessionId ? `<button class="pill" type="button" data-act="inspect-remote" data-device="${esc(a.device)}" data-session="${esc(a.remoteSessionId)}">Inspect ↗</button>` : ''}
            ${a.liveState === 'asking' && a.sessionId ? `<button class="send-button" type="button" data-act="inspect-agent" data-session="${esc(a.sessionId)}">Answer ↗</button>` : ''}
          </div>
          ${isControlled ? `
            <div class="fac-worker-control">
              <textarea id="fac-agent-msg-${esc(a.nodeId)}" data-agent-draft="${esc(a.nodeId)}" rows="2" placeholder="Give ${esc(a.name)} a direct instruction…">${esc(fState.agentDrafts[a.nodeId] || '')}</textarea>
              <div class="fac-worker-control-row">
                ${isWorking ? `<button class="pill" type="button" data-act="direct-agent" data-node="${esc(a.nodeId)}" data-steer="1" title="Interrupt and redirect ${esc(a.name)}">Steer ↯</button>` : ''}
                <button class="send-button" type="button" data-act="direct-agent" data-node="${esc(a.nodeId)}">Send to ${esc(a.name)} ↗</button>
              </div>
            </div>
          ` : ''}
          ${isEditing ? `
            <div class="fac-worker-edit">
              ${picksHtml('run', { ...a, id: a.nodeId, harness: a.setup.harness, model: a.setup.model })}
              <label class="fac-field"><span>INSTRUCTIONS</span>
                <textarea data-instr-draft="${esc(a.nodeId)}" rows="4">${esc(fState.instrDrafts[a.nodeId] ?? a.instructions ?? '')}</textarea>
              </label>
              <div class="fac-worker-control-row">
                <button class="pill" type="button" data-act="save-agent-config" data-node="${esc(a.nodeId)}">Save instructions</button>
              </div>
            </div>
          ` : ''}
        </div>`;
      }).join('')}
    </div>`;
}

// --- DRAG AND DROP & POINTER INTERACTIONS (STUDIO) ------------------------------------------------------------------
function onPaletteDragStart(e) {
  const item = e.target.closest('.fac-palette-item');
  if (!item) return;
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('text/plain', item.dataset.preset || 'custom');
}

function onCanvasDragOver(e) {
  if (!e.target.closest('#fac-canvas')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  $('#fac-canvas')?.classList.add('is-drop-target');
}

function onCanvasDragLeave(e) {
  const canvas = $('#fac-canvas');
  if (canvas && !canvas.contains(e.relatedTarget)) canvas.classList.remove('is-drop-target');
}

function onCanvasDrop(e) {
  const canvas = $('#fac-canvas');
  if (!canvas || !e.target.closest('#fac-canvas')) return;
  e.preventDefault();
  canvas.classList.remove('is-drop-target');
  const presetKey = e.dataTransfer.getData('text/plain') || 'custom';
  const rect = canvas.getBoundingClientRect();
  const x = snap(Math.max(12, Math.min(CANVAS_W - NODE_W - 12, e.clientX - rect.left - NODE_W / 2)));
  const y = snap(Math.max(12, Math.min(CANVAS_H - NODE_H - 12, e.clientY - rect.top - NODE_H / 2)));
  addPresetNode(presetKey, x, y);
}

function snap(v) { return Math.round(v / GRID) * GRID; }

function addPresetNode(presetKey, x = null, y = null) {
  if (!fState.draft) return;
  if (fState.draft.nodes.length >= 16) { h.showFeedback('A factory can hold up to 16 agents.'); return; }
  const preset = fState.presets.find(p => p.key === presetKey) || { role: 'Specialist', name: 'Custom Agent', instructions: '', defaultHarness: 'auto', isOrchestrator: false };
  const hasOrch = fState.draft.nodes.some(n => n.isOrchestrator);
  const count = fState.draft.nodes.filter(n => n.role.toLowerCase() === preset.role.toLowerCase()).length;
  const idx = fState.draft.nodes.length;
  const posX = x ?? snap(48 + (idx % 3) * 264);
  const posY = y ?? snap(idx === 0 ? 48 : 204 + Math.floor((idx - 1) / 3) * 156);
  const id = `n-${Math.random().toString(36).slice(2, 8)}`;
  const isOrch = !hasOrch || (preset.isOrchestrator && !hasOrch);
  const node = {
    id,
    name: count ? `${preset.name} ${count + 1}` : preset.name,
    role: preset.role,
    harness: pickReadyHarness(preset.defaultHarness),
    model: '',
    instructions: preset.instructions || '',
    isOrchestrator: isOrch,
    device: '',
    skipPermissions: Boolean(fState.draft.nodes.length && fState.draft.nodes.every(n => n.skipPermissions)),
    x: posX,
    y: posY,
  };
  fState.draft.nodes.push(node);
  // Auto-connect from Orchestrator to newly dropped worker for instant usability
  const orch = fState.draft.nodes.find(n => n.isOrchestrator && n.id !== id);
  if (orch && !isOrch) {
    fState.draft.edges.push({ id: `e-${Math.random().toString(36).slice(2, 8)}`, from: orch.id, to: id, label: '' });
  }
  fState.selectedNodeId = id;
  fState.selectedEdgeId = null;
  if (fState.inspectorTab !== 'agent') { fState.inspectorTab = 'team'; fState.openAgentId = id; }
  markDirty();
  renderCanvasNodes();
  renderCanvasWires();
  renderStudioInspector();
}

function onCanvasPointerDown(e) {
  if (fState.mode !== 'studio' || !fState.draft) return;
  const canvas = $('#fac-canvas');
  if (!canvas || !canvas.contains(e.target)) return;

  // Clicking wire edge?
  const wireG = e.target.closest('.fac-wire-g');
  if (wireG) {
    fState.selectedEdgeId = wireG.dataset.edgeId;
    fState.selectedNodeId = null;
    fState.inspectorTab = 'agent';
    renderCanvasNodes();
    renderCanvasWires();
    renderStudioInspector();
    return;
  }

  // Dragging out of a port to create a connection wire?
  const portOut = e.target.closest('[data-port-out]');
  if (portOut) {
    e.preventDefault();
    const fromId = portOut.dataset.portOut;
    const rect = canvas.getBoundingClientRect();
    fState.wireState = { fromId, x: e.clientX - rect.left, y: e.clientY - rect.top };
    canvas.classList.add('is-wiring');
    updatePreviewWire();
    return;
  }

  // Clicking delete button inside node — let click handler handle it
  if (e.target.closest('[data-act="remove-node"]')) return;

  // Dragging a node card
  const nodeEl = e.target.closest('.fac-node');
  if (nodeEl) {
    const id = nodeEl.dataset.nodeId;
    const node = fState.draft.nodes.find(n => n.id === id);
    if (!node) return;
    fState.selectedNodeId = id;
    fState.selectedEdgeId = null;
    if (fState.inspectorTab !== 'agent') fState.inspectorTab = 'agent';
    const rect = canvas.getBoundingClientRect();
    fState.dragState = {
      nodeId: id,
      offsetX: (e.clientX - rect.left) - node.x,
      offsetY: (e.clientY - rect.top) - node.y,
      moved: false,
    };
    document.querySelectorAll('.fac-node').forEach(el => el.classList.toggle('is-selected', el.dataset.nodeId === id));
    renderCanvasWires();
    renderStudioInspector();
    return;
  }

  // Clicked empty canvas background
  if (e.target === canvas || e.target.id === 'fac-wires') {
    fState.selectedNodeId = null;
    fState.selectedEdgeId = null;
    renderCanvasNodes();
    renderCanvasWires();
    renderStudioInspector();
  }
}

function onWindowPointerMove(e) {
  if (!fState.dragState && !fState.wireState) return;
  const canvas = $('#fac-canvas');
  if (!canvas || !fState.draft) return;
  const rect = canvas.getBoundingClientRect();

  if (fState.wireState) {
    fState.wireState.x = Math.max(0, Math.min(CANVAS_W, e.clientX - rect.left));
    fState.wireState.y = Math.max(0, Math.min(CANVAS_H, e.clientY - rect.top));
    updatePreviewWire();
    return;
  }

  if (fState.dragState) {
    const node = fState.draft.nodes.find(n => n.id === fState.dragState.nodeId);
    if (!node) return;
    const nx = snap(Math.max(12, Math.min(CANVAS_W - NODE_W - 12, (e.clientX - rect.left) - fState.dragState.offsetX)));
    const ny = snap(Math.max(12, Math.min(CANVAS_H - NODE_H - 12, (e.clientY - rect.top) - fState.dragState.offsetY)));
    if (nx !== node.x || ny !== node.y) {
      node.x = nx;
      node.y = ny;
      fState.dragState.moved = true;
      const el = document.querySelector(`.fac-node[data-node-id="${CSS.escape(node.id)}"]`);
      if (el) { el.style.left = `${nx}px`; el.style.top = `${ny}px`; }
      renderCanvasWires();
    }
  }
}

function onWindowPointerUp(e) {
  if (fState.wireState) {
    const { fromId } = fState.wireState;
    fState.wireState = null;
    $('#fac-canvas')?.classList.remove('is-wiring');
    $('#fac-wire-preview')?.classList.add('hidden');
    const targetNode = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.fac-node');
    const toId = targetNode?.dataset?.nodeId;
    if (toId && toId !== fromId && fState.draft) {
      if (!fState.draft.edges.some(ed => ed.from === fromId && ed.to === toId)) {
        const edge = { id: `e-${Math.random().toString(36).slice(2, 8)}`, from: fromId, to: toId, label: '' };
        fState.draft.edges.push(edge);
        fState.selectedEdgeId = edge.id;
        fState.selectedNodeId = null;
        markDirty();
        renderCanvasNodes();
        renderCanvasWires();
        renderStudioInspector();
      }
    }
  }
  if (fState.dragState) {
    if (fState.dragState.moved) markDirty();
    fState.dragState = null;
  }
}

function updatePreviewWire() {
  const pathEl = $('#fac-wire-preview');
  if (!pathEl || !fState.wireState || !fState.draft) return;
  const from = fState.draft.nodes.find(n => n.id === fState.wireState.fromId);
  if (!from) return;
  pathEl.setAttribute('d', bezierPath(from.x + NODE_W / 2, from.y + NODE_H, fState.wireState.x, fState.wireState.y));
  pathEl.classList.remove('hidden');
}

function autoLayoutDraft() {
  if (!fState.draft?.nodes?.length) return;
  const orch = fState.draft.nodes.find(n => n.isOrchestrator) || fState.draft.nodes[0];
  const workers = fState.draft.nodes.filter(n => n.id !== orch.id);
  orch.x = snap((CANVAS_W - NODE_W) / 2);
  orch.y = 36;
  const cols = Math.min(3, Math.max(1, workers.length));
  const gapX = 36;
  workers.forEach((w, i) => {
    const row = Math.floor(i / cols);
    const inRow = Math.min(cols, workers.length - row * cols);
    const col = i % cols;
    const totalW = inRow * NODE_W + (inRow - 1) * gapX;
    const startX = (CANVAS_W - totalW) / 2;
    w.x = snap(Math.max(12, startX + col * (NODE_W + gapX)));
    w.y = snap(204 + row * 156);
  });
  markDirty();
  renderCanvasNodes();
  renderCanvasWires();
}

// The lead runs on this Mac, so an agent that becomes the lead moves back here.
function applyLeadHome(node) {
  node.device = '';
  const avail = h.getAvailableHarnesses();
  if (avail.length && !avail.includes(node.harness)) { node.harness = avail[0]; node.model = h.getDefaultModel?.(avail[0]) || ''; }
}

function markDirty() {
  if (!fState.draft) return;
  fState.draft.dirty = true;
  $('#fac-dirty-tag')?.classList.remove('hidden');
}

// --- API ACTIONS (SAVE, LAUNCH, MESSAGE, STORAGE) -------------------------------------------------------------------
async function saveDraft() {
  if (!fState.draft) return null;
  const payload = {
    name: fState.draft.name,
    description: fState.draft.description,
    defaultCwd: fState.draft.defaultCwd || '',
    ownBranch: Boolean(fState.draft.ownBranch),
    nodes: fState.draft.nodes,
    edges: fState.draft.edges,
  };
  const data = fState.draft.id
    ? await h.api(`/api/factories/${enc(fState.draft.id)}`, { method: 'PUT', body: JSON.stringify(payload) })
    : await h.api('/api/factories', { method: 'POST', body: JSON.stringify(payload) });
  const saved = data.factory;
  fState.draft.id = saved.id;
  fState.draft.nodes = structuredClone(saved.nodes);
  fState.draft.edges = structuredClone(saved.edges);
  fState.draft.dirty = false;
  $('#fac-dirty-tag')?.classList.add('hidden');
  const idx = fState.factories.findIndex(f => f.id === saved.id);
  if (idx >= 0) fState.factories[idx] = saved;
  else fState.factories.unshift(saved);
  await loadStudioStorage(saved.id);
  h.showFeedback(`Saved factory "${saved.name}".`);
  return saved;
}

function openLaunchDialog(factoryId) {
  const fac = fState.factories.find(f => f.id === factoryId);
  if (!fac) return;
  fState.launchFactoryId = fac.id;
  $('#factory-run-title').textContent = `Run "${fac.name}"`;
  $('#factory-run-lead').textContent = fac.description || 'Give this team a task and a project folder.';
  const lead = (fac.nodes || []).find(n => n.isOrchestrator);
  fState.launchNodes = structuredClone([lead, ...(fac.nodes || []).filter(n => n !== lead)].filter(Boolean)).map(n => ({ ...n, harness: resolvedNodeHarness(n) }));
  renderLaunchTeam(); loadDevices();
  // Mirror project options from Command Center, plus factory's pinned defaultCwd if configured
  const projSrc = $('#project-select');
  const projDst = $('#factory-run-project');
  if (projSrc && projDst) {
    projDst.innerHTML = projSrc.innerHTML;
    if (fac.defaultCwd) {
      if (![...projDst.options].some(o => o.value === fac.defaultCwd)) {
        const opt = document.createElement('option');
        opt.value = fac.defaultCwd;
        opt.textContent = `★ ${h.projectName(fac.defaultCwd)} (factory default)`;
        projDst.insertBefore(opt, projDst.options[0] || null);
      }
      projDst.value = fac.defaultCwd;
    }
  }
  $('#factory-run-new-ws-wrap')?.classList.add('hidden');
  $('#factory-run-new-ws').value = '';
  $('#factory-run-prompt').value = '';
  $('#factory-run-remember').checked = true;
  $('#factory-run-prewarm').checked = false;
  $('#factory-run-dialog').showModal();
  setTimeout(() => $('#factory-run-prompt')?.focus(), 40);
}

async function onLaunchSubmit(e) {
  e.preventDefault();
  return launchFromDialog(false);
}

async function launchFromDialog(standby = false) {
  const facId = fState.launchFactoryId;
  const prompt = $('#factory-run-prompt').value.trim();
  if (!prompt && !standby) { h.showFeedback('Describe what this factory should work on (or open it without a task).'); return; }
  const btn = standby ? $('#factory-run-standby') : $('#factory-run-submit');
  btn.disabled = true;
  try {
    const selectedProject = $('#factory-run-project').value;
    const data = await h.api(`/api/factories/${enc(facId)}/run`, {
      method: 'POST',
      body: JSON.stringify({
        prompt,
        standby,
        cwd: selectedProject === '__new__' ? '' : selectedProject,
        newWorkspace: selectedProject === '__new__' ? $('#factory-run-new-ws').value.trim() : '',
        agents: Object.fromEntries(fState.launchNodes.map(n => [n.id, { device: n.device || '', harness: n.harness, model: n.model || '', skipPermissions: Boolean(n.skipPermissions) }])),
        saveAgents: $('#factory-run-remember').checked,
        startAllWorkers: standby ? false : $('#factory-run-prewarm').checked,
      }),
      timeout: 30000,
    });
    $('#factory-run-dialog').close();
    enterRun(data.run.id);
    await loadRunDetail(data.run.id, false);
  } catch (err) {
    h.showFeedback(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function sendOrchMessage(steer = false) {
  const runId = fState.activeRunId;
  const input = $('#fac-orch-input');
  const text = input?.value?.trim() || '';
  if (!runId || !text || fState.sendingOrch) return;
  fState.sendingOrch = true;
  const btn = $('#fac-orch-send');
  if (btn) btn.disabled = true;
  try {
    const mode = $('#fac-orch-mode')?.value || 'build';
    fState.pendingOrchMsgs.push({ text, at: Date.now() });
    input.value = '';
    renderRunView(true);
    const resp = await h.api(`/api/factory-runs/${enc(runId)}/message`, {
      method: 'POST',
      body: JSON.stringify({ prompt: text, mode, steer }),
      timeout: 45000,
    });
    if (resp.queued) h.showFeedback('Queued for the Orchestrator — will deliver automatically when this turn finishes.');
    await loadRunDetail(runId, false);
  } catch (err) {
    fState.pendingOrchMsgs.pop();
    if (input) input.value = text;
    h.showFeedback(err.message);
  } finally {
    fState.sendingOrch = false;
    if (btn) btn.disabled = false;
  }
}

async function openStorageFile(ctx, relPath) {
  const factoryId = ctx === 'studio' ? fState.draft?.id : fState.runDetail?.run?.factoryId;
  const runId = ctx === 'run' && fState.runStorageScope === 'run' ? fState.runDetail?.run?.id : '';
  if (!factoryId) return;
  try {
    const { file } = await h.api(`/api/factories/${enc(factoryId)}/storage/file?path=${enc(relPath)}${runId ? `&runId=${enc(runId)}` : ''}`);
    const opened = { ...file, scope: fState.runStorageScope, isNew: false };
    if (ctx === 'studio') { fState.studioOpenFile = opened; renderStudioInspector(); }
    else { fState.runOpenFile = opened; fState.forceSide = true; renderRunView(true); }
  } catch (err) { h.showFeedback(err.message); }
}

async function saveStorageFile(ctx) {
  const factoryId = ctx === 'studio' ? fState.draft?.id : fState.runDetail?.run?.factoryId;
  const runId = ctx === 'run' && fState.runStorageScope === 'run' ? fState.runDetail?.run?.id : '';
  const open = ctx === 'studio' ? fState.studioOpenFile : fState.runOpenFile;
  if (!factoryId || !open) return;
  const filePath = open.isNew ? ($(`#fac-file-path-${ctx}`)?.value?.trim() || '') : open.path;
  const content = $(`#fac-file-content-${ctx}`)?.value ?? '';
  if (!filePath) { h.showFeedback('Enter a file name first (e.g. NOTES.md).'); return; }
  try {
    const { file } = await h.api(`/api/factories/${enc(factoryId)}/storage/file`, {
      method: 'POST',
      body: JSON.stringify({ path: filePath, content, runId }),
    });
    h.showFeedback(`Saved ${file.path} to common storage.`);
    if (ctx === 'studio') {
      fState.studioOpenFile = { ...file, content, isNew: false };
      await loadStudioStorage(factoryId);
    } else {
      fState.runOpenFile = { ...file, content, scope: fState.runStorageScope, isNew: false };
      fState.runDetailV = '';
      fState.forceSide = true;
      await loadRunDetail(fState.activeRunId, false);
    }
  } catch (err) { h.showFeedback(err.message); }
}

async function deleteStorageFile(ctx, relPath) {
  if (!confirm(`Delete "${relPath}" from common storage?`)) return;
  const factoryId = ctx === 'studio' ? fState.draft?.id : fState.runDetail?.run?.factoryId;
  const runId = ctx === 'run' && fState.runStorageScope === 'run' ? fState.runDetail?.run?.id : '';
  if (!factoryId) return;
  try {
    await h.api(`/api/factories/${enc(factoryId)}/storage/file?path=${enc(relPath)}${runId ? `&runId=${enc(runId)}` : ''}`, { method: 'DELETE' });
    h.showFeedback(`Deleted ${relPath}.`);
    if (ctx === 'studio') { fState.studioOpenFile = null; await loadStudioStorage(factoryId); }
    else { fState.runOpenFile = null; fState.runDetailV = ''; fState.forceSide = true; await loadRunDetail(fState.activeRunId, false); }
  } catch (err) { h.showFeedback(err.message); }
}

async function onStorageUploadPicked(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file || !fState.uploadTarget) return;
  const { factoryId, runId, ctx } = fState.uploadTarget;
  try {
    const res = await fetch(`/api/factories/${enc(factoryId)}/storage/upload${runId ? `?runId=${enc(runId)}` : ''}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-File-Name': encodeURIComponent(file.name) },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Upload failed.');
    h.showFeedback(`Uploaded ${data.file.path} to common storage.`);
    if (ctx === 'studio') await loadStudioStorage(factoryId);
    else { fState.runDetailV = ''; fState.forceSide = true; await loadRunDetail(fState.activeRunId, false); }
  } catch (err) { h.showFeedback(err.message); }
}

// --- EVENT DELEGATION -----------------------------------------------------------------------------------------------
async function onRootClick(e) {
  const openRun = e.target.closest('[data-open-factory-run]');
  if (openRun) {
    enterRun(openRun.dataset.openFactoryRun);
    await loadRunDetail(fState.activeRunId, false);
    return;
  }

  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;

  if (act === 'new-factory') return openStudio(null);
  if (act === 'use-template') return openStudioFromTemplate(btn.dataset.template);
  if (act === 'back-home') { fState.mode = 'home'; fState.activeRunId = null; await loadAll(true); return; }
  if (act === 'edit-factory') { const f = fState.factories.find(x => x.id === btn.dataset.id); if (f) openStudio(f); return; }
  if (act === 'storage-factory') { const f = fState.factories.find(x => x.id === btn.dataset.id); if (f) openStudio(f, 'storage'); return; }
  if (act === 'launch-factory') return openLaunchDialog(btn.dataset.id);
  if (act === 'dup-factory') {
    try { await h.api(`/api/factories/${enc(btn.dataset.id)}/duplicate`, { method: 'POST' }); await loadAll(true); h.showFeedback('Factory duplicated with its common storage.'); }
    catch (err) { h.showFeedback(err.message); }
    return;
  }
  if (act === 'del-factory') {
    const f = fState.factories.find(x => x.id === btn.dataset.id);
    if (!confirm(`Delete factory "${f?.name || ''}"? Past runs stay in history.`)) return;
    try {
      await h.api(`/api/factories/${enc(btn.dataset.id)}`, { method: 'DELETE' });
      fState.mode = 'home';
      await loadAll(true);
      h.showFeedback('Factory deleted.');
    } catch (err) { h.showFeedback(err.message); }
    return;
  }

  // Studio actions
  if (act === 'add-preset') return addPresetNode(btn.dataset.preset);
  if (act === 'auto-layout') return autoLayoutDraft();
  if (act === 'insp-tab') { fState.inspectorTab = btn.dataset.tab; renderStudio(); return; }
  if (act === 'open-agent') { fState.openAgentId = fState.openAgentId === btn.dataset.node ? null : btn.dataset.node; renderStudioInspector(); return; }
  if (act === 'make-lead' && fState.draft) {
    for (const n of fState.draft.nodes) { n.isOrchestrator = n.id === btn.dataset.node; if (n.isOrchestrator && n.device) applyLeadHome(n); }
    markDirty(); renderStudioInspector(); return;
  }
  if (act === 'save-factory') { try { await saveDraft(); } catch (err) { h.showFeedback(err.message); } return; }
  if (act === 'save-and-run') {
    try { const saved = await saveDraft(); if (saved) openLaunchDialog(saved.id); }
    catch (err) { h.showFeedback(err.message); }
    return;
  }
  if (act === 'remove-node' && fState.draft) {
    if (fState.draft.nodes.length <= 1) { h.showFeedback('A factory needs at least one agent (the Orchestrator).'); return; }
    const id = btn.dataset.node;
    fState.draft.nodes = fState.draft.nodes.filter(n => n.id !== id);
    fState.draft.edges = fState.draft.edges.filter(ed => ed.from !== id && ed.to !== id);
    if (!fState.draft.nodes.some(n => n.isOrchestrator)) { fState.draft.nodes[0].isOrchestrator = true; applyLeadHome(fState.draft.nodes[0]); }
    fState.selectedNodeId = fState.draft.nodes[0]?.id || null;
    markDirty();
    renderCanvasNodes();
    renderCanvasWires();
    renderStudioInspector();
    return;
  }
  if (act === 'remove-edge' && fState.draft) {
    const id = btn.dataset.edge;
    fState.draft.edges = fState.draft.edges.filter(ed => ed.id !== id);
    if (fState.selectedEdgeId === id) fState.selectedEdgeId = null;
    markDirty();
    renderCanvasWires();
    renderStudioInspector();
    return;
  }
  if (act === 'connect-node' && fState.draft && fState.selectedNodeId) {
    const toId = $('#fac-connect-target')?.value;
    if (toId && toId !== fState.selectedNodeId && !fState.draft.edges.some(ed => ed.from === fState.selectedNodeId && ed.to === toId)) {
      fState.draft.edges.push({ id: `e-${Math.random().toString(36).slice(2, 8)}`, from: fState.selectedNodeId, to: toId, label: '' });
      markDirty();
      renderCanvasWires();
      renderStudioInspector();
    }
    return;
  }

  // Storage actions (Studio & Run)
  if (act === 'storage-open') return openStorageFile(btn.dataset.ctx, btn.dataset.path);
  if (act === 'storage-new') {
    const fresh = { path: 'NOTES.md', content: '# Notes\n\n', editable: true, isNew: true, scope: fState.runStorageScope };
    if (btn.dataset.ctx === 'studio') { fState.studioOpenFile = fresh; renderStudioInspector(); }
    else { fState.runOpenFile = fresh; fState.forceSide = true; renderRunView(true); }
    return;
  }
  if (act === 'storage-close-file') {
    if (btn.dataset.ctx === 'studio') { fState.studioOpenFile = null; renderStudioInspector(); }
    else { fState.runOpenFile = null; fState.forceSide = true; renderRunView(true); }
    return;
  }
  if (act === 'storage-save-file') return saveStorageFile(btn.dataset.ctx);
  if (act === 'storage-del-file') return deleteStorageFile(btn.dataset.ctx, btn.dataset.path);
  if (act === 'storage-upload') {
    fState.uploadTarget = { factoryId: btn.dataset.factoryId, runId: btn.dataset.runId || '', ctx: btn.dataset.ctx };
    $('#factory-storage-upload')?.click();
    return;
  }

  // Run Mission Control actions
  if (act === 'run-chat-tab' || act === 'run-side-tab') {
    fState.phoneChat = act === 'run-chat-tab';
    $('.fac-mission-grid')?.classList.toggle('show-chat', fState.phoneChat);
    if (fState.phoneChat) { const stream = $('#fac-orch-messages'); if (stream) stream.scrollTop = stream.scrollHeight; return; }
    fState.runSideTab = btn.dataset.tab; fState.forceSide = true;
    document.querySelectorAll('[data-act="run-side-tab"]').forEach(el => el.classList.toggle('active', el === btn));
    if (fState.runSideTab === 'files' && fState.activeRunId) loadRunFiles(fState.activeRunId, true);
    renderRunView(true); return;
  }
  if (act === 'fac-files-refresh' && fState.activeRunId) { loadRunFiles(fState.activeRunId, true); return; }
  if (act === 'fac-files-more' && fState.activeRunId) {
    fState.runFiles.all = true;
    const listEl = $('#fac-files-list');
    if (listEl) listEl.innerHTML = renderFacFilesRowsHtml(fState.activeRunId);
    return;
  }
  if (act === 'fac-file-preview' && fState.activeRunId) {
    const f = fState.runFiles.list[Number(btn.dataset.idx)];
    const row = btn.closest('.file-row'), preview = row?.querySelector('.file-preview');
    if (!f || !preview) return;
    if (!preview.classList.contains('hidden')) { preview.classList.add('hidden'); preview.innerHTML = ''; return; }
    const src = facFileUrl(fState.activeRunId, f.path, false), dlSrc = facFileUrl(fState.activeRunId, f.path, true), name = facFileBase(f.path);
    const isPdf = /\.pdf$/i.test(f.path);
    if (f.kind === 'video') {
      preview.innerHTML = `<video src="${src}" controls playsinline preload="metadata"></video>`;
    } else if (f.kind === 'image') {
      preview.innerHTML = `<img src="${src}" alt="${esc(f.path)}">`;
    } else if (f.kind === 'audio') {
      preview.innerHTML = `<audio src="${src}" controls></audio>`;
    } else if (f.kind === 'text') {
      preview.innerHTML = '<div class="files-empty">Loading preview…</div>';
      preview.classList.remove('hidden');
      try {
        const res = await fetch(src, { credentials:'same-origin', headers:{ Range:'bytes=0-131071' } });
        const text = res.ok ? await res.text() : '';
        const truncated = f.size > 131072 ? '<div class="files-head">Showing first 128 KB — tap Download for the full file.</div>' : '';
        preview.innerHTML = `${truncated}<pre class="file-text-preview">${esc(text)}</pre>`;
      } catch {
        preview.innerHTML = `<div class="file-preview-actions"><a class="text-action" href="${dlSrc}" download="${esc(name)}" data-download data-filename="${esc(name)}" data-size="${f.size}">Download ${esc(name)}</a></div>`;
      }
      return;
    } else if (isPdf) {
      preview.innerHTML = `<div class="file-preview-actions"><button class="pill" type="button" data-open-file-viewer="${esc(src)}" data-download-url="${esc(dlSrc)}" data-filename="${esc(name)}" data-size="${f.size}">Preview PDF</button><a class="text-action" href="${dlSrc}" download="${esc(name)}" data-download data-filename="${esc(name)}" data-size="${f.size}">Download ${esc(name)}</a></div>`;
    } else {
      preview.innerHTML = `<div class="file-preview-actions"><a class="text-action" href="${dlSrc}" download="${esc(name)}" data-download data-filename="${esc(name)}" data-size="${f.size}">Download ${esc(name)}</a></div>`;
    }
    preview.classList.remove('hidden');
    return;
  }
  if (act === 'storage-scope') { fState.runStorageScope = btn.dataset.scope; fState.runOpenFile = null; fState.forceSide = true; renderRunView(true); return; }
  if (act === 'steer-orch') return sendOrchMessage(true);
  if (act === 'stop-run') {
    if (!confirm('Stop all running agents in this factory run?')) return;
    try {
      await h.api(`/api/factory-runs/${enc(btn.dataset.run)}/stop`, { method: 'POST' });
      fState.runDetailV = '';
      await loadRunDetail(btn.dataset.run, false);
      h.showFeedback('Factory run stopped.');
    } catch (err) { h.showFeedback(err.message); }
    return;
  }
  if (act === 'inspect-agent') {
    const sid = btn.dataset.session;
    if (sid) h.openSession(sid);
    return;
  }
  if (act === 'inspect-remote') return h.openRemoteSession(btn.dataset.device, btn.dataset.session);
  if (act === 'toggle-control') {
    const nid = btn.dataset.node;
    fState.controlledAgentId = fState.controlledAgentId === nid ? null : nid;
    fState.forceSide = true;
    renderRunView(true);
    if (fState.controlledAgentId) setTimeout(() => $(`#fac-agent-msg-${CSS.escape(nid)}`)?.focus(), 30);
    return;
  }
  if (act === 'toggle-edit-agent') {
    const nid = btn.dataset.node;
    fState.editingAgentId = fState.editingAgentId === nid ? null : nid;
    fState.forceSide = true;
    renderRunView(true);
    return;
  }
  if (act === 'quick-agent' && fState.activeRunId) {
    const nid = btn.dataset.node;
    const qidx = Number(btn.dataset.qidx);
    const agent = (fState.runDetail?.run?.agents || []).find(a => a.nodeId === nid);
    const qa = agent?.quickActions?.[qidx];
    if (!qa) return;
    btn.disabled = true;
    try {
      h.showFeedback(`Sending "${qa.label}" to ${agent.name}…`);
      await h.api(`/api/factory-runs/${enc(fState.activeRunId)}/agents/${enc(nid)}/start`, {
        method: 'POST',
        body: JSON.stringify({ message: qa.prompt }),
        timeout: 45000,
      });
      h.showFeedback(`Sent "${qa.label}" to ${agent.name}.`);
      fState.runDetailV = ''; fState.forceSide = true;
      await loadRunDetail(fState.activeRunId, false);
    } catch (err) { h.showFeedback(err.message); }
    finally { btn.disabled = false; }
    return;
  }
  if (act === 'direct-agent' && fState.activeRunId) {
    const nid = btn.dataset.node;
    const steer = btn.dataset.steer === '1';
    const box = $(`#fac-agent-msg-${CSS.escape(nid)}`);
    const msg = (box?.value ?? fState.agentDrafts[nid] ?? '').trim();
    if (!msg) { h.showFeedback('Write an instruction for this subagent first.'); box?.focus(); return; }
    btn.disabled = true;
    try {
      h.showFeedback(steer ? 'Steering subagent…' : 'Sending instruction to subagent…');
      await h.api(`/api/factory-runs/${enc(fState.activeRunId)}/agents/${enc(nid)}/start`, {
        method: 'POST',
        body: JSON.stringify({ message: msg, steer }),
        timeout: 45000,
      });
      delete fState.agentDrafts[nid];
      if (box) box.value = '';
      h.showFeedback(steer ? 'Steered subagent.' : 'Instruction sent to subagent.');
      fState.runDetailV = ''; fState.forceSide = true;
      await loadRunDetail(fState.activeRunId, false);
    } catch (err) { h.showFeedback(err.message); }
    finally { btn.disabled = false; }
    return;
  }
  if (act === 'stop-agent' && fState.activeRunId) {
    const nid = btn.dataset.node;
    btn.disabled = true;
    try {
      await h.api(`/api/factory-runs/${enc(fState.activeRunId)}/agents/${enc(nid)}/stop`, { method: 'POST' });
      h.showFeedback('Subagent stopped.');
      fState.runDetailV = ''; fState.forceSide = true;
      await loadRunDetail(fState.activeRunId, false);
    } catch (err) { h.showFeedback(err.message); btn.disabled = false; }
    return;
  }
  if (act === 'save-agent-config' && fState.activeRunId) {
    const nid = btn.dataset.node;
    btn.disabled = true;
    try {
      await h.api(`/api/factory-runs/${enc(fState.activeRunId)}/agents/${enc(nid)}`, {
        method: 'PATCH',
        body: JSON.stringify({ instructions: document.querySelector(`[data-instr-draft="${CSS.escape(nid)}"]`)?.value, saveToBlueprint: true }),
      });
      fState.editingAgentId = null;
      fState.runDetailV = ''; fState.forceSide = true;
      await loadRunDetail(fState.activeRunId, false);
      delete fState.instrDrafts[nid];
      h.showFeedback('Saved instructions.');
    } catch (err) { h.showFeedback(err.message); btn.disabled = false; }
    return;
  }
  if (act === 'wake-agent' && fState.activeRunId) {
    btn.disabled = true;
    try {
      await h.api(`/api/factory-runs/${enc(fState.activeRunId)}/agents/${enc(btn.dataset.node)}/start`, { method: 'POST', body: JSON.stringify({}) });
      fState.runDetailV = ''; fState.forceSide = true;
      await loadRunDetail(fState.activeRunId, false);
    } catch (err) { h.showFeedback(err.message); btn.disabled = false; }
  }
}

function onRootInput(e) {
  if (e.target.id === 'fac-files-filter' && fState.activeRunId) {
    fState.runFiles.query = e.target.value;
    const listEl = $('#fac-files-list');
    if (listEl) listEl.innerHTML = renderFacFilesRowsHtml(fState.activeRunId);
    return;
  }
  if (e.target.dataset?.agentDraft) {
    fState.agentDrafts[e.target.dataset.agentDraft] = e.target.value;
    return;
  }
  if (e.target.dataset?.instrDraft) { fState.instrDrafts[e.target.dataset.instrDraft] = e.target.value; return; }
  if (fState.mode !== 'studio' || !fState.draft) return;
  if (e.target.id === 'fac-draft-name' || e.target.id === 'fac-insp-name') {
    fState.draft.name = e.target.value;
    const other = e.target.id === 'fac-draft-name' ? $('#fac-insp-name') : $('#fac-draft-name');
    if (other && other.value !== e.target.value) other.value = e.target.value;
    markDirty();
    return;
  }
  if (e.target.id === 'fac-insp-desc') { fState.draft.description = e.target.value; markDirty(); return; }
  if (e.target.id === 'fac-insp-cwd') { fState.draft.defaultCwd = e.target.value; markDirty(); return; }
  if (e.target.id === 'fac-edge-label' && fState.selectedEdgeId) {
    const edge = fState.draft.edges.find(ed => ed.id === fState.selectedEdgeId);
    if (edge) { edge.label = e.target.value; markDirty(); renderCanvasWires(); }
    return;
  }
  const field = e.target.dataset?.nodeField;
  const nodeId = e.target.closest('[data-agent-row]')?.dataset.agentRow || fState.selectedNodeId;
  if (field && nodeId) {
    const node = fState.draft.nodes.find(n => n.id === nodeId);
    if (!node) return;
    if (e.target.type === 'checkbox') return; // handled in onRootChange
    node[field] = e.target.value;
    markDirty();
    if (field === 'name') { const shown = e.target.closest('[data-agent-row]')?.querySelector('.fac-team-who strong'); if (shown) shown.textContent = node.name; }
    // Update the node card live without stealing focus from the inspector!
    const card = document.querySelector(`.fac-node[data-node-id="${CSS.escape(node.id)}"]`);
    if (card) {
      if (field === 'name') card.querySelector('.fac-node-name').textContent = node.name;
      if (field === 'role' && !node.isOrchestrator) card.querySelector('.fac-node-role').textContent = node.role;
    }
  }
}

function onRootChange(e) {
  if (e.target.dataset?.pick) { onPick(e); return; }
  if (fState.mode === 'studio' && fState.draft && e.target.id === 'fac-insp-branch') {
    fState.draft.ownBranch = e.target.checked;
    markDirty();
    return;
  }
  if (fState.mode !== 'studio' || !fState.draft) return;
  if (e.target.id === 'fac-studio-tpl' && e.target.value) {
    const key = e.target.value;
    e.target.value = '';
    if (!fState.draft.dirty || confirm('Replace current canvas with this template?')) openStudioFromTemplate(key);
    return;
  }
  const field = e.target.dataset?.nodeField;
  const nodeId = e.target.closest('[data-agent-row]')?.dataset.agentRow || fState.selectedNodeId;
  if (field && nodeId) {
    const node = fState.draft.nodes.find(n => n.id === nodeId);
    if (!node) return;
    if (field === 'isOrchestrator') {
      if (!e.target.checked) { e.target.checked = true; h.showFeedback('Every factory needs one Main Orchestrator. Select another agent and mark it as Orchestrator to switch.'); return; }
      fState.draft.nodes.forEach(n => { n.isOrchestrator = n.id === node.id; if (n.isOrchestrator) applyLeadHome(n); });
      markDirty();
      renderCanvasNodes();
      renderStudioInspector();
      return;
    }
  }
}

function onRootKeydown(e) {
  if (e.target.id === 'fac-orch-input' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    sendOrchMessage(false);
    return;
  }
  if (e.target.id?.startsWith('fac-agent-msg-') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    const nid = e.target.id.slice('fac-agent-msg-'.length);
    document.querySelector(`[data-act="direct-agent"][data-node="${CSS.escape(nid)}"]:not([data-steer])`)?.click();
  }
}
