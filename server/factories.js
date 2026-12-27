import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { harnesses } from './models.js';
import { MAX_UPLOAD_BYTES } from './uploads.js';

// Software Factories: reusable drag-and-drop multi-agent blueprints, per-factory common storage,
// and live factory runs where the user talks only to the main Orchestrator while monitoring every worker.

const MAX_FACTORIES = 100;
const MAX_RUNS = 100;
const MAX_NODES = 16;
const MAX_EDGES = 48;
const MAX_LOGS = 200;
const MAX_DELEGATIONS = 200;
const MAX_TEXT_READ = 256 * 1024;
const MAX_TEXT_WRITE = 2 * 1024 * 1024;

export const LABEL = {
  auto: 'Laya auto',
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini',
  pi: 'Pi',
  opencode: 'OpenCode',
  antigravity: 'Antigravity',
};

export const ROLE_PRESETS = [
  {
    key: 'orchestrator',
    role: 'Orchestrator',
    name: 'Factory Lead',
    icon: '★',
    isOrchestrator: true,
    defaultHarness: 'claude',
    instructions: 'You are the main point of contact for the user. Break the task into clear work items, write and maintain BOARD.md in run storage, delegate focused tasks to specialist workers, synthesize their results, and give concise progress updates to the user.',
  },
  {
    key: 'architect',
    role: 'Architect',
    name: 'System Architect',
    icon: '◈',
    isOrchestrator: false,
    defaultHarness: 'claude',
    instructions: 'Inspect the codebase, design clean architecture and file/API contracts, write SPEC.md into run storage, and flag risks before implementation starts.',
  },
  {
    key: 'backend',
    role: 'Backend',
    name: 'Backend Engineer',
    icon: '⚙',
    isOrchestrator: false,
    defaultHarness: 'codex',
    instructions: 'Implement server logic, APIs, data models, and unit/integration tests according to SPEC.md and the orchestrator\'s instructions. Document changed endpoints in run storage.',
  },
  {
    key: 'frontend',
    role: 'Frontend',
    name: 'Frontend Engineer',
    icon: '✦',
    isOrchestrator: false,
    defaultHarness: 'claude',
    instructions: 'Build clean, responsive UI components, interactions, and styles matching the project\'s design language. Verify edge cases and empty/loading states.',
  },
  {
    key: 'reviewer',
    role: 'Reviewer',
    name: 'Code Reviewer',
    icon: '⛨',
    isOrchestrator: false,
    defaultHarness: 'codex',
    instructions: 'Review diffs and changed files carefully for bugs, security issues, regressions, and missing tests. Report concrete file:line findings ranked by severity and write REVIEW.md in run storage.',
  },
  {
    key: 'qa',
    role: 'QA / Tester',
    name: 'QA Engineer',
    icon: '✓',
    isOrchestrator: false,
    defaultHarness: 'codex',
    instructions: 'Write and run automated tests, verify acceptance criteria end-to-end, reproduce edge cases, and record test results in run storage.',
  },
  {
    key: 'researcher',
    role: 'Researcher',
    name: 'Codebase Researcher',
    icon: '⌕',
    isOrchestrator: false,
    defaultHarness: 'gemini',
    instructions: 'Explore the codebase, gather context, compare approaches, and save concise findings to RESEARCH.md in common storage.',
  },
  {
    key: 'custom',
    role: 'Specialist',
    name: 'Custom Agent',
    icon: '●',
    isOrchestrator: false,
    defaultHarness: 'auto',
    instructions: 'Complete assignments from the orchestrator, use common storage to share artifacts and notes, and reply with a clear summary of your work.',
  },
];

