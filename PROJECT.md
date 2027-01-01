# Shed (harness-router-web)
> Local web task plane for coding agents (Claude Code, Codex, Gemini, Pi, OpenCode, Antigravity), used from a phone or browser. Live, in daily use.

## What it is
Shows and continues agent sessions on this Mac and on other devices of the tailnet, starts new ones, and runs "factories" (reusable teams of agents). Public repo: github.com/IAmUnbounded/shed.

## Stack & layout
Plain Node (ES modules, no build step, no framework). Two dependencies (`qrcode`, `web-push`).
- `server/index.js`: HTTP API, task planning and starting, factory runs
- `server/factories.js`: factory blueprints, storage, prompts. `server/factory-remote.js`: factory agents on another device
- `server/mesh.js`, `mesh-api.js`: devices over Tailscale (port 4380). `mesh-agent.js`: headless agent for Windows/Linux (`terminal-log.js` formats live streams and transcripts). `agy.js`, `agy-helper.js`: Antigravity there
- `server/device-switch.js`: jobs that start a session on another device or move a conversation there (`/api/mesh/jobs`)
- `server/terminal.js`: types into and reads Terminal.app. `menu.js` reads the question on an agent's screen (`readQuestion`), `answer.js` types the answer, `public/ask.js` is the card that shows it
- `public/`: `app.js`, `factories.js`, `devices.js`, `theme.css`
- `bin/shed`: the CLI agents use. `site/`: website and installer. `video/`: promo videos (Remotion)

## How to run
- `npm install`, `npm start` (port 4378), `npm test`
- The live server is the launch agent `com.local.jev-task-plane`, which runs from `~/harness-router-web`. Restart: `launchctl kickstart -k gui/$(id -u)/com.local.jev-task-plane`. Terminal sessions keep going.
- Try changes beside it with another `PORT`, plus `SHED_DATA_DIR`, `SHED_FACTORIES_DIR`, `SHED_TOKEN` and `SHED_MESH=0`.

## Current state
- Factories: Team tab with device, harness, model and skip permissions per agent; same controls in the Run dialog and on live agents. Live runs include a `Files` tab (`/api/factory-runs/:id/files`) and clickable chat file chips matching normal session chat.
- Command center and Sessions have a device picker (All, this Mac, each other device running Shed). Picking one also makes new sessions start there; the composers have their own Device choice too.
- Remote sessions from other devices support the Terminal tab (`/mesh/v1/s/:id/terminal` proxied via `/api/sessions/<device>:<id>/terminal`): full Shed Mac peers mirror their live Terminal.app screen, control keys (`Stop`, `Mode`, `Enter`), prompt line, and in-chat question cards; headless Windows/Linux agents (`mesh-agent.js`) stream live run output (`claude --output-format stream-json --verbose`, `codex exec --json`, `agy` stream-json) and transcript tool/command logs (`server/terminal-log.js`) with `Stop` support.
- Session discovery and polling are hardened against transient glitches: Antigravity SQLite reads use a 2s busy timeout and fall back to the last good cache instead of caching empty results on lock contention; `parseCached` and `procs.js` retain last-good entries on mid-write/lsof hiccups with O(1) per-PID file lookup; mesh `hello()` tolerates busy peers and `loadRemoteSessions()` carries online peers across brief blips; frontend `refresh()` coalesces overlapping SSE/timer updates.
- An open conversation can switch device from its message box ("On mac" menu). Claude resumes with its full history; other harnesses start a new session that reads the old one. Not possible yet: attaching files when starting on or switching to another device, and switching between two devices that are both not this Mac when the project has to be copied.
- An agent's question (approval, choice, form, plan) is a card in the chat, in place of the message box while it is open; also in the Terminal tab, sign-in windows and for a factory's lead. Codex 0.180+ asks without stopping: those questions are messages with tappable options, read from its history.
- Skip permissions is offered everywhere an agent is started.
- Session-to-session talk (`↔ Talk to a session`, `shed sessions`, `shed ask`) supports open Claude, Codex, and Antigravity (`agy`) CLI sessions.
- Branch `shed/see-multiple-harness-router-folders-in` merged to `main`: security & bug audit complete across server, mesh, CLI, installers, frontend, phone layout, and service worker (all 166 tests passing incl. `test/security.test.js` and `test/files.test.js`; PII scrubbed).
- Launch video (`ShedLaunch`, 18 features, ~73.8 s — incl. in-chat approvals & multi-select option cards, mid-chat harness handoff when limits fill up, crisp front-on Software Factories, explicit harness/model pickers, Tailscale-only mesh, device switching, in-app file viewer) rendered to `video/out/shed-launch-teaser/shed-launch.mp4` (ignored by git) and encoded for web at `site/shed-launch.mp4` + `site/launch-poster.jpg`.
- Routing is purely local and deterministic (`server/router.js`); master token file is `.shed-token` (env vars: `SHED_DATA_DIR`, `SHED_TOKEN`, `SHED_HEADLESS_*`).
- File downloads stay in-place (`Content-Type: application/octet-stream` + RFC 5987 `attachment`, no `target="_blank"`), with an in-app PDF/text viewer (`← Back`) and iOS Home Screen PWA Share Sheet / 10-minute `/api/download/:ticket` HTML Safari download page (`/file` + ranged `/preview`, `public/download.js`).
- Remote access is Tailscale-based (`tailscale serve` private permanent HTTPS by default, plus optional `custom` HTTPS URL or `off`); Cloudflare / `trycloudflare` tunnels are removed.
- UI harness & model selectors (Command Center, Phone bar, Session follow-up, Devices, and Factories) list only real harnesses and models — no `Auto` option.
- Isolated git worktrees live hidden in `~/.shed/worktrees/` (never creating visible folders in `~/Shed Workspaces/`), sessions map back to their real repo (`session.project`), and project pickers/labels never list worktree folders as separate projects (`ownBranch` stays on by default with a per-session `New branch` toggle in the composer; legacy `~/Shed Workspaces/branches/` checkouts remain supported for cleanup).
- Not tried yet: Gemini `--yolo` and OpenCode `--auto` from Shed (neither was signed in on 2026-12-26).
- Terminal reads go through one long-lived helper (`server/terminal-worker.js`), fixed 2026-12-30. It had crashed at every start since `b7643d2`, so each read launched `osascript` twice (~270/min); macOS killed WindowServer for holding too many mach ports during such a burst, which logged the user out and ended every Terminal agent (the port leak per launch is inferred, not measured). A helper that dies 3 times without answering is now retried only after 30 s, growing to 10 min; reads use one-off `osascript` meanwhile.
- Terminal approvals/read/close skip windows with missing IDs and tolerate windows/tabs disappearing during lookup (2026-12-31). This fixes the reproduced `Can't get every tab of item 29 of every window (-1728)` approval failure. Both AppleScript and the read helper use stable window IDs. `npm test`: 180 passed; opt-in `SHED_TEST_TERMINAL=1 node --test test/terminal.test.js` also passed with the problematic window present.
- Known issue: "Live Antigravity drop" lines in `.jev-data/server.log` continued after `caa4599`; cause not yet known.

