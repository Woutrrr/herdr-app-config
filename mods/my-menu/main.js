// Context menus (Herdr's items). Opened as a popup with
// props { tab: "pane" | "tab" | "space" | "global", target }.
// ↑/↓ move, Enter runs, Esc closes. An item is [label, command, args];
// a command "worktree" opens the worktree dialog instead.
// Personal copy of Herdr's `menu` (opened by my-spaces): a linked worktree's
// "Remove worktree" became "Close and remove worktree", next to Close.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, hc, notify } from "herdr";

// "Fork agent": Claude's /fork starts the copy as a background session, which
// reports no status, so Herdr never lists it. This forks the clicked pane's
// session into a new tab of the same space instead:
// `claude --resume <id> --fork-session`, run in the foreground.
const isClaude = (term) => term?.program?.key === "claude" || term?.report?.app === "claude-code";

// The Claude session running in a terminal: Claude writes
// ~/.claude/sessions/<pid>.json for each live process, so find the one whose
// process descends from the terminal's shell. Returns { sessionId, cwd }.
async function claudeSession(address) {
  const on = address.includes("/") ? address.split("/")[0] : null;
  const got = await hc(["get", address]);
  if (got.code !== 0) throw new Error(got.stderr.trim() || `hc get ${address} failed`);
  const term = JSON.parse(got.stdout);
  const windows = /^[A-Za-z]:[\\/]/.test(term.cwd ?? "");
  const r = windows
    ? await exec("powershell", ["-NoProfile", "-Command",
        'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }; "@@SESSIONS@@"; ' +
        'Get-ChildItem "$env:USERPROFILE\\.claude\\sessions\\*.json" | ForEach-Object { (Get-Content $_.FullName -Raw) -replace "\\r?\\n", "" }'],
        { on, timeout: 30000 })
    : await exec("sh", ["-c",
        'ps -eo pid=,ppid=; echo @@SESSIONS@@; for f in "$HOME"/.claude/sessions/*.json; do [ -f "$f" ] && tr -d "\\n" < "$f" && echo; done'],
        { on, timeout: 30000 });
  if (r.code !== 0) throw new Error(r.stderr.trim() || "couldn't read Claude's sessions");
  const [table, sessions = ""] = r.stdout.split("@@SESSIONS@@");
  const kids = new Map();
  for (const line of table.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (!pid) continue;
    if (!kids.has(ppid)) kids.set(ppid, []);
    kids.get(ppid).push(pid);
  }
  // Depth of each process under the terminal's own; the shallowest Claude wins
  // (a Claude started from inside another one sits deeper).
  const depth = new Map([[term.pid, 0]]);
  for (const q = [term.pid]; q.length; ) {
    const p = q.shift();
    for (const k of kids.get(p) ?? []) if (!depth.has(k)) depth.set(k, depth.get(p) + 1), q.push(k);
  }
  const found = sessions
    .split("\n")
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((s) => s?.sessionId && depth.has(s.pid))
    .sort((a, b) => depth.get(a.pid) - depth.get(b.pid));
  if (!found.length) throw new Error("No running Claude session found in this pane.");
  return { sessionId: found[0].sessionId, cwd: found[0].cwd || term.cwd };
}

function forkInto(address, session) {
  const pane = panes().find((p) => p.terminal === address);
  const space = pane && spaces().find((s) => (s.tabs ?? []).some((c) => c.id === pane.tab));
  const title = (terminals().find((t) => t.address === address)?.title ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
  run("tab.new", {
    ...(space ? { space: space.id } : {}),
    folder: session.cwd,
    name: `⑂ ${title || "fork"}`.slice(0, 40),
    argv: ["claude", "--resume", session.sessionId, "--fork-session"],
  });
}

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// A space's checkout: "main" (a repo's own), "linked" (a worktree), or null.
async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return common.stdout.trim() === `${top.stdout.trim()}/.git` ? "main" : "linked";
}