export const STARTER_TEMPLATES = [
  {
    key: 'feature-line',
    name: 'Feature Assembly Line',
    description: 'Orchestrator plans & coordinates an Architect, Implementer, and Code Reviewer through shared storage.',
    nodes: [
      { id: 'n-orch', name: 'Factory Lead', role: 'Orchestrator', harness: 'auto', model: '', isOrchestrator: true, skipPermissions: false, x: 310, y: 36, instructions: ROLE_PRESETS[0].instructions },
      { id: 'n-arch', name: 'System Architect', role: 'Architect', harness: 'auto', model: '', isOrchestrator: false, skipPermissions: false, x: 64, y: 210, instructions: ROLE_PRESETS[1].instructions },
      { id: 'n-build', name: 'Core Builder', role: 'Backend', harness: 'auto', model: '', isOrchestrator: false, skipPermissions: false, x: 310, y: 210, instructions: 'Implement the planned changes cleanly across backend and frontend, keeping tests green and documenting changes in run storage.' },
      { id: 'n-rev', name: 'Code Reviewer', role: 'Reviewer', harness: 'auto', model: '', isOrchestrator: false, skipPermissions: false, x: 556, y: 210, instructions: ROLE_PRESETS[4].instructions },
    ],
    edges: [
      { id: 'e-1', from: 'n-orch', to: 'n-arch', label: 'design spec' },
      { id: 'e-2', from: 'n-orch', to: 'n-build', label: 'implement' },
      { id: 'e-3', from: 'n-orch', to: 'n-rev', label: 'review diff' },
      { id: 'e-4', from: 'n-arch', to: 'n-build', label: 'SPEC.md' },
      { id: 'e-5', from: 'n-build', to: 'n-rev', label: 'verify' },
    ],
  },
  {
    key: 'fullstack-squad',
    name: 'Full-Stack Parallel Squad',
    description: 'Orchestrator dispatches Backend and Frontend builders in parallel, then hands off to QA.',
    nodes: [
      { id: 'n-orch', name: 'Tech Lead', role: 'Orchestrator', harness: 'auto', model: '', isOrchestrator: true, skipPermissions: false, x: 310, y: 30, instructions: ROLE_PRESETS[0].instructions },
      { id: 'n-back', name: 'API Engineer', role: 'Backend', harness: 'auto', model: '', isOrchestrator: false, skipPermissions: false, x: 90, y: 196, instructions: ROLE_PRESETS[2].instructions },
      { id: 'n-front', name: 'UI Engineer', role: 'Frontend', harness: 'auto', model: '', isOrchestrator: false, skipPermissions: false, x: 530, y: 196, instructions: ROLE_PRESETS[3].instructions },
      { id: 'n-qa', name: 'QA & Verifier', role: 'QA / Tester', harness: 'auto', model: '', isOrchestrator: false, skipPermissions: false, x: 310, y: 344, instructions: ROLE_PRESETS[5].instructions },
    ],
    edges: [
      { id: 'e-1', from: 'n-orch', to: 'n-back', label: 'API & data' },
      { id: 'e-2', from: 'n-orch', to: 'n-front', label: 'UI & flows' },
      { id: 'e-3', from: 'n-orch', to: 'n-qa', label: 'test & verify' },
      { id: 'e-4', from: 'n-back', to: 'n-front', label: 'API contract' },
    ],
  },
  {
    key: 'audit-ship',
    name: 'Research & Refactor Crew',
    description: 'Researcher maps the problem space, Implementer executes fixes, Reviewer validates before shipping.',
    nodes: [
      { id: 'n-orch', name: 'Crew Lead', role: 'Orchestrator', harness: 'auto', model: '', isOrchestrator: true, skipPermissions: false, x: 310, y: 36, instructions: ROLE_PRESETS[0].instructions },
      { id: 'n-res', name: 'Investigator', role: 'Researcher', harness: 'auto', model: '', isOrchestrator: false, skipPermissions: false, x: 100, y: 214, instructions: ROLE_PRESETS[6].instructions },
      { id: 'n-fix', name: 'Refactorer', role: 'Backend', harness: 'auto', model: '', isOrchestrator: false, skipPermissions: false, x: 310, y: 214, instructions: 'Apply clean, minimal, well-tested fixes based on RESEARCH.md and the orchestrator\'s brief.' },
      { id: 'n-rev', name: 'Verifier', role: 'Reviewer', harness: 'auto', model: '', isOrchestrator: false, skipPermissions: false, x: 520, y: 214, instructions: ROLE_PRESETS[4].instructions },
    ],
    edges: [
      { id: 'e-1', from: 'n-orch', to: 'n-res', label: 'investigate' },
      { id: 'e-2', from: 'n-orch', to: 'n-fix', label: 'fix' },
      { id: 'e-3', from: 'n-orch', to: 'n-rev', label: 'audit' },
    ],
  },
];

const TEXT_EXTS = new Set([
  '.md', '.markdown', '.txt', '.json', '.yaml', '.yml', '.toml', '.ini', '.env', '.csv', '.tsv',
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.swift',
  '.c', '.h', '.cpp', '.hpp', '.cs', '.php', '.sh', '.bash', '.zsh', '.sql', '.html', '.css', '.scss', '.xml', '.svg', '.log',
]);