## Next steps
- Try for real: answering a factory lead's question on the Factories page (only its display was checked, on 2026-12-27).
- Update the Windows laptop agent (`laptop-ssl6l0sr`) when idle to pick up the Windows/mesh audit fixes.
- Try for real: switching a Codex conversation between devices, and copying a large project (only Claude with a tiny project was tested, on 2026-12-26).
- Allow attachments when starting on or switching to another device.

## Gotchas
- Terminal's `windows` collection can include an entry with no ID or tabs. Enumerate window IDs, skip missing IDs, and handle `-1728` per window/tab; never assume every window has tabs or align separate bulk ID/TTY lists by position.
- All Terminal agents ending in the same second usually means Terminal or the login session went away, not Shed or the agent. Check `log show` for `WindowServerExited` and compare the start time of `WindowServer` with the boot time.
- AppleScript always presses Return after typing. In a multi-choice question Return ticks a row in Claude but sends the whole form in Antigravity (Space ticks there), and a long typed answer lands as a paste that needs a second Return. Real screens of all of these are in `test/answer.test.js`; update them when a harness changes its layout.
- A Shed started for testing closes idle sessions like the live one does. Put `{"autoClose":{"enabled":false}}` in its data folder's `settings.json` first.
- Tell whether Antigravity is asking from its layout (the "↑/↓ Navigate" line in place of the input box, `antigravityAsking` in `server/menu.js`), never from words on screen: its replies contain them. Its footer says "esc to cancel" both while working and while asking.
- On Windows agy's sign-in sits in Credential Manager, which the Shed agent (a background task) and SSH cannot read. The scheduled task "Shed Antigravity helper" runs agy inside the signed-in Windows session instead. No helper or no sign-in: Antigravity is greyed out for that device.
- Phone styles are the "Phone layout" block at the end of `public/theme.css` (700px and below). There a live run shows Chat, Squad, Storage or Activity one at a time (`fState.phoneChat`). Check changes at 320 to 430px.
- Codex stops at "Hooks need review" when its hooks change, even with skip permissions. The agent looks stuck until someone answers in its Terminal window.
- `~/harness-router-web` is the only real copy. Folders under `~/Shed Workspaces/branches` are git worktrees Shed makes per session; their `node_modules` is a symlink to the main one.
- Data (tasks, settings, factories) is in `.jev-data/` of the main folder and ignored by git.
- A follow-up typed into an open terminal keeps that terminal's permissions; new ones need a restart of the agent.
- A live run's side panel is not redrawn while something in it is being edited. Set `fState.forceSide` for redraws the user asked for.
