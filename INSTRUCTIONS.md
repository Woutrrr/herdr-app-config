# Herdr customizations

All customizations live in herdr-app's home (`~/.config/herdr-app` on Linux),
because herdr only loads mods from there. That folder is a git repo
(`git@github.com:Woutrrr/herdr-app-config.git`) that tracks only the personal
parts of herdr-app's home, so the same setup can be cloned on Windows too. Its
`.gitignore` lists them. Herdr's stock mods and layouts, app state, caches and
logs are ignored. Herdr replaces its stock files on every start, so personal
changes live in separate mods or in clones, never in stock files.

This file and `tools/sync.sh` are in the repo as well.
`~/Programming/herdr/herdr-app` links to them (and to the repo as `config`) so
they're easy to find.

The theme `themes/nord.json` is tracked because `settings.json` picks it and
herdr doesn't ship it.

## What's customized

### Mods

| Mod | What it does | Kind |
|---|---|---|
| `my-spaces` | Sidebar spaces list: stock `spaces` plus a "merged" marker on worktrees whose branch is in origin's default branch, repo favicons as space avatars, and dragging machine headers to reorder machines | clone of `spaces` |
| `panel-buttons` | Status-bar buttons for side panels the stock tab bar has no button for (Forgejo), plus a `panel-buttons.<panel>` key command per panel. Adds those panels to shared `workspace.panels` so the stock tab bar remembers them per space | own |
| `fork-agent` | Forks the focused pane's Claude Code session into a new tab of the same space (`claude --resume <id> --fork-session`) | own |
| `forgejo` | Forgejo side panel for git.paro.software: repo PRs with CI, review requests, assigned issues, inbox. Token in `~/.config/forgejo-token` | own |
| `usage-limits` | Status-bar usage meter for Claude, Codex, OpenCode, Pi and agy, with a detail panel | installed: [nozikov/herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits) as of 2026-12-08 (`862bff4`), unmodified (without its `test/`) |
| `auto-title` | Names tabs after their agent's session title. Leaves tabs you renamed alone. Draws nothing: it sits in a 0px block | own |
| `agent-resume` | Types `claude --resume` / `codex resume` into terminals that came back as plain shells after a reboot or herdr-core restart | installed: [thuanlm215/herdr-agent-resume](https://github.com/thuanlm215/herdr-agent-resume) 0.4.2, unmodified |
| `open-in-cursor` | Status-bar "Cursor" button (also Ctrl+Shift+I and the palette) that opens the focused pane's git root in the local Cursor. Remote spaces open over Remote-SSH (`cursor://vscode-remote/ssh-remote+<target><folder>`, with the machine's ssh target from `hc machine ls`) | own |

`agent-resume` and `usage-limits` are other people's published mods, tracked
here as installed so every machine gets the same version. Don't edit their
files: an update from upstream replaces them. Put settings in the layout's
block `props` instead (the two Claude accounts for `usage-limits` are there).
To update one, install the new release from its GitHub repo, check it with
`herdr-app check`, then commit and push. `agent-resume`'s installer keeps a
record, `mods/agent-resume/.agent-resume-install.json` (package, version and
file hashes), which is gitignored, so a fresh clone doesn't have it.

### Layout

`layouts/my-main.json` (the active layout) is a clone of the stock `main`
layout. It uses `my-spaces` in the sidebar and has a third side-panel tab for
`forgejo`. Its status row holds `usage-limits`, `open-in-cursor`, `panel-buttons` and a 0px
`auto-title`. The `usage-limits` block's `claudeAccounts` prop lists two Claude
accounts: work (`~/.claude`) and personal (`~/.claude-personal`, started with
`claude-personal`). Everything else is stock: the tab bar (`tabs`), the terminal and
space menus (`menu`).

### Keys (`keys.json`)

| Key | Action |
|---|---|
| Ctrl+Shift+G | Toggle the Forgejo panel |
| Ctrl+Shift+D | Fork agent (also "Fork agent" in the palette) |
| Ctrl+Shift+R | Resume agents |
| Ctrl+Shift+I | Open in Cursor |
| Ctrl+Shift+K | Picker |
| Alt+H/J/K/L | Move between panes |
| Alt+Shift+H/J/K/L | Swap panes |
| Alt+1–9 / Ctrl+1–9 | Select space / tab |
| Ctrl+Left/Right, Ctrl+Backspace | Word movement and delete in terminals |

### Outside this folder

- `~/.claude/settings.json` has two herdr hooks: herdr's own
  `herdr-agent-state.sh` (overwritten when herdr updates its integration) and
  `agent_resume.py hook claude`, which records which Claude session runs in
  which pane.