const MIME_TYPES = {
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.html': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

export function isEditableFile(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return !ext || TEXT_EXTS.has(ext);
}

export function mimeForFile(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return MIME_TYPES[ext] || (TEXT_EXTS.has(ext) ? 'text/plain; charset=utf-8' : 'application/octet-stream');
}

function cleanId(raw, prefix) {
  const cleaned = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return cleaned || `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
}

// The device an agent runs on: '' for this one, or a device name on the tailnet. The lead directs the others with this
// device's shed command, so it always runs here.
const cleanDevice = (value, isOrchestrator) => {
  const name = String(value || '').trim().toLowerCase();
  return !isOrchestrator && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ? name : '';
};
// Where and how one agent runs. Used when a run starts with its own choices, and when an agent is changed mid-run.
export function applyAgentSetup(node, input = {}) {
  if (typeof input.device === 'string') node.device = cleanDevice(input.device, node.isOrchestrator);
  if (typeof input.harness === 'string') {
    const harness = input.harness.trim().toLowerCase();
    if (harness === 'auto' || harnesses.includes(harness)) node.harness = harness;
  }
  if (typeof input.model === 'string') node.model = input.model.trim().slice(0, 100);
  if (input.skipPermissions !== undefined) node.skipPermissions = Boolean(input.skipPermissions);
  return node;
}

function clampCoord(value, fallback, min = 0, max = 2400) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

export function normalizeBlueprint(input, existing = null) {
  const name = String(input?.name ?? existing?.name ?? '').trim().slice(0, 80);
  if (!name) throw new Error('Give this factory a name.');
  const description = String(input?.description ?? existing?.description ?? '').trim().slice(0, 400);
  const rawNodes = Array.isArray(input?.nodes) ? input.nodes : existing?.nodes || [];
  if (!rawNodes.length) throw new Error('Add at least one agent to the factory.');
  if (rawNodes.length > MAX_NODES) throw new Error(`A factory can have up to ${MAX_NODES} agents.`);

  const seenIds = new Set();
  const nodes = rawNodes.map((n, index) => {
    let id = cleanId(n?.id, 'agent');
    while (seenIds.has(id)) id = `agent-${crypto.randomUUID().slice(0, 6)}`;
    seenIds.add(id);
    const harnessRaw = String(n?.harness || 'auto').trim().toLowerCase();
    const harness = harnessRaw === 'auto' || harnesses.includes(harnessRaw) ? harnessRaw : 'auto';
    const role = String(n?.role || (n?.isOrchestrator ? 'Orchestrator' : 'Specialist')).trim().slice(0, 48) || 'Specialist';
    const nodeName = String(n?.name || role).trim().slice(0, 60) || role;
    const model = String(n?.model || '').trim().slice(0, 100);
    const instructions = String(n?.instructions || '').trim().slice(0, 8000);
    const quickActions = Array.isArray(n?.quickActions)
      ? n.quickActions
          .filter(q => q && typeof q.label === 'string' && typeof q.prompt === 'string' && q.label.trim() && q.prompt.trim())
          .slice(0, 6)
          .map(q => ({ label: q.label.trim().slice(0, 48), prompt: q.prompt.trim().slice(0, 2000) }))
      : [];
    return {
      id,
      name: nodeName,
      role,
      device: String(n?.device || ''),
      harness,
      model,
      instructions,
      ...(quickActions.length ? { quickActions } : {}),
      isOrchestrator: Boolean(n?.isOrchestrator),
      skipPermissions: Boolean(n?.skipPermissions),
      x: clampCoord(n?.x, 80 + (index % 3) * 240),
      y: clampCoord(n?.y, index === 0 ? 40 : 210 + Math.floor((index - 1) / 3) * 165),
    };
  });

  // Guarantee exactly one orchestrator (first marked wins, or first node if none marked).
  let orchIndex = nodes.findIndex(n => n.isOrchestrator);
  if (orchIndex < 0) orchIndex = 0;
  nodes.forEach((n, idx) => { n.isOrchestrator = idx === orchIndex; n.device = cleanDevice(n.device, n.isOrchestrator); });

  const rawEdges = Array.isArray(input?.edges) ? input.edges : existing?.edges || [];
  const seenEdgePairs = new Set();
  const edges = [];
  for (const e of rawEdges) {
    if (edges.length >= MAX_EDGES) break;
    const from = String(e?.from || '').trim();
    const to = String(e?.to || '').trim();
    if (!from || !to || from === to || !seenIds.has(from) || !seenIds.has(to)) continue;
    const pairKey = `${from}->${to}`;
    if (seenEdgePairs.has(pairKey)) continue;
    seenEdgePairs.add(pairKey);
    edges.push({
      id: cleanId(e?.id, 'edge'),
      from,
      to,
      label: String(e?.label || '').trim().slice(0, 60),
    });
  }

  const defaultCwdRaw = String(input?.defaultCwd ?? existing?.defaultCwd ?? '').trim().slice(0, 400);
  const defaultCwd = defaultCwdRaw && path.isAbsolute(defaultCwdRaw) ? defaultCwdRaw : '';
  const ownBranch = input?.ownBranch !== undefined ? Boolean(input.ownBranch) : existing?.ownBranch !== undefined ? Boolean(existing.ownBranch) : true;
  const now = new Date().toISOString();
  return {
    id: existing?.id || `fac-${crypto.randomUUID().slice(0, 8)}`,
    name,
    description,
    defaultCwd,
    ownBranch,
    nodes,
    edges,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    runCount: existing?.runCount || 0,
    lastRunAt: existing?.lastRunAt || null,
  };
}

// Validate a relative storage path: no absolute paths, no `..`, no null bytes, no hidden dot segments.
export function safeStorageRel(requested) {
  if (typeof requested !== 'string' || !requested.trim() || requested.includes('\0')) return null;
  const normalized = requested.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+/g, '/').trim();
  if (!normalized || normalized.endsWith('/')) return null;
  const parts = normalized.split('/');
  if (parts.length > 8) return null;
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || part.startsWith('.')) return null;
    if (/[\x00-\x1f<>:"|?*]/.test(part)) return null;
  }
  return parts.join('/');
}

export function resolveStoragePath(rootDir, requested, { mustExist = false } = {}) {
  const rel = safeStorageRel(requested);
  if (!rel) return null;
  fs.mkdirSync(rootDir, { recursive: true, mode: 0o700 });
  const realRoot = fs.realpathSync(rootDir);
  const candidate = path.resolve(realRoot, rel);
  if (candidate !== realRoot && !candidate.startsWith(realRoot + path.sep)) return null;
  if (mustExist) {
    let real;
    try { real = fs.realpathSync(candidate); } catch { return null; }
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
    try { if (!fs.statSync(real).isFile()) return null; } catch { return null; }
    return { full: real, rel };
  }
  // Reject symlinks on the leaf itself and verify every existing ancestor stays inside realRoot (including dangling symlinks).
  try {
    if (fs.lstatSync(candidate).isSymbolicLink()) return null;
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return null;
  }
  let check = path.dirname(candidate);
  while (check && check !== realRoot && check.startsWith(realRoot + path.sep)) {
    let st = null;
    try { st = fs.lstatSync(check); } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return null;
    }
    if (st) {
      let realAnc;
      try { realAnc = fs.realpathSync(check); } catch { return null; }
      if (realAnc !== realRoot && !realAnc.startsWith(realRoot + path.sep)) return null;
      break;
    }
    check = path.dirname(check);
  }
  return { full: candidate, rel };
}

function listDirFiles(rootDir, limit = 500) {
  if (!rootDir || !fs.existsSync(rootDir)) return [];
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 6 || found.length >= limit) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          const rel = path.relative(rootDir, full).split(path.sep).join('/');
          found.push({
            path: rel,
            size: stat.size,
            modifiedAt: stat.mtime.toISOString(),
            editable: isEditableFile(rel),
            mime: mimeForFile(rel),
          });
        } catch {}
      }
    }
  };
  walk(rootDir, 0);
  found.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return found;
}

function copyDirContents(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirContents(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

export function factoryStore(dataDir, factoriesDir) {
  const factoriesFile = path.join(dataDir, 'factories.json');
  const runsFile = path.join(dataDir, 'factory-runs.json');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(factoriesDir, { recursive: true, mode: 0o700 });

  let factories = [];
  let runs = [];
  try { factories = JSON.parse(fs.readFileSync(factoriesFile, 'utf8')); } catch { factories = []; }
  try { runs = JSON.parse(fs.readFileSync(runsFile, 'utf8')); } catch { runs = []; }
  if (!Array.isArray(factories)) factories = [];
  if (!Array.isArray(runs)) runs = [];

  const saveFactories = () => {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(factoriesFile, JSON.stringify(factories.slice(0, MAX_FACTORIES), null, 2), { mode: 0o600 });
    fs.chmodSync(factoriesFile, 0o600);
  };
  const saveRuns = () => {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(runsFile, JSON.stringify(runs.slice(0, MAX_RUNS), null, 2), { mode: 0o600 });
    fs.chmodSync(runsFile, 0o600);
  };

  const factoryRoot = id => path.join(factoriesDir, cleanId(id, 'fac'));
  const sharedDir = id => path.join(factoryRoot(id), 'shared');
  const runDir = (factoryId, runId) => path.join(factoryRoot(factoryId), 'runs', cleanId(runId, 'run'));

  function ensureSharedStorage(factory) {
    const dir = sharedDir(factory.id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const playbook = path.join(dir, 'PLAYBOOK.md');
    if (!fs.existsSync(playbook)) {
      const roles = (factory.nodes || []).map(n => `- **${n.name}** (${n.role}${n.isOrchestrator ? ' · Orchestrator' : ''})`).join('\n');
      fs.writeFileSync(playbook, `# ${factory.name} — Common Storage\n\n${factory.description || 'Shared persistent knowledge, playbooks, templates, and conventions for every run of this factory.'}\n\n## Agents\n${roles}\n\n## Conventions\n- Put long-lived specs, style guides, and reusable notes here so future runs inherit them.\n- Put task-specific plans, handoffs, and deliverables in the active run's storage directory.\n`, 'utf8');
    }
    return dir;
  }

  function initRunStorage(factory, run) {
    const shared = ensureSharedStorage(factory);
    const dir = runDir(factory.id, run.id);
    fs.mkdirSync(path.join(dir, 'artifacts'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'TASK.md'), [
      `# Task: ${run.title}`,
      '',
      `- **Factory:** ${factory.name} (\`${factory.id}\`)`,
      `- **Run ID:** \`${run.id}\``,
      `- **Project:** \`${run.cwd}\``,
      run.branch ? `- **Branch:** \`${run.branch}\`` : '',
      `- **Started:** ${run.createdAt}`,
      '',
      '## Prompt',
      '',
      run.prompt,
      '',
    ].filter(x => x !== undefined).join('\n'), 'utf8');
    const roster = (run.nodes || []).map(n => `- [ ] **${n.name}** (\`${n.id}\` · ${n.role}${n.isOrchestrator ? ' · Orchestrator' : ''}): ${n.isOrchestrator ? 'Coordinating' : 'Standby'}`).join('\n');
    fs.writeFileSync(path.join(dir, 'BOARD.md'), `# ${factory.name} — Run Board\n\n## Team Status\n${roster}\n\n## Shared Notes & Decisions\n_(Orchestrator and workers: record plan milestones, API contracts, and handoff links here.)_\n`, 'utf8');
    return { storageDir: shared, runStorageDir: dir };
  }

  function resolveScopeDir(factoryId, runId = '') {
    if (runId) {
      const run = runs.find(r => r.id === runId && (!factoryId || r.factoryId === factoryId));
      if (!run) return null;
      return run.runStorageDir || runDir(run.factoryId, run.id);
    }
    const factory = factories.find(f => f.id === factoryId);
    if (!factory) return null;
    return ensureSharedStorage(factory);
  }

  return {
    factoriesDir,
    all: () => factories,
    get: id => factories.find(f => f.id === id) || null,
    sharedDir,
    runDir,
    ensureSharedStorage,
    initRunStorage,

    create(input) {
      const bp = normalizeBlueprint(input);
      ensureSharedStorage(bp);
      factories.unshift(bp);
      if (factories.length > MAX_FACTORIES) factories = factories.slice(0, MAX_FACTORIES);
      saveFactories();
      return bp;
    },

    update(id, input) {
      const idx = factories.findIndex(f => f.id === id);
      if (idx < 0) return null;
      const updated = normalizeBlueprint(input, factories[idx]);
      factories[idx] = updated;
      ensureSharedStorage(updated);
      saveFactories();
      return updated;
    },

    duplicate(id) {
      const orig = factories.find(f => f.id === id);
      if (!orig) return null;
      const copy = normalizeBlueprint({
        name: `${orig.name} (Copy)`.slice(0, 80),
        description: orig.description,
        defaultCwd: orig.defaultCwd || '',
        ownBranch: orig.ownBranch !== false,
        nodes: orig.nodes.map(n => ({ ...n })),
        edges: orig.edges.map(e => ({ ...e })),
      });
      const dest = ensureSharedStorage(copy);
      copyDirContents(sharedDir(orig.id), dest);
      factories.unshift(copy);
      if (factories.length > MAX_FACTORIES) factories = factories.slice(0, MAX_FACTORIES);
      saveFactories();
      return copy;
    },

    remove(id) {
      const idx = factories.findIndex(f => f.id === id);
      if (idx < 0) return false;
      factories.splice(idx, 1);
      saveFactories();
      return true;
    },

    listStorage(factoryId, runId = '') {
      const dir = resolveScopeDir(factoryId, runId);
      if (!dir) return null;
      return { dir, files: listDirFiles(dir) };
    },

    readStorageFile(factoryId, relPath, runId = '') {
      const dir = resolveScopeDir(factoryId, runId);
      if (!dir) return null;
      const resolved = resolveStoragePath(dir, relPath, { mustExist: true });
      if (!resolved) return null;
      const stat = fs.statSync(resolved.full);
      const editable = isEditableFile(resolved.rel);
      const content = editable && stat.size <= MAX_TEXT_READ ? fs.readFileSync(resolved.full, 'utf8') : null;
      return { ...resolved, size: stat.size, modifiedAt: stat.mtime.toISOString(), editable, mime: mimeForFile(resolved.rel), content };
    },

    writeStorageFile(factoryId, relPath, content, runId = '') {
      const dir = resolveScopeDir(factoryId, runId);
      if (!dir) throw new Error('Factory storage not found.');
      const resolved = resolveStoragePath(dir, relPath, { mustExist: false });
      if (!resolved) throw new Error('Invalid file path. Avoid "..", hidden files, or special characters.');
      const text = typeof content === 'string' ? content : '';
      if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_WRITE) throw new Error('File is too large (max 2 MB for inline edits).');
      fs.mkdirSync(path.dirname(resolved.full), { recursive: true, mode: 0o700 });
      fs.writeFileSync(resolved.full, text, 'utf8');
      const stat = fs.statSync(resolved.full);
      return { path: resolved.rel, size: stat.size, modifiedAt: stat.mtime.toISOString(), editable: isEditableFile(resolved.rel), mime: mimeForFile(resolved.rel) };
    },

    async stageStorageUpload(factoryId, req, rawName, runId = '') {
      const dir = resolveScopeDir(factoryId, runId);
      if (!dir) throw Object.assign(new Error('Factory storage not found.'), { status: 404 });
      const base = path.basename(String(rawName || '').trim()).replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/^\.+/, '');
      if (!base) throw Object.assign(new Error('Provide a valid file name.'), { status: 400 });
      const rel = runId ? `artifacts/${base}` : base;
      const resolved = resolveStoragePath(dir, rel, { mustExist: false });
      if (!resolved) throw Object.assign(new Error('Invalid upload file name.'), { status: 400 });
      fs.mkdirSync(path.dirname(resolved.full), { recursive: true, mode: 0o700 });
      const tmp = `${resolved.full}.${crypto.randomUUID().slice(0, 6)}.tmp`;
      const out = fs.createWriteStream(tmp, { mode: 0o600 });
      let bytes = 0;
      try {
        await new Promise((resolve, reject) => {
          req.on('data', chunk => {
            bytes += chunk.length;
            if (bytes > MAX_UPLOAD_BYTES) {
              req.destroy();
              reject(Object.assign(new Error(`File is larger than ${Math.round(MAX_UPLOAD_BYTES / 1048576)} MB.`), { status: 413 }));
              return;
            }
            if (!out.write(chunk)) { req.pause(); out.once('drain', () => req.resume()); }
          });
          req.on('end', () => out.end(resolve));
          req.on('error', reject);
          out.on('error', reject);
        });
        if (!bytes) throw Object.assign(new Error('Empty file upload.'), { status: 400 });
        fs.renameSync(tmp, resolved.full);
      } catch (err) {
        try { out.destroy(); } catch {}
        try { fs.rmSync(tmp, { force: true }); } catch {}
        throw err;
      }
      const stat = fs.statSync(resolved.full);
      return { path: resolved.rel, size: stat.size, modifiedAt: stat.mtime.toISOString(), editable: isEditableFile(resolved.rel), mime: mimeForFile(resolved.rel) };
    },

    deleteStorageFile(factoryId, relPath, runId = '') {
      const dir = resolveScopeDir(factoryId, runId);
      if (!dir) return false;
      const resolved = resolveStoragePath(dir, relPath, { mustExist: true });
      if (!resolved) return false;
      fs.rmSync(resolved.full, { force: true });
      return true;
    },

    // --- Runs ---
    allRuns: () => runs,
    getRun: runId => runs.find(r => r.id === runId) || null,

    addRun(run) {
      runs.unshift(run);
      if (runs.length > MAX_RUNS) runs = runs.slice(0, MAX_RUNS);
      const fac = factories.find(f => f.id === run.factoryId);
      if (fac) {
        fac.runCount = (fac.runCount || 0) + 1;
        fac.lastRunAt = run.createdAt;
        saveFactories();
      }
      saveRuns();
      return run;
    },

    updateRun(runId, patch) {
      const run = runs.find(r => r.id === runId);
      if (!run) return null;
      Object.assign(run, patch, { updatedAt: new Date().toISOString() });
      saveRuns();
      return run;
    },

    addDelegation(runId, delegation) {
      const run = runs.find(r => r.id === runId);
      if (!run) return null;
      run.delegations ||= [];
      run.delegations.unshift(delegation);
      if (run.delegations.length > MAX_DELEGATIONS) run.delegations = run.delegations.slice(0, MAX_DELEGATIONS);
      run.updatedAt = new Date().toISOString();
      saveRuns();
      return delegation;
    },

    addLog(runId, { fromNodeId = '', fromName = 'Factory', text = '' }) {
      const run = runs.find(r => r.id === runId);
      if (!run) return null;
      const clean = String(text || '').trim().slice(0, 1000);
      if (!clean) return null;
      run.logs ||= [];
      const entry = { id: `log-${crypto.randomUUID().slice(0, 8)}`, at: new Date().toISOString(), fromNodeId, fromName, text: clean };
      run.logs.unshift(entry);
      if (run.logs.length > MAX_LOGS) run.logs = run.logs.slice(0, MAX_LOGS);
      run.updatedAt = entry.at;
      saveRuns();
      return entry;
    },

    // Syncs every run's agents & delegations against Shed's live tasks and sessions.
    sync(taskFor, sessionFor) {
      let changed = false;
      for (const run of runs) {
        let anyAsking = false;
        let anyWorking = false;
        let orchOpen = false;
        let orchFailed = false;

        for (const node of run.nodes || []) {
          const ag = run.agents?.[node.id];
          if (!ag) continue;
          const task = ag.taskId ? taskFor(ag.taskId) : null;
          const nextSessionId = task?.sessionId || ag.sessionId || null;
          const session = nextSessionId ? sessionFor(nextSessionId) : null;

          let nextStatus = ag.status;
          let nextLive = ag.liveState || 'standby';
          let nextOutput = ag.output || '';
          let nextError = ag.error || '';
          let nextModel = ag.model || '';
          let nextHarness = ag.harness || node.harness;
          let nextTty = ag.tty || null;

          if (task?.remote?.sessionId && ag.remoteSessionId !== task.remote.sessionId) { ag.remoteSessionId = task.remote.sessionId; changed = true; }
          if (task) {
            nextHarness = task.harness || nextHarness;
            nextModel = task.model || nextModel;
            nextTty = task.tty || session?.tty || nextTty;
            nextOutput = String(task.output || '').trim().slice(-2000);
            nextError = String(task.error || '').trim().slice(-500);
            if (task.status === 'running' || task.status === 'queued' || task.status === 'cancelling') {
              nextStatus = 'running';
            } else if (task.status === 'completed') {
              nextStatus = session && session.liveState !== 'history' ? 'open' : 'completed';
            } else if (task.status === 'failed' || task.status === 'cancelled' || task.status === 'interrupted') {
              nextStatus = task.status;
            }
          }

          if (session) {
            nextTty = session.tty || nextTty;
            nextLive = session.liveState || nextLive;
            if (session.liveState === 'asking') nextStatus = 'asking';
            else if (session.liveState === 'working') nextStatus = 'running';
            else if (session.liveState === 'open' && nextStatus !== 'running') nextStatus = 'open';
          } else if (task) {
            nextLive = ['running', 'queued', 'cancelling'].includes(task.status) ? (task.remote && task.waitingOn ? 'asking' : 'working') : 'history';
          }

          if (
            ag.status !== nextStatus || ag.liveState !== nextLive || ag.sessionId !== nextSessionId ||
            ag.output !== nextOutput || ag.error !== nextError || ag.model !== nextModel ||
            ag.harness !== nextHarness || ag.tty !== nextTty
          ) {
            Object.assign(ag, {
              status: nextStatus,
              liveState: nextLive,
              sessionId: nextSessionId,
              output: nextOutput,
              error: nextError,
              model: nextModel,
              harness: nextHarness,
              tty: nextTty,
              updatedAt: new Date().toISOString(),
            });
            changed = true;
          }

          if (ag.liveState === 'asking' || ag.status === 'asking') anyAsking = true;
          if (ag.liveState === 'working' || ag.status === 'running') anyWorking = true;
          if (node.id === run.orchestratorNodeId) {
            if (nextSessionId && run.orchestratorSessionId !== nextSessionId) {
              run.orchestratorSessionId = nextSessionId;
              changed = true;
            }
            if (ag.liveState === 'open') orchOpen = true;
            if (ag.status === 'failed') orchFailed = true;
          }
        }

        for (const del of run.delegations || []) {
          if (del.status !== 'running') continue;
          const task = taskFor(del.taskId);
          if (!task) {
            del.status = 'failed';
            del.error = 'Worker task record is no longer available.';
            del.finishedAt = new Date().toISOString();
            changed = true;
            continue;
          }
          if (task.status === 'completed') {
            del.status = 'completed';
            del.reply = String(task.output || '').trim().slice(-20000);
            del.finishedAt = task.updatedAt || new Date().toISOString();
            changed = true;
          } else if (['failed', 'cancelled', 'interrupted'].includes(task.status)) {
            del.status = task.status;
            del.error = String(task.error || 'Worker task did not complete.').slice(-500);
            del.finishedAt = task.updatedAt || new Date().toISOString();
            changed = true;
          }
        }

        const anyTaskStarted = (run.nodes || []).some(n => Boolean(run.agents?.[n.id]?.taskId || run.agents?.[n.id]?.sessionId));
        const nextRunStatus = run.status === 'stopped' && !anyWorking && !anyAsking ? 'stopped'
          : anyAsking ? 'asking'
          : anyWorking ? 'running'
          : orchOpen || (!anyTaskStarted && run.standby) ? 'open'
          : orchFailed ? 'failed'
          : 'completed';

        if (run.status !== nextRunStatus) {
          run.status = nextRunStatus;
          run.updatedAt = new Date().toISOString();
          changed = true;
        }
      }
      if (changed) saveRuns();
      return changed;
    },

    saveRuns,
  };
}

