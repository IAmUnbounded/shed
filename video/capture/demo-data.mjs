// The demo world shown in the product reel: a developer ("maya") with six agents at work. Shapes match Shed's API.
const MARK = 'Message from another agent session, sent through Shed';
const HOME = '/Users/maya/code';
const models = JSON.parse(process.env.SHED_MODELS || 'null');

export const demo = {
  state() {
    const now = Date.now();
    const ago = minutes => new Date(now - minutes * 60000).toISOString();
    const s = (id, harness, title, project, liveState, minutes, extra = {}) => ({ id, nativeId:id.split(':')[1], harness, title, lastPrompt:title, cwd:`${HOME}/${project}`, currentModel:{ claude:'claude-opus-5-5', codex:'gpt-6-sol', gemini:'gemini-2.5-pro', opencode:'', pi:'', antigravity:'gemini-2.5-pro' }[harness], permissions:'default', updatedAt:ago(minutes), source:'desktop', liveState, tty:liveState === 'history' ? '' : `/dev/ttys00${Math.floor(Math.random() * 9)}`, ...extra });
    const sessions = [
      s('claude:web', 'claude', 'Make the checkout page load faster', 'web-app', 'working', 0),
      s('codex:api', 'codex', 'Add pagination to the orders API', 'orders-api', 'working', 1),
      s('antigravity:ui', 'antigravity', 'Refine onboarding empty states', 'orbit-web', 'working', 0),
      s('claude:mobile', 'claude', 'Fix the flaky login test', 'mobile-app', 'asking', 0),
      s('claude:bakery', 'claude', 'Build a landing page for my bakery', 'bakery-site', 'open', 3),
      s('gemini:ops', 'gemini', 'Summarise today’s error logs', 'ops', 'open', 8),
      s('opencode:docs', 'opencode', 'Write the API reference', 'docs', 'open', 12),
      s('claude:h1', 'claude', 'Why is the build slow?', 'web-app', 'history', 300),
      s('codex:h2', 'codex', 'Ship the onboarding emails', 'growth', 'history', 1500),
      s('claude:h3', 'claude', 'Set up CI for the monorepo', 'platform', 'history', 2900),
      s('gemini:h4', 'gemini', 'Compare three charting libraries', 'dashboard', 'history', 4400),
      s('codex:h5', 'codex', 'Migrate the users table to Postgres 17', 'orders-api', 'history', 7300),
      s('claude:h5-billing', 'claude', 'Refactor Stripe webhook verification', 'billing-api', 'open', 1, { hidden:true }),
      s('codex:billing-handoff', 'codex', 'Refactor Stripe webhook verification', 'billing-api', 'open', 0, { hidden:true }),
      s('claude:h6', 'claude', 'Draft the launch blog post', 'blog', 'history', 9000),
    ];
    const laptopSessions = [
      { id:'claude:bakery', nativeId:'bakery', harness:'claude', title:'Build a landing page for my bakery', lastPrompt:'Build a landing page for my bakery', cwd:'C:\\Users\\maya\\code\\bakery-site', currentModel:'claude-opus-5-5', permissions:'skip', updatedAt:ago(0), source:'agent', liveState:'open', tty:'', canEnd:false },
      { id:'antigravity:win', nativeId:'win', harness:'antigravity', title:'Verify Windows PowerShell installer', lastPrompt:'Verify Windows PowerShell installer', cwd:'C:\\Users\\maya\\code\\pulse-api', currentModel:'gemini-2.5-pro', permissions:'skip', updatedAt:ago(2), source:'agent', liveState:'working', tty:'', canEnd:true },
      { id:'codex:perf', nativeId:'perf', harness:'codex', title:'Profile SQLite cold-start on Windows', lastPrompt:'Profile SQLite cold-start on Windows', cwd:'C:\\Users\\maya\\code\\pulse-api', currentModel:'gpt-6-sol', permissions:'default', updatedAt:ago(34), source:'agent', liveState:'history', tty:'', canEnd:false },
    ];
    const exchanges = [
      { id:'ex2', from:'antigravity:ui', to:'codex:api', kind:'ask', status:'waiting', message:'Does GET /orders return a cursor on empty pages?', reply:'', error:'', createdAt:ago(0.4), answeredAt:null, taskId:'tx2' },
      { id:'ex1', from:'claude:web', to:'codex:api', kind:'ask', status:'answered', message:'Which port does the orders API listen on, and does it need an auth header?', reply:'Port 4378. Every request needs the X-Shop-Key header. I added it to the README.', error:'', createdAt:ago(2), answeredAt:ago(1.5), taskId:'tx1' },
      { id:'ex0', from:'claude:web', to:'codex:api', kind:'intro', status:'answered', message:'Agree on the checkout API shape before you change the client.', reply:'', error:'', createdAt:ago(6), answeredAt:ago(5), taskId:'tx0' },
    ];
    const tasks = [
      { id:'t1', title:'Make the checkout page load faster', status:'running', harness:'claude', sessionId:'claude:web', cwd:`${HOME}/web-app`, createdAt:ago(4), updatedAt:ago(0), delivery:'terminal', model:'opus', modelSource:'auto', routeSource:'auto', error:'' },
      { id:'t2', title:'Make the header sticky and add our opening hours', status:'completed', harness:'claude', sessionId:'claude:bakery', cwd:`${HOME}/bakery-site`, createdAt:ago(5), updatedAt:ago(3), delivery:'terminal', model:'', modelSource:'session', routeSource:'selected', error:'' },
      { id:'t3', title:'Add pagination to the orders API', status:'running', harness:'codex', sessionId:'codex:api', cwd:`${HOME}/orders-api`, createdAt:ago(9), updatedAt:ago(1), delivery:'terminal', model:'gpt-6-sol', modelSource:'auto', routeSource:'auto', error:'' },
    ];
    const comparisons = [{
      id:'cmp1', title:'Add a dark mode to the dashboard', prompt:'Add a dark mode to the dashboard, following the system setting', project:`${HOME}/dashboard`, status:'done', winnerTaskId:null, winnerHarness:null, createdAt:ago(18), updatedAt:ago(2),
      entries:[
        { harness:'claude', model:'opus', taskId:'tc1', sessionId:null, cwd:`${HOME}/Shed Workspaces/branches/dashboard-dark-mode-claude`, branch:'shed/dark-mode-claude', status:'completed', liveState:'history', output:'Added a `theme` store that follows `prefers-color-scheme`, dark tokens for every chart, and a toggle in the header. Contrast checked (AA).', error:'', cleaned:false,
          diff:{ filesCount:5, additions:214, deletions:37, files:[{ status:'M', path:'src/theme.ts' }, { status:'M', path:'src/charts/colors.ts' }, { status:'?', path:'src/components/ThemeToggle.tsx' }] } },
        { harness:'codex', model:'gpt-6-sol', taskId:'tc2', sessionId:null, cwd:`${HOME}/Shed Workspaces/branches/dashboard-dark-mode-codex`, branch:'shed/dark-mode-codex', status:'completed', liveState:'history', output:'Introduced CSS variables for both themes and swapped hard-coded colours. Charts read the variables at render time. 31 tests pass.', error:'', cleaned:false,
          diff:{ filesCount:9, additions:166, deletions:121, files:[{ status:'M', path:'src/styles/tokens.css' }, { status:'M', path:'src/charts/Line.tsx' }, { status:'M', path:'src/charts/Bar.tsx' }] } },
        { harness:'gemini', model:'pro', taskId:'tc3', sessionId:null, cwd:`${HOME}/Shed Workspaces/branches/dashboard-dark-mode-gemini`, branch:'shed/dark-mode-gemini', status:'completed', liveState:'history', output:'Added a Tailwind `dark:` variant to each component and a media-query fallback. The tooltip colours still need a pass.', error:'', cleaned:false,
          diff:{ filesCount:12, additions:98, deletions:64, files:[{ status:'M', path:'tailwind.config.js' }, { status:'M', path:'src/components/Card.tsx' }, { status:'M', path:'src/components/Tooltip.tsx' }] } },
      ],
    }];
    const releaseFactory = {
      id:'fac-release', name:'Release Squad', description:'Lead coordinates API, UI, and QA agents across your Mac and Windows laptop.',
      defaultCwd:`${HOME}/pulse-api`, ownBranch:true, storageCount:3, runCount:4, activeRuns:1,
      nodes:[
        { id:'n-lead', name:'Lead', role:'Orchestrator', device:'', harness:'claude', model:'opus', isOrchestrator:true, skipPermissions:false, instructions:'Break down the release, delegate to workers, and verify results.', x:340, y:36 },
        { id:'n-api', name:'API Dev', role:'Backend', device:'', harness:'codex', model:'gpt-6-sol', isOrchestrator:false, skipPermissions:true, instructions:'Implement endpoints and unit tests in pulse-api.', x:80, y:210 },
        { id:'n-ui', name:'UI Dev', role:'Frontend', device:'laptop', harness:'antigravity', model:'', isOrchestrator:false, skipPermissions:true, instructions:'Polish screens and verify Windows rendering.', x:340, y:210 },
        { id:'n-qa', name:'Reviewer', role:'QA', device:'laptop', harness:'claude', model:'sonnet', isOrchestrator:false, skipPermissions:true, instructions:'Audit diffs, run checks, and write RELEASE_NOTES.md.', x:600, y:210 },
      ],
      edges:[
        { id:'e1', from:'n-lead', to:'n-api', label:'endpoints' },
        { id:'e2', from:'n-lead', to:'n-ui', label:'UI pass' },
        { id:'e3', from:'n-lead', to:'n-qa', label:'audit' },
      ],
    };
    const releaseRun = {
      id:'run-release-1', factoryId:'fac-release', factoryName:'Release Squad', title:'Ship v2.4 release notes and Windows check', prompt:'Ship v2.4 release notes and verify Windows build',
      cwd:`${HOME}/pulse-api`, project:`${HOME}/pulse-api`, branch:'shed/release-v24', status:'running', orchestratorNodeId:'n-lead',
      activeDelegations:2, totalDelegations:3, latestActivity:'UI Dev (laptop): Verified Windows installer & wrote UI_CHECK.md.',
      createdAt:ago(18), updatedAt:ago(0.3), storageDir:`${HOME}/.shed/factories/fac-release/shared`, runStorageDir:`${HOME}/.shed/factories/fac-release/runs/run-release-1`,
      nodes:releaseFactory.nodes, edges:releaseFactory.edges,
      agents:[
        { nodeId:'n-lead', name:'Lead', role:'Orchestrator', harness:'claude', model:'opus', device:'', skipPermissions:false, isOrchestrator:true, status:'running', liveState:'working', sessionId:'claude:web', delegationCount:3, updatedAt:ago(0.3) },
        { nodeId:'n-api', name:'API Dev', role:'Backend', harness:'codex', model:'gpt-6-sol', device:'', skipPermissions:true, isOrchestrator:false, status:'completed', liveState:'open', sessionId:'codex:api', delegationCount:1, output:'Added rate-limit headers and passed 48 API tests.', updatedAt:ago(4) },
        { nodeId:'n-ui', name:'UI Dev', role:'Frontend', harness:'antigravity', model:'', device:'laptop', skipPermissions:true, isOrchestrator:false, status:'running', liveState:'working', remoteSessionId:'antigravity:win', delegationCount:1, output:'Checking Windows installer flow…', updatedAt:ago(0.5) },
        { nodeId:'n-qa', name:'Reviewer', role:'QA', harness:'claude', model:'sonnet', device:'laptop', skipPermissions:true, isOrchestrator:false, status:'standby', liveState:'standby', delegationCount:1, output:'Waiting for UI check to finish.', updatedAt:ago(6) },
      ],
      delegations:[
        { id:'d1', fromNodeId:'n-lead', fromName:'Lead', toNodeId:'n-api', toName:'API Dev', message:'Add rate-limit headers and confirm tests pass.', reply:'Done — 48/48 tests green.', status:'completed', createdAt:ago(14) },
        { id:'d2', fromNodeId:'n-lead', fromName:'Lead', toNodeId:'n-ui', toName:'UI Dev', message:'Verify the Windows installer and save UI_CHECK.md.', reply:'', status:'running', createdAt:ago(5) },
      ],
      logs:[{ id:'l1', at:ago(18), fromNodeId:'n-lead', fromName:'Lead', text:'Started Release Squad across mac and laptop.' }],
    };
    return { now, ago, sessions, laptopSessions, exchanges, tasks, comparisons, releaseFactory, releaseRun, approved:false, formAnswered:false, sent:null, uploads:0, extra:{}, shipped:false };
  },

  messages(state, id) {
    return [...demo.baseMessages(state, id), ...(state.extra[id] || [])];
  },

  baseMessages(state, id) {
    const { ago } = state;
    const m = (role, text, minutes) => ({ role, text, at:ago(minutes) });
    if (id === 'claude:bakery') return [
      m('user', 'Build a landing page for my bakery, Rise Bakery. Warm colours, today’s specials and an order-for-pickup button.', 14),
      m('assistant', 'Done. I built **index.html** for Rise Bakery:\n\n- A hero with today’s specials\n- An order-for-pickup form\n- A map to the shop\n\nI saved a screenshot as landing.png and a short walkthrough as preview.mp4.', 11),
      m('user', 'Make the header sticky and add our opening hours', 5),
      m('assistant', 'Updated **index.html**:\n\n- Sticky header with your logo\n- Opening hours: **Tue–Sun, 7am–3pm**\n- Checked it at phone width\n\nNew screenshot: landing.png', 3),
    ];
    if (id === 'codex:api') return [
      m('user', 'Add pagination to the orders API', 9),
      m('assistant', 'Added `cursor` and `limit` to **GET /orders**, with a default page size of 50. Tests pass (42).', 6),
      m('user', `${MARK}. It is the Claude session working on web-app ("Make the checkout page load faster"):\n\nWhich port does the orders API listen on, and does it need an auth header?\n\nAnswer in your normal reply; Shed passes your reply back to it.`, 2),
      m('assistant', 'Port **4378**. Every request needs the `X-Shop-Key` header. I added it to the README.', 1.5),
    ];
    if (id === 'claude:web') return [
      m('user', 'Make the checkout page load faster', 4),
      m('assistant', 'The checkout waits on three API calls in a row. I’ll batch them, but first I asked the **orders-api** session which port and headers it expects.\n\nIt says port 4378 with an `X-Shop-Key` header. Updating the client now.', 1),
    ];
    if (id === 'claude:mobile') return [
      m('user', 'Fix the flaky login test', 3),
      m('assistant', 'The test races the session cookie. Waiting for the cookie before the redirect should fix it.', 1),
      ...(state.approved ? [m('assistant', 'Applied the edit to **tests/login.test.js** and ran the suite — **14 passed**, 20 runs in a row.', 0)] : []),
    ];
    if (id === 'antigravity:ui') return [
      m('user', 'Refine onboarding empty states for orbit-web', 4),
      m('assistant', 'I audited the onboarding screens and found three empty states we can upgrade. Pick which ones you want first.', 1),
      ...(state.formAnswered ? [m('assistant', 'Got it — generating **No projects yet** and **No search results** empty states now, with live previews ready in Files.', 0)] : []),
    ];
    if (id === 'claude:h5-billing') return [
      m('user', 'Refactor Stripe webhook verification and add replay protection', 6),
      m('assistant', 'Updated `src/webhooks/stripe.ts` with signature verification and a 5-minute replay window. Next up: integration tests.', 3),
      m('assistant', '⚠️ **Usage limit reached** — Claude Code resets in 2h 14m.\n\nSwitch the agent below to **Hand off** with your full transcript and uncommitted git changes.', 0),
    ];
    if (id === 'codex:billing-handoff') return [
      m('user', 'Continue the webhook tests and fix any edge cases', 0.4),
      m('assistant', 'Picked up from **Claude Code** with the recent transcript and uncommitted diff in `billing-api`.\n\nAdded replay-window and invalid-signature tests — **18/18 passed**.', 0),
    ];
    const session = state.sessions.find(s => s.id === id);
    return session ? [m('user', session.title, 20), m('assistant', 'On it.', 19)] : [];
  },

  askQuestion(state, id) {
    if (id === 'claude:mobile' && !state.approved) {
      return {
        v:'ask-edit',
        question:{
          key:'q-edit-login',
          title:'Edit file · tests/login.test.js',
          question:'Do you want to make this edit to login.test.js?',
          detail:'12   await page.click("#sign-in");\n13 - expect(page.url()).toBe("/home");\n13 + await page.waitForResponse(/auth/);\n14 + expect(page.url()).toBe("/home");',
          deny:2,
          options:[
            { label:'Yes', description:'Apply this edit once' },
            { label:'Yes, allow all edits during this session' },
            { label:'No' },
          ],
        },
      };
    }
    if (id === 'antigravity:ui' && !state.formAnswered) {
      return {
        v:'ask-form',
        question:{
          key:'q-onboard-form',
          title:'Onboarding empty states',
          question:'Which empty states should I generate first?',
          multi:true,
          steps:[{ label:'Scope', done:true }, { label:'States', done:false }],
          options:[
            { label:'No projects yet', description:'Quick-start card with templates', checked:true },
            { label:'No search results', description:'Clear filters + recent items', checked:false },
            { label:'Offline / reconnecting', description:'Tailscale status + retry', checked:false },
            { label:'Other', text:true },
          ],
        },
      };
    }
    return { v:`ask-none-${id}-${state.approved}-${state.formAnswered}`, question:null };
  },

  terminal(state) {
    if (state.approved) return { tty:'/dev/ttys006', menu:null, text:[
      '⏺ The test races the session cookie. Waiting for the',
      '  cookie before the redirect should fix it.', '',
      '⏺ Update(tests/login.test.js)',
      '  ⎿  Updated tests/login.test.js with 4 additions and 1 removal', '',
      '⏺ Bash(npm test -- login)',
      '  ⎿  PASS tests/login.test.js (14 tests)', '',
      '⏺ The login test is stable now: 14 passed, 20 runs in a row.', '',
      '──────────────────────────────────────────',
      '❯ ',
      '──────────────────────────────────────────',
      '  ⏵⏵ accept edits on · ctx 18%',
    ].join('\n') };
    return { tty:'/dev/ttys006', text:[
      '⏺ The test races the session cookie. Waiting for the',
      '  cookie before the redirect should fix it.', '',
      '⏺ Update(tests/login.test.js)', '',
      '╭──────────────────────────────────────────╮',
      '│ Edit file                                │',
      '│ tests/login.test.js                      │',
      '│  12   await page.click("#sign-in");      │',
      '│  13 - expect(page.url()).toBe("/home");  │',
      '│  13 + await page.waitForResponse(/auth/);│',
      '│  14 + expect(page.url()).toBe("/home");  │',
      '╰──────────────────────────────────────────╯',
      ' Do you want to make this edit to login.test.js?',
      ' ❯ 1. Yes',
      '   2. Yes, allow all edits during this session',
      '   3. No, and tell Claude what to do differently',
    ].join('\n'), menu:{ options:['1. Yes', '2. Yes, allow all edits during this session', '3. No, and tell Claude what to do differently'], current:0 } };
  },

  files(state, id) {
    const { ago } = state;
    if (id !== 'claude:bakery') return { root:'project', files:[] };
    return { root:'bakery-site', files:[
      { path:'out/preview.mp4', size:1254000, modifiedAt:ago(3), kind:'video' },
      { path:'out/landing.png', size:246000, modifiedAt:ago(3), kind:'image' },
      { path:'docs/menu.pdf', size:96000, modifiedAt:ago(40), kind:'pdf' },
    ] };
  },

  changes(state, id) {
    if (id !== 'claude:mobile') return { repo:false };
    const base = { repo:true, root:`${HOME}/Shed Workspaces/branches/mobile-app-fix-flaky-login-test`, worktree:true, branch:'shed/fix-flaky-login-test', detached:false, head:{ sha:'a1c9e42', subject:'Add login retry banner', date:state.ago(90) }, more:0, scope:'uncommitted' };
    if (state.shipped) return { ...base, upstream:'origin/shed/fix-flaky-login-test', ahead:0, behind:0, head:{ sha:'7f3b2d0', subject:'Fix the flaky login test', date:state.ago(0) }, files:[], additions:0, deletions:0 };
    const files = [
      { path:'tests/login.test.js', status:'M', binary:false, additions:4, deletions:1 },
      { path:'src/auth/session.ts', status:'M', binary:false, additions:12, deletions:3 },
      { path:'src/auth/waitForCookie.ts', status:'?', binary:false, additions:18, deletions:0 },
    ];
    return { ...base, upstream:'', ahead:0, behind:0, files, additions:34, deletions:4 };
  },

  diff(file) {
    const l = (t, o, n, text) => ({ t, ...(o ? { o } : {}), ...(n ? { n } : {}), text });
    if (file === 'tests/login.test.js') return { path:file, status:'M', binary:false, truncated:false, hunks:[{ header:'@@ -9,7 +9,10 @@', context:"test('signs in and lands on home'", lines:[
      l(' ', 9, 9, "test('signs in and lands on home', async ({ page }) => {"),
      l(' ', 10, 10, "  await page.fill('#email', 'maya@example.com');"),
      l(' ', 11, 11, "  await page.fill('#password', process.env.TEST_PASSWORD);"),
      l(' ', 12, 12, "  await page.click('#sign-in');"),
      l('-', 13, 0, "  expect(page.url()).toBe('/home');"),
      l('+', 0, 13, "  // wait for the session cookie before checking the redirect"),
      l('+', 0, 14, "  await page.waitForResponse(/\\/api\\/auth/);"),
      l('+', 0, 15, "  await waitForCookie(page, 'session');"),
      l('+', 0, 16, "  expect(page.url()).toBe('/home');"),
      l(' ', 14, 17, '});'),
    ] }] };
    return { path:file, status:'M', binary:false, truncated:false, hunks:[{ header:'@@ -21,6 +21,15 @@', context:'export async function signIn', lines:[
      l(' ', 21, 21, 'export async function signIn(email, password) {'),
      l('-', 22, 0, '  const res = await fetch(AUTH_URL, post({ email, password }));'),
      l('+', 0, 22, '  const res = await fetch(AUTH_URL, post({ email, password }), { credentials: \'include\' });'),
      l('+', 0, 23, '  if (!res.ok) throw new AuthError(res.status);'),
      l(' ', 23, 24, '  return res.json();'),
    ] }] };
  },

  checkpoints(state) {
    const cp = (id, label, kind, commit, minutes) => ({ id, label, kind, commit, createdAt:state.ago(minutes) });
    return [
      cp('cp-0a1b2c', 'After: Fix the flaky login test', 'auto', '9e1f04a2c7', 0.5),
      cp('cp-1b2c3d', 'Before: Fix the flaky login test', 'auto', '4c7d2b9e10', 3),
      cp('cp-2c3d4e', 'Before trying a retry loop', 'manual', '1a0e93f7b2', 26),
      cp('cp-3d4e5f', 'After: Add login retry banner', 'auto', 'a1c9e42d55', 90),
    ];
  },

  respond(state, method, p, q, body) {
    const ok = value => ({ body:value });
    const live = state.sessions;
    if (p === '/api/events') return 'events';
    if (p === '/api/bootstrap') return ok({
      me:demo.respond(state, 'GET', '/api/me').body, sessions:state.sessions, sessionsV:'demo', tasks:state.tasks, exchanges:state.exchanges, tasksV:'demo',
      comparisons:state.comparisons, factoryRuns:[state.releaseRun], harnesses:demo.respond(state, 'GET', '/api/harness-health').body.harnesses, models,
    });
    if (p === '/api/factories') return ok({ factories:[state.releaseFactory], presets:[{ key:'lead', role:'Orchestrator', name:'Lead', isOrchestrator:true, defaultHarness:'claude' }, { key:'backend', role:'Backend', name:'API Dev', defaultHarness:'codex' }, { key:'frontend', role:'Frontend', name:'UI Dev', defaultHarness:'antigravity' }, { key:'qa', role:'QA', name:'Reviewer', defaultHarness:'claude' }], templates:[] });
    if (p === '/api/factories/fac-release/storage') return ok({ dir:'~/.shed/factories/fac-release/shared', files:[{ path:'PLAN.md', size:2400, editable:true }, { path:'API_SPEC.md', size:5800, editable:true }, { path:'RELEASE_NOTES.md', size:1900, editable:true }] });
    if (p === '/api/factory-runs') return ok({ runs:[state.releaseRun], v:'demo' });
    if (p === '/api/factory-runs/run-release-1') return ok({
      run:state.releaseRun,
      orchestrator:{ messages:[
        { role:'user', text:'Ship v2.4 release notes and verify the Windows installer.', at:state.ago(18) },
        { role:'assistant', text:'On it. I split the work across **mac** and **laptop**:\n\n- **API Dev** (Codex · mac): added rate-limit headers — 48/48 tests green.\n- **UI Dev** (Antigravity · laptop): verifying the Windows installer now.\n- **Reviewer** (Claude · laptop): on standby to audit diffs and draft `RELEASE_NOTES.md`.', at:state.ago(3) },
      ], task:null },
      storage:{ run:{ dir:'~/.shed/factories/fac-release/runs/run-release-1', files:[{ path:'UI_CHECK.md', size:1420, editable:true }] }, shared:{ dir:'~/.shed/factories/fac-release/shared', files:[{ path:'PLAN.md', size:2400, editable:true }, { path:'API_SPEC.md', size:5800, editable:true }, { path:'RELEASE_NOTES.md', size:1900, editable:true }] } },
      v:'demo',
    });
    if (p === '/api/mesh') return ok({
      tailscale:{ running:true, detail:'' },
      self:{ name:'mac', hostName:'mac', os:'macOS', enabled:true, listening:'100.64.0.10:4380', harnesses:['codex', 'claude', 'gemini', 'pi', 'opencode', 'antigravity'], live:7, home:'/Users/maya', kind:'full', installCommand:'irm http://100.64.0.10:4380/mesh/v1/install.ps1 | iex' },
      peers:[{ name:'laptop', hostName:'laptop', os:'windows', ip:'100.64.0.20', online:true, sameOwner:true, tagged:false, trusted:false, shed:true, kind:'agent', harnesses:['claude', 'codex', 'antigravity'], live:2, home:'C:\\Users\\maya' }],
      pipes:[{ id:'p1', source:'~/Desktop/To laptop', target:{ device:'laptop', path:'~/Shed Inbox' }, mode:'copy', every:30, enabled:true, sent:14, lastSentAt:state.ago(8), createdBy:'you' }],
    });
    if (p === '/api/mesh/d/laptop/sessions') return ok({ sessions:state.laptopSessions });
    if (p === '/api/mesh/d/mac/sessions') return ok({ sessions:state.sessions.slice(0, 8) });
    if (p.startsWith('/api/mesh/d/laptop/sessions/')) return ok({
      session:state.laptopSessions[0],
      messages:[...demo.baseMessages(state, 'claude:bakery'), { role:'assistant', text:'Continued on **laptop** with full history. Project files are ready in `C:\\Users\\maya\\code\\bakery-site`.', at:state.ago(0.2) }],
    });
    if (p === '/api/default-skip') return ok({ prefs:{} });
    if (p === '/api/branches') return ok({ ownBranch:true });
    if (p === '/api/autoroute') return ok({ prefs:{ off:[] } });
    if (p === '/api/comparisons') return ok({ comparisons:state.comparisons, v:'demo' });
    if (p.startsWith('/api/comparisons/')) return ok({ comparison:state.comparisons.find(c => c.id === decodeURIComponent(p.split('/')[3])) || state.comparisons[0] });
    if (p === '/api/remote') return ok({ config:{ mode:'tailscale' }, status:{ mode:'tailscale', state:'connected', url:'https://mac.tail1.ts.net', permanent:true, detail:'' }, capabilities:{ tailscale:{ running:true, url:'https://mac.tail1.ts.net', installed:true } }, lanUrl:'', canChange:true });
    if (p === '/api/me') return ok({ ok:true, local:false, device:'mac', lanEnabled:false, pendingDevices:[], phoneConnectedAt:state.ago(60 * 24 * 10), available:{ codex:true, claude:true, gemini:true, pi:true, opencode:true, antigravity:true }, hostname:'Mayas-MacBook-Pro', phoneUrl:'', remoteUrl:'https://mac.tail1.ts.net' });
    if (p === '/api/auth/status') return ok({ passwordConfigured:true, canSetup:false });
    if (p === '/api/harness-health') return ok({ harnesses:Object.fromEntries(['codex', 'claude', 'gemini', 'pi', 'opencode', 'antigravity'].map(h => [h, { installed:true, state:'ready', detail:'Ready', checkedAt:new Date().toISOString() }])) });
    if (p === '/api/models') return ok(models);
    if (p === '/api/settings') return ok({ local:false });
    if (p === '/api/connect') return ok({ url:'https://mac.tail1.ts.net', link:'https://mac.tail1.ts.net', secure:true, permanent:true, mode:'tailscale', state:'connected', qr:'', phoneConnectedAt:state.ago(60 * 24 * 10) });
    if (p === '/api/devices') return ok({ devices:[{ id:'d1', name:'iPhone · Safari', status:'approved', createdAt:state.ago(14400), lastSeenAt:state.ago(0), lastIp:'—', local:false, current:true }, { id:'d2', name:'This Mac · Chrome', status:'approved', createdAt:state.ago(20000), lastSeenAt:state.ago(30), lastIp:'—', local:true, current:false }] });
    if (p === '/api/pro') return ok({ active:false, domain:'shed.link', canChange:false });
    if (p === '/api/push') return ok({ publicKey:'BEPuJejDfeI48lzHBEeaHUiP73kyGxJMIm4XDSa9hl99a88oVanhF3hJGHMceaON0K435na3SvRsj8QyEEOIYhg', subscribed:true, devices:1, prefs:{ finished:true, asking:true } });
    if (p === '/api/share/settings') return ok({ keys:[{ id:'k1', name:'Send to Shed · iPhone', createdAt:state.ago(2000), lastUsedAt:state.ago(40), uses:12 }], cookiesBrowser:'', browsers:['', 'safari', 'chrome'], base:'https://mac.tail1.ts.net' });
    if (p === '/api/share/shortcut') return ok({ code:'demo', url:'https://mac.tail1.ts.net/api/share/download/demo' });
    if (p === '/api/autoclose') return ok({ prefs:{ enabled:true, hours:12 } });
    if (p === '/api/uploads' && method === 'POST') { state.uploads += 1; return { status:201, body:{ id:`u${state.uploads}`, name:['checkout-bug.png', 'spec.pdf', 'repro.mov'][state.uploads - 1] || 'file', size:[412000, 1126400, 3145728][state.uploads - 1] || 1000 } }; }
    if (p === '/api/sessions') return ok({ sessions:live, v:'demo' });
    if (p === '/api/tasks' && method === 'GET') return ok({ tasks:state.tasks, exchanges:state.exchanges, v:`demo${state.tasks.length}` });
    if (p === '/api/tasks' && method === 'POST') {
      const input = JSON.parse(body || '{}');
      const task = { id:'t-new', prompt:input.prompt, title:input.prompt, status:'running', harness:'claude', sessionId:null, cwd:`${HOME}/mobile-app`, createdAt:new Date().toISOString(), updatedAt:new Date().toISOString(), delivery:'terminal', tty:'/dev/ttys012', permissions:'default', model:'opus', modelSource:'auto', modelReason:'A tricky, flaky test needs careful reasoning, so Opus.', routeSource:'auto', routeReason:'Picked Claude Code: debugging a test in mobile-app, where Claude has been working.', output:'Opened a new Terminal window on the Mac (ttys012). Claude will ask there before using tools; answer from the Terminal view.', error:'' };
      state.tasks = [task, ...state.tasks];
      return { status:201, body:{ task } };
    }
    if (p.startsWith('/api/tasks/')) return ok({ task:state.tasks.find(t => t.id === decodeURIComponent(p.split('/')[3])) || state.tasks[0], v:'demo' });
    if (p === '/api/followup-preview') {
      const input = JSON.parse(body || '{}');
      if (input.followup && !['auto', 'stay'].includes(input.followup)) {
        return ok({ route:{ harness:input.followup, handoff:true, reason:'Carries recent transcript, full history path & uncommitted git diff.', source:'selected', model:input.model || 'gpt-6-sol', modelSource:'selected' } });
      }
      return ok({ route:{ harness:'claude', handoff:false, reason:'Stays in this session.', source:'auto', model:'', modelSource:'session' } });
    }
    if (p === '/api/exchanges/introduce') return { status:201, body:{ exchange:state.exchanges[2] } };
    const match = p.match(/^\/api\/sessions\/([^/]+)(?:\/(terminal|files|file|end|permissions|changes|diff|pr|checkpoints|scripts|queue))?$/);
    if (match) {
      const id = decodeURIComponent(match[1]);
      const session = live.find(x => x.id === id);
      if (match[2] === 'terminal') {
        if (method === 'POST') {
          if (id === 'antigravity:ui') state.formAnswered = true;
          else state.approved = true;
          return ok({ ok:true, question:null });
        }
        if (q?.get('ask') === '1') return ok(demo.askQuestion(state, id));
        return ok({ ...demo.terminal(state), v:state.approved ? 'b' : 'a' });
      }
      if (match[2] === 'files') return ok(demo.files(state, id));
      if (match[2] === 'changes') return ok({ ...demo.changes(state, id), v:state.shipped ? 'shipped' : 'open' });
      if (match[2] === 'diff') return ok(demo.diff(q?.get('path') || ''));
      if (match[2] === 'pr') return ok({ pr:state.shipped && id === 'claude:mobile' ? { number:42, url:'https://github.com/maya/mobile-app/pull/42', state:'OPEN', title:'Fix the flaky login test', draft:false, review:'', base:'main', branch:'shed/fix-flaky-login-test', checks:{ total:6, passed:5, failed:[], pending:1 } } : null });
      if (match[2] === 'checkpoints') return ok({ repo:id === 'claude:mobile', checkpoints:id === 'claude:mobile' ? demo.checkpoints(state) : [] });
      if (match[2] === 'scripts') return ok(id === 'claude:mobile' ? { scripts:[{ id:'test', name:'test', command:'npm test' }, { id:'lint', name:'lint', command:'npm run lint' }, { id:'build', name:'build', command:'npm run build' }], runs:{ test:{ name:'test', ok:true, code:0, durationMs:8400 }, lint:{ name:'lint', ok:true, code:0, durationMs:2100 } } } : { scripts:[], runs:{} });
      if (match[2] === 'queue') return ok({ items:[] });
      if (match[2] === 'file') return 'landing';
      if (!session) return { status:404, body:{ error:'Session not found.' } };
      return ok({ session:{ ...session, canEnd:session.liveState !== 'history' }, messages:demo.messages(state, id), v:`demo-${id}` });
    }
    return ok({ ok:true });
  },
};
