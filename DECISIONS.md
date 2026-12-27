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
