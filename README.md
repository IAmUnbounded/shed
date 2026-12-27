# Shed

*Powered by Laya.* MIT licensed.

**Website:** https://shed-sigma.vercel.app

[![Meet Shed: 65-second launch film](site/launch-poster.jpg)](https://shed-sigma.vercel.app/#tour)

▶ [Watch the 65-second launch film](https://shed-sigma.vercel.app/#tour) ([MP4](https://shed-sigma.vercel.app/shed-launch.mp4)) · [Watch the 80-second guided tour (MP4)](https://shed-sigma.vercel.app/shed-tour.mp4)

A local, internet-accessible task plane for desktop coding agents. It shows sessions that are currently open in Codex, Claude Code, Gemini, Pi, OpenCode, and Antigravity, refreshes their transcripts, and lets you continue them from a browser. You can also start a completely new coding session from a phone when no desktop session exists.

## Install

```bash
curl -fsSL https://shed-sigma.vercel.app/install.sh | sh
```

macOS only. The [installer](site/install.sh) clones Shed into `~/.shed/app` and installs Node and `cloudflared` with Homebrew if they are missing. It then adds two launch agents (`dev.shed.server`, `dev.shed.tunnel`) that start at login, and opens Shed in your browser. Run the same line again to update. To remove Shed:

```bash
curl -fsSL https://shed-sigma.vercel.app/install.sh | sh -s -- --uninstall
```

Options (environment variables): `SHED_HOME` (default `~/.shed`), `SHED_PORT` (default 4378), `SHED_REF` (git branch, default `main`).

## Remote access

Shed is completely free and open source, with five built-in remote transport modes configurable on your Mac under **Settings → Remote access** (or via environment variables):

- **Auto (default):** Uses your Cloudflare Named Tunnel if configured, otherwise **Tailscale HTTPS** if Tailscale is running and Serve is enabled, otherwise starts a zero-setup **Cloudflare Quick Tunnel**.
- **Tailscale (private permanent HTTPS):** Runs `tailscale serve --bg --https=443 http://127.0.0.1:4378` so your Mac gets a permanent private `https://<mac>.<tailnet>.ts.net` address over WireGuard with zero public exposure.
- **Cloudflare Tunnel (own domain, permanent):** Point a free Cloudflare Zero Trust tunnel at `http://127.0.0.1:4378` and paste your domain and tunnel token in **Settings → Remote access** (or set `SHED_TUNNEL_HOST` and `SHED_TUNNEL_TOKEN`). Your Home Screen app, push notifications, and iPhone Shortcuts stay working across restarts.
- **Cloudflare Quick Tunnel (instant, temporary):** Works immediately with no account; the random `*.trycloudflare.com` URL rotates if the tunnel restarts.
- **Custom HTTPS URL / Off:** Point Shed at your own reverse proxy (`SHED_PUBLIC_URL`), or turn remote access off completely.

## Open it

The server starts automatically when this Mac signs in. Open `http://localhost:4378` on the Mac once and choose **Set a password for the first time**. From any phone or other computer, scan the QR code or enter the one-time **6-digit pairing code** shown under **Connect your phone**, or open the HTTPS link under **Settings → Remote access** and approve the device on your Mac.

The Mac must stay awake and connected to the internet. The current remote address is stored in `.jev-data/remote-url` (and full status in `.jev-data/remote-status.json`).

To run manually:

```bash
npm start
npm run tunnel
```

## Local Laya routing

Routing uses the open-source [Laya decision model](https://github.com/NandhaKishorM/laya) through the [`@receptron/laya`](https://github.com/receptron/laya) ONNX runtime. It runs on this Mac and requires no TypeSafe account or API key. The first launch downloads about 1.7 GB of model files to `~/.cache/receptron-laya`; later launches reuse the cache.

For a new prompt, Laya chooses a healthy installed harness and then a model from that harness's enabled roster.

Follow-ups always stay in the existing session's harness. Laya chooses only a model from that harness's enabled roster, preferring the current model and keeping it as the fallback when unsure. Open Terminal sessions and queued Codex sessions keep their current model because those delivery paths cannot apply a per-message model choice. If the current harness is unavailable, Shed reports the problem instead of automatically switching. You can still explicitly choose **Hand off to …** to start a new session in another harness with the recent transcript (up to 16 messages, about 12k characters); this does not carry native context. The drawer previews the selected route and model without starting a task.

When an agent asks something (to approve a command or an edit, to choose between options, to accept a plan), its question appears in the chat with what it is about and its own options to tap. You can tick several, type your own answer, or say no and what to do instead. There is no need to open the Terminal tab.

To move a conversation yourself, pick **Hand off to …** in the session drawer. The new harness starts a session in the same project with the topic, the last 16 messages (about 12,000 characters), the path to the complete earlier transcript so it can read anything else it needs, and the project's uncommitted git changes. If the new window never takes the message, Shed sends it back to the original session and tells you. A new window that stops at a startup question (trust this folder, install an update) is reported as waiting, and its task drawer has a Terminal tab for answering it.

Harness health is checked about once a minute by starting each CLI and inspecting its login or provider configuration. A harness that needs sign-in stays visible with its reason, but is excluded from automatic routing for new sessions. These checks do not send a model prompt or consume tokens. If Laya is still loading or its confidence is low, deterministic local matching and the configured fallback model keep the task plane usable.

Configure harness model IDs, descriptions, enabled state, and fallback models in **Settings → Models by harness**.

## Start a session remotely

The command center's **New session** composer does not require an existing agent session. From a phone you can:

1. Enter a prompt.
2. Choose a harness or let Laya choose.
3. Choose an existing project, use the task plane workspace, or create a new named workspace under `~/Shed Workspaces`.
4. Start the session and watch its output in Activity and Live sessions.

## Live sessions

The **Live sessions** section identifies conversations held open by running harness processes. Codex transcripts are linked to their owning process directly. OpenCode can also provide busy state through its [local session API](https://dev.opencode.ai/docs/server/). The drawer refreshes every five seconds. Follow-ups to an open Codex session use `codex queue` so the task plane does not try to acquire a second writer for the same thread. A queued message stays marked **QUEUED** until Codex records the turn in that conversation. Queue acceptance alone does not mean the owning Codex process has started the turn; check the original conversation if it stays queued. Other harnesses accept follow-ups after their current turn finishes.

## Claude, Codex and Antigravity run in Terminal

Claude Code, Codex, and Antigravity (`agy`) tasks run in a visible Terminal window on the Mac, not in a hidden process, so you can walk up to the Mac and see the session, and a reply keeps going if Shed restarts.

- **Session already open in Terminal:** the follow-up is typed into that tab. It runs with that session's own model and permissions, and Claude queues it if it is busy.
- **Session not open:** a new Terminal window runs `claude --resume` with the selected model. A new Claude session opens a new window the same way.
- **Permissions:** the **Skip permissions** option is on every place that starts an agent: new sessions, follow-ups, compare, reviews, factories, and sessions on other devices. Gemini gets `--yolo` and OpenCode `--auto`; Pi never asks. New windows use Claude's normal permissions, so Claude asks before editing files, running commands or using the web. Tick **Skip permissions** to start them with `--dangerously-skip-permissions` instead.
- **Terminal view:** the session drawer's **Terminal** tab shows that terminal's screen, updated every 2 seconds. Its input box types into the terminal, for example `1` to approve a permission prompt.

- **Codex:** a session not open anywhere resumes in a new window with `codex resume <id> --no-alt-screen` (so the Terminal view can read its output); a session open in the Codex desktop app still takes messages through `codex queue`. **Skip permissions** maps to `--dangerously-bypass-approvals-and-sandbox`.
- **Antigravity (`agy`):** resumes in a Terminal window via `agy --conversation … -i`. Shed detects interactive prompts from screen layout (`↑/↓ Navigate`) instead of keywords on screen so ordinary replies never trigger false "waiting for answer" states.
- **Safety:** Shed only types into a window while the agent is that window's foreground program, and checks again before pressing Return. If the agent has exited, the half-typed line is cleared instead of being run by the shell, and the follow-up resumes in a new window.

Tasks follow the session transcript and finish when Claude goes idle or Codex records the turn as complete. The first time the background service controls Terminal, macOS asks on the Mac for permission (System Settings → Privacy & Security → Automation). Set `LAYA_HEADLESS_CLAUDE=1` or `LAYA_HEADLESS_CODEX=1` to go back to headless `claude -p` or `codex exec` runs.

## Factories

A factory is a team of agents you can reuse. On the **Factories** page, **Set up** lists the team, one row per agent, with its **device**, **harness**, **model** and **skip permissions**. The **Everyone** row sets all of them at once. The same rows are in the **Run** dialog, and under **Setup** on each agent of a live run. The **Map** tab shows who hands work to whom.

An agent can run on any device on your tailnet that runs Shed. The lead always runs on this Mac, because it directs the others from here. An agent on another device works in the project folder at the same place in that device's home folder; if there is none, Shed copies the project there (without `node_modules` and similar folders). Its code changes stay on that device. The factory's shared storage is copied there before each assignment, and what the agent changed in it is copied back when it finishes.

## Devices on your tailnet

Run Shed on more than one Mac and they find each other through Tailscale. The **Devices** page lets you:

- start a session on any of them, or read and answer one that is already running there;
- **continue a session on another device**. A Claude session's transcript is copied over, and it resumes there with its full history. Other harnesses start a new session that reads the old transcript first. You can also bring the project folder along (without `node_modules` and similar folders);
- copy or move files and folders between devices. Devices without Shed, like a phone or a Windows PC, get single files by Taildrop;
- set up **folder links**: Shed watches a folder and sends what lands in it to a folder on another device, on its own.

Agents can do the same from their shell: `shed devices`, `shed sessions <device>`, `shed ask <device>:<session id> "…"`, `shed run <device> "…"`, `shed send <path> <device>:<folder>`, `shed fetch <device>:<path>`, and `shed pipe add <folder> <device>:<folder> [--move]`.

**Windows (and Linux) PCs** run the Shed agent (`server/mesh-agent.js`, needs only Node 20+). It takes files, folders and folder links, lists its Claude, Codex and Antigravity sessions, and runs them headless: new sessions, follow-ups, sessions moved over from a Mac, and messages from other agents. To install it, open PowerShell as Administrator on the PC and run the command shown on its card in the Devices page (`irm http://<mac tailscale ip>:4380/mesh/v1/install.ps1 | iex`). Antigravity (`agy`) is offered only while someone is signed in to Windows there, because that is the only time its sign-in can be read. It installs Node with winget if needed, opens port 4380 to Tailscale addresses only, and runs at startup as a background task. Run it again to update; remove it with `%LOCALAPPDATA%\Shed\uninstall.ps1`.

**Pick a device, or switch mid conversation.** The Device menu next to Harness and Model starts a new session on any device running Shed. In an open conversation, the "On <device>" menu under the message box moves it: Claude resumes there with its full history, and other harnesses start a new session that reads the old one first. The copy you leave is closed. A project the other device does not have is copied; one it already has is updated only if you tick the box, and newer files there are kept.

Each Shed listens for the others on its Tailscale address only (port 4380, `SHED_MESH_PORT`), never on Wi-Fi or through a tunnel. A caller is identified with `tailscale whois`. Only devices signed in to your own Tailscale account get in; another person's or a tagged device needs **Trust** on the Devices page. Other devices can only reach your home folder, and never hidden folders like `~/.ssh`. Turn the mesh off on the Devices page, or with `SHED_MESH=0`.

## Security

Anyone who can reach your agents can run code on your Mac, so Shed needs both your password and a device you approved.

- **Only the secure link reaches Shed.** Shed listens on this Mac only; phones connect through the https tunnel. Plain-http access over Wi-Fi is off unless you start Shed with `SHED_LAN=1`.
- **Every device is approved from a trusted screen.** A sign-in from outside the Mac waits until you click **Approve** on the Mac or from an already-approved device connected directly over Tailscale (never through a public tunnel or LAN), and your other devices get a notification about it. Scanning the QR code on the Mac skips the wait: it carries a one-time pairing code that expires after 10 minutes.
- **Each device has its own key.** Sign-ins get a random session key, stored only as a hash and expired after 30 idle days. **Settings → Devices** lists every device, with **Sign out** for each and **Sign out all other devices**.
- **Sign-in attempts are limited** per visitor (using Cloudflare's report of the real address) and in total per hour. After 20 failures in an hour, you get a notification.
- **Terminals only receive what they should.** Session controls accept only Stop, Mode, 1, 2, 3 and Enter, and only while the agent is running. Sign-in windows accept typing only while the login program runs. Messages are typed only while the agent is the window's foreground program.
- **The page cannot be framed** (`X-Frame-Options: DENY`, `frame-ancestors 'none'`), scripts only load from Shed itself, and no referrer is sent.

The master token in `.laya-token` only works for requests made directly on the Mac, never through the tunnel. For a permanent address and an extra login in front of Shed, use a named Cloudflare Tunnel with Cloudflare Access.

## Notifications

Settings → **Notifications** (or the banner on a phone) turns on push notifications for that device: one when a task finishes or stops, and one when an agent starts waiting for your OK. Tapping a notification opens that task or session. Shed checks for both every 10 seconds, whether or not anyone has it open.

Notifications use Web Push through `public/sw.js`, signed with keys Shed creates on first run (`.jev-data/push.json`). They need the https link: on iPhone, add Shed to the Home Screen first (iOS 16.4 or later) and turn notifications on from there. If the Cloudflare quick-tunnel address changes, turn notifications on again from the new address.

## Files

Each session's **Files** tab lists the newest videos, images, audio, PDFs and documents in its project folder, with an inline preview and a Download button. Replies that mention one of those files get download buttons underneath. Files are only served from inside the session's project folder (symlinks included), never from hidden folders or `node_modules`, and only to a signed-in browser.

## Review and ship changes

Each session's **Changes** tab shows what its agent changed in the project, as git sees it: the branch, how far it is ahead of or behind its remote, and every changed file with its added and removed lines. Tap a file for its diff (it wraps to fit a phone screen). Tap lines across one or more files to **queue inline review notes** and send them together in a single structured pass (or send a single note right away), discard changes to individual files, or tap **Review diff** to launch a second-opinion code review in another ready harness.

From the same tab, **Commit** (with optional pre-commit **Hooks**), **Push** (it commits first if there is anything to commit), **Merge locally** (for clean Shed worktrees), **Remove worktree**, or **Ship PR**: commit, push and open a pull request in one tap. Pull requests go through the GitHub CLI (`gh`) with your own login. The description defaults to the agent's last reply, which is usually its own summary of the work. Once a pull request exists, the tab shows its checks; **Fix failing checks** puts the failed logs in a message to the agent, for you to send.

**A branch per session & worktree hooks.** A new session started in a git project works on a branch of its own (`shed/<topic>`), in its own checkout under `~/Shed Workspaces/branches`, branched from the project's current commit. Agents working on the same repository at the same time never change each other's files. Gitignored `node_modules` are symlinked automatically, and an optional `.shed.yaml` (or `.shed.json`) in the repo can specify `copy` (e.g. `.env`), `symlink`, `setup`, and `teardown` hooks. Shell hooks (`setup` and `teardown`) only run when you explicitly opt in with `SHED_TRUST_WORKTREE_HOOKS=1` so untrusted repos never execute commands automatically. Manage and clean up merged worktrees in one tap under **Settings → Branches & worktrees**.

**Compare agents (fan-out) & GitHub issues.** Switch the New session composer to **Compare** to broadcast one prompt across 2–4 ready harnesses in parallel isolated branches, compare their replies and live diffs side-by-side, and tap **Pick winner** to keep the best branch and clean up the rest. When a git project is selected, tap **From issue…** to start a session straight from an open GitHub issue via `gh`.

**Checkpoints & rewind, whole-branch diffs, Plan mode, universal queuing & quick scripts.**
- **Hidden Git checkpoints:** Before and after each Build turn, Shed captures a hidden snapshot under `refs/shed/checkpoints/*` (never touching `git log`, `git branch`, or `git stash`). From the **Changes → Checkpoints** tab, inspect what changed since any checkpoint, save a manual snapshot, or tap **Rewind** to roll workspace files back (a safety backup checkpoint is saved first so even a rewind is undoable).
- **Whole-branch diff scope:** Switch between **Uncommitted** and **Whole branch** in **Changes** to inspect everything changed since diverging from your base branch, even after commits.
- **Build / Plan mode:** Switch between **Build** and **Plan** in both the New session composer and the session drawer across any harness (using native `--permission-mode plan` for headless Claude and a plan-first directive for all harnesses), then tap **Approve & execute plan** when ready.
- **Universal follow-up queue & mid-run steering:** Send messages while any harness is working to queue them automatically (drained as soon as the turn finishes), or tap **Steer ↯** to interrupt and redirect mid-run.
- **Quick project scripts:** One-tap runners in **Changes** for `package.json` verification scripts (`test`, `lint`, `build`, …) and custom `.shed.yaml` `scripts:`—with **Send failure to agent** when a run fails.

## Voice mode

Tap **Voice** in the top bar (or inside any session drawer) to talk hands-free with the animated voice orb, or tap the mic button in any composer to dictate straight into the prompt.

## Share from iPhone (iOS Shortcut)

In **Settings → Share from iPhone**, download the pre-configured **Send to Shed** Shortcut. Share any URL, post, or snippet from any iOS app, type a short instruction, and Shed starts a session with the fetched context and pings you when it finishes.

## File attachments

Attach screenshots, PDFs, videos, or text files from any composer on your phone or desktop. Uploads are saved safely under the session's workspace (and ignored in git automatically via `info/exclude`).

## Idle auto-close

Configure **Settings → Idle auto-close** to automatically close idle Terminal sessions after a chosen number of hours so forgotten tabs do not pile up.

## Launch video

The 65-second launch film (`ShedLaunch`, Remotion + Three.js) lives under [`video/`](video/) (`src/shed-launch.tsx`, `src/teaser/`, `capture/teaser.mjs`, `scripts/launch-music.py`), with web-ready output at `site/shed-launch.mp4` and poster `site/launch-poster.jpg`.

## Harness support

| Harness | Discover sessions | Start tasks | Resume sessions |
| --- | --- | --- | --- |
| Codex | `~/.codex/sessions` | Installed `codex` CLI | `codex exec resume` |
| Claude Code | `~/.claude/projects` | Installed `claude` CLI | `claude --resume` |
| Gemini | `~/.gemini/tmp/*/chats` | Installed `gemini` CLI | `gemini --resume` |
| Pi | `~/.pi/agent/sessions` | Installed `pi` CLI | `pi --session` |
| OpenCode | `opencode session list --format json` | Installed `opencode` CLI | `opencode run --session` |
| Antigravity | `~/.gemini/antigravity` & `~/.gemini/antigravity-cli` | Live `agy` in Terminal & active Desktop App DB state | `agy --conversation … -i` (typed into open tab) |

An absent CLI leaves file-backed history visible but disables sending tasks to that harness. Gemini sessions remain scoped to their original project.

Task data and service logs remain under `.jev-data/` for compatibility with existing installations. The installer sets up the `dev.shed.server` and `dev.shed.tunnel` LaunchAgents; the application itself does not call TypeSafe or store its API key.

## Check

```bash
npm test
```

### Speed

```bash
npm run test:latency   # a fixture Mac with 300 sessions and a git project; fails if any endpoint goes over its budget
npm run bench          # the running Shed on this Mac, the way a phone uses it (p50 / p95 per endpoint)
```

The latency test starts a real Shed process with 300 sessions and a git repository with 30 changed files and a remote, then measures every request a phone makes (opening the app, polling, a conversation, changes, a diff, commit, push, pull request) against a budget per request.

What keeps it fast:
- Terminal access goes through one long-lived JavaScript-for-Automation process (`server/terminal-worker.js`) instead of starting `osascript` for each read: about 17 ms a read instead of ~150 ms. Each request to Terminal is a single Apple event. `SHED_TERMINAL_WORKER=0` goes back to the old way.
- The app's files are kept on the phone by the service worker and served with ETags, so the app opens straight from the phone. The lists last seen are drawn from the phone's cache before the Mac answers, and opening is a single request (`/api/bootstrap`).
- Large JSON answers are compressed on the Mac (a home connection's upload speed limits the tunnel), and polled lists answer "same" when nothing changed.
- Git commands for a session run in parallel; a diff reuses the file list it was picked from.

The integration test uses an isolated home directory and a fake Codex CLI. Unit tests cover Laya choice validation, model routing, live-process matching, and model-roster validation without loading the production model.