export function findFactoryAgent(run, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q || !run?.nodes?.length) return null;
  return (
    run.nodes.find(n => n.id.toLowerCase() === q) ||
    run.nodes.find(n => n.name.toLowerCase() === q) ||
    run.nodes.find(n => n.role.toLowerCase() === q) ||
    run.nodes.find(n => n.name.toLowerCase().includes(q) || n.role.toLowerCase().includes(q)) ||
    null
  );
}

export function factorySummary(factory, store) {
  const files = store ? listDirFiles(store.sharedDir(factory.id), 200) : [];
  const activeRuns = store ? store.allRuns().filter(r => r.factoryId === factory.id && ['running', 'asking', 'open'].includes(r.status)).length : 0;
  return {
    id: factory.id,
    name: factory.name,
    description: factory.description || '',
    defaultCwd: factory.defaultCwd || '',
    ownBranch: factory.ownBranch !== false,
    nodes: factory.nodes || [],
    edges: factory.edges || [],
    storageCount: files.length,
    activeRuns,
    runCount: factory.runCount || 0,
    lastRunAt: factory.lastRunAt || null,
    createdAt: factory.createdAt,
    updatedAt: factory.updatedAt,
  };
}

export function runSummary(run) {
  const agents = (run.nodes || []).map(n => {
    const ag = run.agents?.[n.id] || {};
    return {
      nodeId: n.id,
      name: n.name,
      role: n.role,
      harness: ag.harness || n.harness,
      model: ag.model || n.model || '',
      instructions: n.instructions || '',
      skipPermissions: Boolean(n.skipPermissions || run.skipPermissions),
      device: n.device || '',
      setup: { harness: n.harness || 'auto', model: n.model || '' },
      remoteSessionId: ag.remoteSessionId || null,
      ...(n.quickActions?.length ? { quickActions: n.quickActions } : {}),
      isOrchestrator: Boolean(n.isOrchestrator),
      status: ag.status || 'standby',
      liveState: ag.liveState || 'standby',
      sessionId: ag.sessionId || null,
      taskId: ag.taskId || null,
      delegationCount: ag.delegationCount || 0,
      output: (ag.output || '').slice(-220),
      error: (ag.error || '').slice(-160),
      updatedAt: ag.updatedAt || run.updatedAt,
    };
  });
  const latestDelegation = run.delegations?.[0] || null;
  const latestLog = run.logs?.[0] || null;
  return {
    id: run.id,
    factoryId: run.factoryId,
    factoryName: run.factoryName,
    title: run.title,
    prompt: (run.prompt || '').slice(0, 400),
    cwd: run.cwd,
    project: run.project || run.cwd,
    branch: run.branch || '',
    status: run.status,
    orchestratorNodeId: run.orchestratorNodeId,
    orchestratorSessionId: run.orchestratorSessionId || null,
    orchestratorTaskId: run.orchestratorTaskId || null,
    agents,
    activeDelegations: (run.delegations || []).filter(d => d.status === 'running').length,
    totalDelegations: (run.delegations || []).length,
    latestActivity: latestLog && (!latestDelegation || latestLog.at >= latestDelegation.createdAt)
      ? `${latestLog.fromName}: ${latestLog.text.slice(0, 140)}`
      : latestDelegation
      ? `${latestDelegation.fromName} → ${latestDelegation.toName}: ${latestDelegation.message.slice(0, 120)}`
      : '',
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

export function buildOrchestratorPrompt({ factory, run, shedCli }) {
  const orch = run.nodes.find(n => n.id === run.orchestratorNodeId) || run.nodes[0];
  const workers = run.nodes.filter(n => n.id !== orch.id);
  const edgeText = (run.edges || []).map(e => {
    const a = run.nodes.find(n => n.id === e.from);
    const b = run.nodes.find(n => n.id === e.to);
    return a && b ? `- ${a.name} (${a.id}) → ${b.name} (${b.id})${e.label ? `: ${e.label}` : ''}` : '';
  }).filter(Boolean).join('\n');

  const roster = workers.length
    ? workers.map(w => `- \`${w.id}\` — **${w.name}** (${w.role}, harness: ${LABEL[w.harness] || w.harness}${w.model ? ` · ${w.model}` : ''}${w.device ? `, runs on another device: ${w.device}` : ''})\n  Role brief: ${w.instructions || 'General specialist worker.'}`).join('\n')
    : '- (No separate worker agents configured; execute the task directly and use common storage.)';

  return [
    `You are **${orch.name}** (${orch.role}), the Main Orchestrator of the **${factory.name}** software factory in Shed.`,
    orch.instructions ? `Your orchestrator role instructions:\n${orch.instructions}` : '',
    `## Common Storage (shared across your entire factory)`,
    `- **Factory Persistent Storage** (reused across all runs of "${factory.name}"): \`${run.storageDir}\``,
    `- **This Run's Shared Storage** (task brief, board, handoffs, artifacts): \`${run.runStorageDir}\``,
    `\`TASK.md\` and \`BOARD.md\` have already been created in the run storage folder. Keep \`BOARD.md\` updated with your plan, decisions, and artifact paths so all workers stay aligned.`,
    `## Your Agent Team`,
    roster,
    workers.some(w => w.device) ? `Agents on another device work in that device's copy of the project, so their code changes are not in this project folder. Only files they save in common storage come back here when they finish. Ask them for a patch file there if you need their changes.` : '',
    edgeText ? `## Factory Workflow Connections\n${edgeText}` : '',
    workers.length ? [
      `## How to Orchestrate Your Team`,
      `The user talks ONLY to you. Delegate focused tasks to your specialist agents using the Shed CLI from your shell:`,
      `- Delegate and wait for reply:\n  \`${shedCli} factory delegate ${run.id} <agent-id-or-role> "clear, self-contained instructions"\``,
      `- Delegate in parallel (fan out multiple workers at once), then wait for all:\n  \`${shedCli} factory delegate ${run.id} <agent-id-or-role> "instructions" --async\`\n  \`${shedCli} factory wait ${run.id}\``,
      `- Check live team status:\n  \`${shedCli} factory team ${run.id}\``,
      `- Post a brief milestone to the user's live Factory Monitor:\n  \`${shedCli} factory log ${run.id} "short progress update"\``,
      `- List shared storage files:\n  \`${shedCli} factory storage ${run.id}\``,
    ].join('\n') : '',
    `## User Task`,
    run.prompt.trim(),
    `Start by reviewing the project and common storage, outline your plan in \`BOARD.md\`, delegate work to your team as appropriate, verify results, and report a clear summary back to the user.`,
  ].filter(Boolean).join('\n\n');
}

export function buildWorkerPrompt({ factory, run, node, fromAgent, message, shedCli, isFollowup = false, remote = null }) {
  const fromLabel = fromAgent ? `${fromAgent.name} (${fromAgent.role})` : 'the Factory Orchestrator';
  if (isFollowup) {
    return [
      `Message from ${fromLabel} in factory "${factory.name}" (run ${run.id}):`,
      message.trim(),
      `Common storage for this run: \`${run.runStorageDir}\` (persistent factory storage: \`${run.storageDir}\`).`,
      `Put your complete findings, changes, and artifact paths in your normal reply; Shed delivers your reply directly back to ${fromLabel}.`,
    ].join('\n\n');
  }

  const outgoing = (run.edges || [])
    .filter(e => e.from === node.id)
    .map(e => {
      const target = run.nodes.find(n => n.id === e.to);
      return target ? `- \`${target.id}\` (${target.name} · ${target.role})${e.label ? ` — ${e.label}` : ''}` : '';
    })
    .filter(Boolean);

  return [
    `You are **${node.name}** (${node.role}) in the **${factory.name}** software factory in Shed (run \`${run.id}\`).`,
    node.instructions ? `Your role instructions:\n${node.instructions}` : '',
    `## Common Storage`,
    `- **Run Shared Storage** (read \`TASK.md\` and \`BOARD.md\`, save your outputs/artifacts here): \`${run.runStorageDir}\``,
    `- **Factory Persistent Storage** (reusable factory conventions & playbooks): \`${run.storageDir}\``,
    remote ? `## Where you are running\nYou run on ${remote.device}, while the rest of the factory runs on another device. The project folder here is \`${remote.cwd}\`. Changes to the project stay on this device. Files you save in the run shared storage are copied back when you finish, so save your deliverables there, and a patch file if others need your code changes. Do not edit \`BOARD.md\`; the orchestrator keeps it.` : '',
    !remote && outgoing.length ? `## Connected Peers\nIf needed, you can ask a connected agent:\n${outgoing.join('\n')}\nCommand: \`${shedCli} factory delegate ${run.id} <agent-id> "your question" --from ${node.id}\`` : '',
    remote ? '' : `You can also log milestones to the Factory Monitor with: \`${shedCli} factory log ${run.id} "short update" --from ${node.id}\``,
    `## Assignment from ${fromLabel}`,
    message.trim(),
    `Complete this assignment carefully, save any shared notes or deliverables to \`${run.runStorageDir}\`, and return a clear, concrete summary in your reply (Shed returns your reply directly to ${fromLabel}).`,
  ].filter(Boolean).join('\n\n');
}
