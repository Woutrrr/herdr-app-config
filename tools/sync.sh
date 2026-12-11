#!/usr/bin/env bash
# Bring herdr's stock changes into the personal clones of its mods.
#
# Every tracked mod whose mod.json has `cloned_from: {name}` is a clone of that
# stock mod. The `upstream` branch holds the stock files as they were at each
# sync, under the clone's own folder name (with herdr's clone rewrites applied).
# This script commits the stock files herdr ships now onto `upstream`, then
# merges `upstream` into `main`: git applies herdr's changes and only stops
# where herdr and you changed the same lines.
#
# Lives in tools/ of the herdr-app config repo (also linked from
# ~/Programming/herdr/herdr-app) and works on the repo it sits in, on Linux or
# in Git Bash on Windows. Run it after herdr updates (herdr refreshes its stock
# mods on start):
#   ~/Programming/herdr/herdr-app/sync.sh
# After `mod.clone`-ing a new mod, run it once before editing the clone, so its
# stock starting point is on `upstream`.
set -euo pipefail

cd "$(dirname "$(readlink -f "$0")")/.."

[ "$(git branch --show-current)" = main ] || { echo "sync.sh: check out main first" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "sync.sh: commit or stash your changes first (git status)" >&2; exit 1; }
git rev-parse -q --verify refs/heads/upstream >/dev/null || { echo "sync.sh: no upstream branch" >&2; exit 1; }

version=$(herdr-app --version 2>/dev/null | awk '{print $2}')
wt=$(mktemp -d)
trap 'git worktree remove --force "$wt" >/dev/null 2>&1 || rm -rf "$wt"' EXIT
git worktree add -q "$wt" upstream

for manifest in $(git ls-files 'mods/*/mod.json'); do
  clone=$(basename "$(dirname "$manifest")")
  stock=$(python3 -c 'import json,sys; print((json.load(open(sys.argv[1])).get("cloned_from") or {}).get("name", ""))' "$manifest")
  [ -n "$stock" ] || continue
  if [ ! -d "mods/$stock" ]; then
    echo "warning: $clone is a clone of $stock, which herdr no longer ships" >&2
    continue
  fi
  rm -rf "${wt:?}/mods/$clone"
  mkdir -p "$wt/mods/$clone"
  # Herdr's own files: everything but the manifest (the clone's records
  # cloned_from) and what herdr generates into every mod folder.
  (cd "mods/$stock" && find . -type f ! -name mod.json ! -name jsconfig.json ! -name gpui-kit.d.ts ! -path './.*' ! -path './node_modules/*') |
    while read -r f; do
      mkdir -p "$wt/mods/$clone/$(dirname "$f")"
      cp "mods/$stock/$f" "$wt/mods/$clone/$f"
      # mod.clone rewrites the mod's own asset paths and self-opening overlay names.
      case "$f" in
        *.js) sed -i -e "s#mods/$stock/#mods/$clone/#g" -e "s#mod: \"$stock\"#mod: \"$clone\"#g" "$wt/mods/$clone/$f" ;;
      esac
    done
  echo "stock $stock -> upstream mods/$clone"
done

git -C "$wt" add -A
if git -C "$wt" diff --cached --quiet; then
  echo "upstream: no stock changes since the last sync"
else
  git -C "$wt" commit -q -m "Stock mods from herdr-app ${version:-unknown}"
  echo "upstream: committed stock mods from herdr-app ${version:-unknown}"
fi

if git merge --no-edit -m "Merge stock mods from herdr-app ${version:-unknown}" upstream; then
  echo "main: up to date with herdr's stock mods"
else
  echo
  echo "Conflicts: herdr and you changed the same lines. Fix the files git lists"
  echo "(herdr keeps running the last good version meanwhile), check each mod with"
  echo "  herdr-app check ~/.config/herdr-app/mods/<name>"
  echo "then: git add -A && git commit"
  exit 1
fi
