# Personal herdr-app customizations

This folder's parent (`~/.config/herdr-app`) is a git repo that tracks only the
personal parts of herdr-app's home: see `../.gitignore` for the list. Herdr's
stock mods, app state and logs are ignored.

## Mods

| Mod | What | Stock? |
|---|---|---|
| `my-spaces` | Sidebar spaces list: stock `spaces` plus a "merged" marker on worktrees, repo favicons as avatars, and dragging machine headers to reorder | clone of `spaces` |
| `panel-buttons` | Status-bar buttons for side panels the stock tab bar has no button for (Forgejo), and `panel-buttons.<panel>` key commands | own |
| `fork-agent` | Forks the focused pane's Claude session into a new tab (`Ctrl+Shift+D`, palette "Fork agent") | own |
| `forgejo` | Forgejo side panel: PRs, reviews, issues, inbox | own |
| `usage-limits` | Status-bar usage meter for Claude, Codex, OpenCode, Pi, agy | own |
| `auto-title` | Names tabs after their agent's session title | own |
| `agent-resume` | Resumes agents after a reboot (`Ctrl+Shift+R`) | own |

The layout `layouts/my-main.json` is a clone of the stock `main` layout. It is
tracked but not synced: herdr rewrites it in its own key order, so stock
layout changes are best copied over by hand.

## Staying current with herdr

Avoid cloning stock mods where a separate mod can do the job (as
`panel-buttons` and `fork-agent` do for the retired `my-tabs` and `my-menu`
clones). For a clone that can't be avoided:

- The `upstream` branch holds herdr's stock files as of each sync, stored under
  the clone's folder name.
- After a herdr update, run `.upstream/sync.sh`. It commits the new stock files
  to `upstream` and merges them into `main`. Git applies herdr's changes and
  stops only where you and herdr edited the same lines.
- After `herdr-app do mod.clone '{"name":"x","as":"my-x"}'`, run `sync.sh`
  once before editing `my-x`, and add `my-x` to `../.gitignore`.
- Keep clone edits small and local (new functions, not reformatted stock
  code): every line you touch is a possible conflict later.
