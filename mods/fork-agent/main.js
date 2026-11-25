// Fork agent: opened by mod.open:fork-agent (Ctrl+Shift+D, or "Fork agent" in
// the palette) as a small popup. It forks the focused pane's Claude Code session
// into a new tab of the same space: `claude --resume <id> --fork-session`, run in
// the foreground. Claude's own /fork starts the copy as a background session,
// which reports no status, so Herdr would never list it.
//
// Took over from the retired my-menu clone, so the stock `menu` can stay stock.
import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, exec, hc, run, theme, props, closeOverlay, notify, focused, terminals, panes, spaces } from "herdr";

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const isClaude = (term) => term?.program?.key === "claude" || term?.report?.app === "claude-code";

// The Claude session running in a terminal: Claude writes
// <config dir>/sessions/<pid>.json for each live process, so find the one whose
// process descends from the terminal's shell. Every ~/.claude* config dir is
// searched, so a second account (CLAUDE_CONFIG_DIR=~/.claude-personal) is found
// too. Returns { sessionId, cwd, configDir }; configDir is null for ~/.claude.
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
        'ps -eo pid=,ppid=; echo @@SESSIONS@@; for f in "$HOME"/.claude*/sessions/*.json; do [ -f "$f" ] && printf "%s\\t" "${f%/sessions/*}" && tr -d "\\n" < "$f" && echo; done'],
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
    .map(sessionLine)
    .filter((s) => s?.sessionId && depth.has(s.pid))
    .sort((a, b) => depth.get(a.pid) - depth.get(b.pid));
  if (!found.length) throw new Error("No running Claude session found in this pane.");
  const { sessionId, cwd, configDir } = found[0];
  return { sessionId, cwd: cwd || term.cwd, configDir };
}

// One line of the sessions listing: "<config dir>\t<json>" on Linux and macOS,
// bare JSON on Windows (which only reads the default dir).
function sessionLine(line) {
  const tab = line.indexOf("\t");
  const dir = tab > 0 && !line.startsWith("{") ? line.slice(0, tab) : null;
  try {
    const s = JSON.parse(dir ? line.slice(tab + 1) : line);
    return { ...s, configDir: dir && !dir.endsWith("/.claude") ? dir : null };
  } catch {
    return null;
  }
}

// Fork under the account the session runs in: a session is only found again
// under its own config dir.
const forkArgv = (session) => [
  ...(session.configDir ? ["env", `CLAUDE_CONFIG_DIR=${session.configDir}`] : []),
  "claude", "--resume", session.sessionId, "--fork-session",
];

function forkInto(address, session) {
  const pane = panes().find((p) => p.terminal === address);
  const space = pane && spaces().find((s) => (s.tabs ?? []).some((c) => c.id === pane.tab));
  const title = (terminals().find((t) => t.address === address)?.title ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
  run("tab.new", {
    ...(space ? { space: space.id } : {}),
    folder: session.cwd,
    name: `⑂ ${title || "fork"}`.slice(0, 40),
    argv: forkArgv(session),
  });
}

export default class ForkAgent extends View {
  init(_props, cx) {
    this.text = "Finding the Claude session…";
    // A check runs init too; only a real opening may fork.
    if (checking()) return;
    const address = focused()?.terminal;
    const term = address && terminals().find((t) => t.address === address);
    cx.spawn(async () => {
      try {
        if (!isClaude(term)) throw new Error("The focused pane isn't running Claude Code.");
        forkInto(address, await claudeSession(address));
      } catch (e) {
        notify({ title: "Can't fork agent", body: String(e?.message ?? e), level: "error" });
      } finally {
        closeOverlay(props().overlay);
      }
    });
  }

  render() {
    const t = theme();
    return h_flex().id("fork-agent").w_full().h(40).px(14).gap(10).items_center()
      .rounded(10).bg(t.popover).border(1).border_color(t.border)
      .text_size(13).text_color(t.foreground)
      .children([
        div().w(12).text_color(t.accent).frames(SPIN, 80),
        div().flex_1().min_w(0).truncate().child(this.text),
      ]);
  }
}
