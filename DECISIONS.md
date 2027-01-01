## 2026-12-31 — Terminal tab lookup uses stable window IDs and skips non-terminal or disappearing windows
Why: Terminal can expose a window with no ID or tabs; iterating every window's tabs made all approvals targeting later windows fail with `-1728`. Reads, typing and cleanup now skip missing IDs and tolerate missing objects, while preserving other errors. The helper reads each window's TTYs by ID and rechecks the target TTY. Instead of: positional window references or pairing separate bulk window-ID and TTY snapshots by index.

## 2026-12-30 — Background Terminal reads go through the one long-lived helper, and a helper that keeps failing is retried slowly
Why: launching `osascript` per read (~270/min) likely led macOS to kill WindowServer, which ended every Terminal session. Never add a polling path that starts `osascript` each time.  Instead of: restarting a crashing helper on every read.

## 2026-12-29 — Non-host (device) sessions expose Terminal over the mesh: live Terminal.app on Mac peers, live stream + transcript logs on headless agents
Why: users opening sessions from another Mac on the tailnet should get the same live Terminal mirror, control keys, prompt line, and in-chat question cards as local sessions, while headless Windows/Linux agents (`mesh-agent.js`) have no Terminal.app PTY to read so they stream formatted CLI output (`stream-json` / `--json` + stderr) and JSONL tool/command activity logs (`server/terminal-log.js`) with `Stop` cancellation. Both share `/mesh/v1/s/:id/terminal` proxied through `/api/sessions/<device>:<id>/terminal` with versioned polling (`?v=`).  Instead of: hiding the Terminal tab for all remote sessions.

## 2026-12-29 — Isolated git worktrees live hidden in ~/.shed/worktrees and never appear as separate project folders
Why: users want git worktree isolation per session (`ownBranch` stays enabled by default, with a per-session `New branch` toggle in the composer), but should never see new folders multiplying in `~/Shed Workspaces/` or in Shed's project pickers/session labels. `sessionWorktree()` now creates checkouts under hidden `~/.shed/worktrees/` (with legacy `~/Shed Workspaces/branches/` still supported for cleanup/listing), `worktreeProject()` resolves each worktree session back to its real repo (`session.project`), and project pickers + UI labels group all worktree sessions under their real repo name.  Instead of: storing worktrees visibly under `~/Shed Workspaces/branches/` or listing worktree directories as separate projects in the UI.

## 2026-12-29 — File downloads use application/octet-stream + attachment, an in-app viewer with ← Back, and an HTML Safari download page for iOS PWAs
Why: sending viewable MIME types (`video/mp4`, `image/png`, `application/pdf`, `text/*`) or `target="_blank"` caused iOS Safari, standalone PWAs, and browsers to hijack the tab or open a dead tab with no Back button; furthermore, iOS `SFSafariViewController` stalls on a blank screen when its initial navigation returns `Content-Disposition: attachment` directly. Explicit downloads stream as `application/octet-stream` + RFC 5987 `attachment` in-place; PDFs/text open in an in-app viewer with `← Back`; iOS Home Screen standalone PWAs use Web Share API or a 10-minute `/api/download/:ticket` HTML landing page (`public/download.js`, inline media preview via `/preview`, explicit-tap `/file` download, Share/Save with progress, and Copy link) opened in `SFSafariViewController`.  Instead of: raw MIME `target="_blank"` download links or direct attachment URLs in `SFSafariViewController`.

## 2026-12-28 — Explicit harness and model selection in the UI (no Auto picker option)
Why: keeps harness and model choice explicit and predictable everywhere (Command Center, phone bar, follow-ups, Devices, Factories) by defaulting to the first ready harness and its configured default model.  Instead of: offering a `✦ Auto` option in UI harness/model dropdowns.

## 2026-12-28 — Tailscale-only remote access (no Cloudflare / trycloudflare tunnels)
Why: keeps all remote access private, permanent, and zero-public-exposure over WireGuard (`tailscale serve`), removes the `cloudflared` dependency and rotating `*.trycloudflare.com` URLs, and leaves `custom` reverse proxy and `off` as the only other modes.  Instead of: Cloudflare Quick Tunnels (`trycloudflare`) and Cloudflare Named Tunnels.

## 2026-12-28 — Deterministic local routing only (no local ONNX routing model)
Why: eliminates the 1.7 GB ONNX model dependency, preload overhead, and extra UI/API surface; Shed uses deterministic local topic/project matching (`server/router.js`), configured default models, and explicit handoffs.  Instead of: running a local ONNX decision model.

## 2026-12-27 — An agent's question replaces the message box in the chat, and is read from its Terminal screen
Why: a message can't be delivered while a question is open, and people should not need the Terminal tab. The screen is the one source all three harnesses share, and the answer has to be typed there anyway. An answer is typed only if the same question is still showing.  Instead of: buttons only in the Terminal tab, or reading each harness's transcript (used only for Codex questions that don't stop it).

## 2026-12-27 — Worktree shell hooks (.shed.yaml setup/teardown) require explicit opt-in
Why: prevents untrusted repositories from executing arbitrary commands automatically when creating or removing a worktree. Set `SHED_TRUST_WORKTREE_HOOKS=1` to enable them; `copy`/`symlink` remain confined to repo paths.  Instead of: running shell hooks unconditionally.

## 2026-12-27 — Remote factory tasks isolate shared storage per task
Why: keeps concurrent factory delegations running on another device from colliding or overwriting each other's staged storage under `Factory Storage/<factoryId>/<taskId>`.  Instead of: sharing one directory per run across tasks.

## 2026-12-26 — Switching a conversation's device closes the old copy, and copies files only when needed
Why: two open copies drift apart and block switching back. A project missing on the other device is copied; one already there is updated only if the person ticks the box, newer files there are kept, and git history is never mixed.  Instead of: always syncing the folder, which could overwrite work.

## 2026-12-26 — A factory's lead always runs on this Mac
Why: it directs the other agents with this Mac's `shed factory` command and the page reads its chat from here.  Instead of: letting it run on any device.

## 2026-12-26 — Code changes of a factory agent on another device stay there; only shared storage is copied back
Why: merging two copies of a project on its own could overwrite work.  Instead of: syncing the project folder both ways.

## 2026-12-26 — One copy of the project: ~/harness-router-web
Why: old session worktrees looked like separate projects. Remove a worktree once its branch is in main.