- `~/.claude-personal/settings.json` (personal Claude account) has copies of
  the same two hooks. A herdr integration update only rewrites the work
  copy, so check this one by hand after it.
- `~/.claude/skills/herdr-resume-agents/` is an older skill for resuming
  agents. The `agent-resume` mod covers the same ground.
- `~/.config/forgejo-token` holds the token for the `forgejo` mod. It's a
  secret, so it's not in this repo.

These hooks belong to the machine where Claude runs, so each machine that runs
agents needs its own copies.

## On Windows

Herdr runs on Windows too, from this same repo. To set it up:

1. Start herdr-app once so it creates its home folder, then in that folder:
   `git init`, `git remote add origin git@github.com:Woutrrr/herdr-app-config.git`,
   `git fetch`, `git checkout -f main`, `git branch -u origin/main`. The
   `.gitignore` leaves herdr's own files alone. Fetch `upstream` too
   (`git branch upstream origin/upstream`) so `sync.sh` can run.
2. Copy `~/.config/forgejo-token` to the same place under the Windows home.
3. Install herdr's Claude integration so it adds the `herdr-agent-state`
   hook, and add the `agent_resume.py hook claude` hook by hand (or with the
   mod's installer), pointing at this folder's `mods/agent-resume/agent_resume.py`.
   Do it for both Claude accounts.
4. Run `tools/sync.sh` from Git Bash. It needs `python3` on the PATH.

Known Linux assumptions in the mods, still to fix or check on Windows:

- `forgejo` and `open-in-cursor` open links with `xdg-open`. Windows needs
  `cmd /c start "" <url>`.
- `agent-resume` runs `python3` (on Windows often `python` or `py`), falls
  back to `~/.config/herdr-app` when `HERDR_APP_HOME` isn't set, and looks
  for `hc` in `~/.local/bin` when it isn't on the PATH.
- `usage-limits` runs shell helpers (`helpers/*.sh`); its CI covers Linux and
  macOS only.
- For the two upstream mods, report or fix these upstream rather than editing
  them here.

## After a herdr update

Herdr refreshes its stock mods when it starts. Then run:

```sh
~/Programming/herdr/herdr-app/sync.sh
```

It needs `main` checked out with no uncommitted changes. It copies the stock
files of every cloned mod onto the `upstream` branch and merges `upstream`
into `main`. Git applies herdr's changes and stops only where herdr and you
changed the same lines.

On a conflict:

1. Fix the files git lists. Herdr keeps running the last good version of a
   mod while its file is broken.
2. Check each mod you touched:
   `herdr-app check ~/.config/herdr-app/mods/<name>`
3. `git add -A && git commit` (in `~/.config/herdr-app`), then `git push`
4. `herdr-app status` should show `"errors": []`.

The layout isn't synced: herdr rewrites `my-main.json` in its own key order,
so a merge would mostly be noise. Compare it with `layouts/main.json` by hand
when the stock layout gains something you want.

## Changing things

- **Prefer a separate mod over a clone.** Most additions fit in their own mod:
  a status-row block, a popup opened with `mod.open:<name>`, a palette entry
  in `mod.json`, or a key command via `nextCommand()`. `panel-buttons` and
  `fork-agent` replaced the `my-tabs` and `my-menu` clones this way.
- **New mod:** create `mods/<name>/`, add `!/mods/<name>/` to `.gitignore`,
  and run `herdr-app check` on it.
- **New clone** (only when the change has to go inside a stock mod):
  1. `herdr-app do mod.clone '{"name":"x","as":"my-x"}'`
  2. Add `!/mods/my-x/` to `.gitignore` and commit the untouched clone.
  3. Run `sync.sh` once **before editing**, so the stock starting point is on
     `upstream`.
  4. Keep edits small and local: add new functions, don't reformat or reorder
     stock code. Every stock line you touch can conflict later.
- **Layout edits:** edit `layouts/my-main.json` directly. Avoid
  `herdr-app do layout.set`: it wipes the saved clicks in
  `layouts/.state/my-main.json` (sidebar and panel widths, list split, theme
  pick).
- Commit and push after each change, in `~/.config/herdr-app`. Git history is the rollback: the first commit
  still holds the retired `my-tabs`, `my-menu` and the old `my-spaces`.

## Open choices in `my-spaces`

- A space with an emoji in its name and a repo favicon shows the favicon. To
  let the emoji win, change the avatar condition in `row()`.
- The "merged" and favicon checks run outside stock's `AT_ONCE` limit on
  concurrent git checks. Each repeats at most every 5 minutes, but with many
  worktree spaces they all start together when the app launches.