function items(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  switch (p.tab) {
    case "pane": {
      // A kept sub-agent can go back under its parent, still running.
      const all = terminals();
      const term = all.find((t) => t.address === tg.terminal);
      const parent = term?.parent && all.find((t) => t.address === term.parent);
      // Once they go to the program, Shift+right-click still opens this menu.
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      // A terminal shown outside a tab (a layout terminal block, a window) has
      // no pane to split, zoom or close: its pane is the block's id.
      const inTab = panes().some((pane) => pane.pane === tg.pane);
      return [
        ...(inTab
          ? [
              ["Split right", "pane.split", { direction: "right", pane: tg.pane }],
              ["Split down", "pane.split", { direction: "down", pane: tg.pane }],
              ["Zoom", "pane.zoom", { pane: tg.pane }],
            ]
          : []),
        ...(isClaude(term) ? [["Fork agent", "fork", { terminal: term.address }]] : []),
        ...(term
          ? [
              toProgram
                ? ["Use Herdr right-click menu", "terminal.right_click", { terminal: term.address, to: "menu" }]
                : ["Send right-clicks to pane", "terminal.right_click", { terminal: term.address, to: "program" }],
            ]
          : []),
        ...(parent ? [[`Send back to ${parent.name || parent.address}`, "terminal.park", { terminal: term.address }]] : []),
        ...(inTab ? [["Close pane", "pane.close", { pane: tg.pane }]] : []),
      ];
    }
    case "tab":
      return [
        ["Rename", "tab.rename", { id: tg.id }],
        ["New tab", "tab.new", { space: tg.space }],
        ["Close", "tab.close", { id: tg.id }],
      ];
    case "space":
      return [
        ["Rename", "space.rename", { id: tg.id }],
        ...(git ? [["New worktree", "worktree", { space: tg.id, action: "new" }], ["Open worktree", "worktree", { space: tg.id, action: "open" }]] : []),
        ["Close", "space.close", { id: tg.id }],
        // Herdr gives mods no way to step into space.close, so a worktree's folder
        // outlives a plain Close. This is the close that takes it along: the worktree
        // dialog closes the space, then removes the checkout (the branch stays).
        ...(git === "linked" ? [["Close and remove worktree", "worktree", { space: tg.id, action: "remove" }]] : []),
      ];
    default:
      return [
        ["New space", "space.new", {}],
        ["Keybinds", "app.help", {}],
        ["Theme: graphite", "app.theme", { name: "graphite" }],
        ["Theme: ink", "app.theme", { name: "ink" }],
        ["Theme: moss", "app.theme", { name: "moss" }],
        ["Theme: atom one dark", "app.theme", { name: "atom-one-dark" }],
      ];
  }
}

function menuIcon(command) {
  const name = command === "fork" ? "git-branch" : command.endsWith(".close") ? "x" : command.endsWith(".rename") ? "square-pen" : command.endsWith(".new") ? "plus" : command === "worktree" ? "git-branch" : command === "app.help" ? "terminal" : command === "app.theme" ? "settings" : command === "pane.split" ? "panel-right" : command === "pane.zoom" ? "square" : "terminal";
  return `mods/workspace-chrome/${name}.svg`;
}

// The key bound to a command, for the hint on the right.
function shortcut(name, args) {
  // `pane.split:right` binds pane.split with { direction: "right" }.
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return k ? k.keys : "";
}

export default class Menu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space);
    if (folder)
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
    // A Claude pane: look its session up now, so Fork agent is quick.
    const term = p?.tab === "pane" && terminals().find((t) => t.address === p.target?.terminal);
    if (isClaude(term)) {
      this.fork = { address: term.address, session: null, error: null, wanted: false };
      cx.spawn(async (cx) => {
        try { this.fork.session = await claudeSession(term.address); }
        catch (e) { this.fork.error = String(e?.message ?? e); }
        if (this.fork.wanted) this.finishFork();
        cx.notify();
      });
    }
  }

  // Runs once the menu item was chosen and the lookup is done.
  finishFork() {
    const f = this.fork;
    closeOverlay(props()?.overlay);
    if (f.session) forkInto(f.address, f.session);
    else notify({ title: "Can't fork agent", body: f.error ?? "No Claude session found.", level: "error" });
  }

  choose(i, cx) {
    const it = items(props(), this.git)[i];
    if (!it) return;
    if (it[1] === "fork") {
      // Still looking it up: say so, and finish when the lookup lands.
      this.fork.wanted = true;
      if (this.fork.session || this.fork.error) this.finishFork();
      else cx.notify();
      return;
    }
    closeOverlay(props()?.overlay);
    if (it[1] === "worktree") openOverlay({ mod: "worktree", kind: "dialog", ...(it[2].action === "open" ? { width: 560, height: 480 } : { width: 440, height: 260 }), props: it[2] });
    else run(it[1], it[2]);
  }

  render(cx) {
    const t = theme();
    const list = items(props(), this.git);
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(
        list.map((it, i) =>
          v_flex()
            .when(i > 0 && (it[1].endsWith(".close") || it[1] === "app.help" || (it[1] === "app.theme" && list[i - 1][1] !== "app.theme")), el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(h_flex()
            .id(`mi-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.choose(i, cx))
            .child(svg(menuIcon(it[1])).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().child(it[1] === "fork" && this.fork?.wanted ? "Finding session…" : it[0]))
            .child(div().text_size(11).text_color(t.dim).child(shortcut(it[1], it[2])))),
        ),
      );
  }
}
