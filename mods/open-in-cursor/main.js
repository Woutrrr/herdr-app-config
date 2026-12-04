// Open in Cursor: a status-bar button that opens the focused pane's repo in the
// local Cursor, also when the space lives on another machine. A remote space opens
// as cursor://vscode-remote/ssh-remote+<ssh target><folder>, with the ssh target
// herdr-core itself uses for that machine (`hc machine ls`: "wouter-worker",
// "wouter@hetz-0.n43.dev"), so Cursor connects the same way hc does.
// Also "open-in-cursor.open" for keys.json (Ctrl+Shift+I) and the palette.
//
// The folder is the focused terminal's git root (a worktree's own root), else its
// cwd, else the space's folder, else that machine's home.
import { View, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, hc, home, theme, focused, spaces, notify, nextCommand } from "herdr";

const targets = new Map(); // machine name -> ssh target, from `hc machine ls`

async function sshTarget(machine) {
  if (!targets.has(machine)) {
    const r = await hc(["machine", "ls", "--json"]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || "hc machine ls failed");
    for (const m of JSON.parse(r.stdout).machines ?? []) targets.set(m.name, m.target || m.host || m.name);
  }
  return targets.get(machine) ?? machine;
}

async function folderToOpen(on) {
  const f = focused();
  const space = f && spaces().find((s) => s.id === f.space);
  let dir = f?.cwd || space?.folder || "";
  if (!dir) {
    const r = await exec("sh", ["-c", 'printf %s "$HOME"'], { on });
    dir = r.stdout.trim();
  }
  const git = await exec("git", ["-C", dir, "rev-parse", "--show-toplevel"], { on, timeout: 10000 }).catch(() => null);
  return git?.code === 0 && git.stdout.trim() ? git.stdout.trim() : dir;
}

// Hands a URL to the desktop: xdg-open on Linux, open on macOS.
async function openUrl(url) {
  const r = await exec(home().startsWith("/Users/") ? "open" : "xdg-open", [url]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `couldn't open ${url}`);
}

async function openInCursor() {
  try {
    const f = focused();
    const machine = (f && spaces().find((s) => s.id === f.space)?.machine) ?? null;
    const dir = await folderToOpen(machine);
    if (!dir) throw new Error("No folder to open.");
    if (machine) {
      const path = dir.startsWith("/") ? dir : `/${dir}`;
      await openUrl(`cursor://vscode-remote/ssh-remote+${await sshTarget(machine)}${encodeURI(path)}`);
    } else {
      const r = await exec("cursor", [dir]);
      if (r.code !== 0) throw new Error(r.stderr.trim() || "cursor failed");
    }
  } catch (e) {
    notify({ title: "Can't open in Cursor", body: String(e?.message ?? e), level: "error" });
  }
}

export default class OpenInCursor extends View {
  init(_props, cx) {
    cx.spawn(async () => { for (;;) if ((await nextCommand()) === "open") openInCursor(); });
  }

  render() {
    const t = theme();
    return h_flex().size_full().px(4).items_center().justify_end().bg(t.chrome).border_t(1).border_color(t.border)
      .child(
        h_flex().id("open-in-cursor").h(20).px(7).gap(5).flex_none().items_center().rounded(5)
          .text_size(11.8).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => openInCursor())
          .child(svg("mods/open-in-cursor/cursor.svg").size(13)).child("Cursor"),
      );
  }
}
