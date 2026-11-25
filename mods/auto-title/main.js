// Auto title: names tabs after the session title their coding agent puts in the
// terminal title (Claude Code's conversation title, Codex's thread name).
//
// It only touches a tab that nobody named, one still carrying a launcher default
// ("Claude Code", "Codex"), or one it named itself. Rename a tab and it stays
// yours; clear the name (rename to "") to hand it back.
//
// It draws nothing: the layout gives it a 0px block so it keeps running.
import { View, div } from "gpui-kit";
import { agents, spaces, machines, run, checking, knownAgents } from "herdr";

const STORE = "auto-title.owned"; // { [tabId]: name we set }
const MAX = 40;
const TICK_MS = 2000;
const DEFAULTS = new Set(["Claude Code", "Claude", "Codex", "Pi", "OpenCode", "Gemini", "Grok", "Agent", "Terminal"]);
// Spinners and status glyphs agents put in front of their title.
const LEAD = /^[\s\u2800-\u28ff✳✻✽✶✢✦·•*●◉◐◑◒◓⏺◇◆]+/u;
// Codex blinks this in front of the title while it waits on you.
const CODEX_ATTENTION = /^\[\s*[!. ]\s*\]\s*Action Required(\s*\|\s*)?/;

export function cleanTitle(agent) {
  let t = String(agent.title || "").replace(LEAD, "").trim();
  if (isCodex(agent)) {
    t = t.replace(CODEX_ATTENTION, "").replace(LEAD, "").trim();
    // Default items: <thread name> | <project>. No " | " means no name yet.
    const parts = t.split(" | ");
    if (parts.length < 2) return null;
    parts.pop();
    t = parts[parts.length - 1].trim();
  }
  t = t.replace(/\s*⑂$/u, "").trim();
  if (!t || generic(t, agent)) return null;
  return t.length > MAX ? t.slice(0, MAX - 1).trimEnd() + "…" : t;
}

function isCodex(agent) {
  return agent.app === "codex" || agent.program?.key === "codex";
}

function generic(t, agent) {
  if (DEFAULTS.has(t) || t === agent.program?.name || t === agent.program?.key) return true;
  if (/^(claude|codex|pi|opencode|gemini|grok|agy|bash|zsh|fish|sh|powershell(\.exe)?)$/i.test(t)) return true;
  // Shell prompts and paths: user@host:~/x, ~/x, /x, C:\x
  return /^\S+@\S+:/.test(t) || /^[~/]/.test(t) || /^[A-Za-z]:\\/.test(t);
}

// { owned: { [tabId]: name we set }, locked: { [tabId]: true } }. A tab is locked
// when you rename one we named; it unlocks when you clear its name.
function load() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) || "{}");
    if (v && typeof v.owned === "object") return { owned: v.owned, locked: v.locked || {} };
  } catch {}
  return { owned: {}, locked: {} };
}

export default class AutoTitle extends View {
  init(_props, cx) {
    if (checking()) return;
    ({ owned: this.owned, locked: this.locked } = load());
    this.pending = {}; // tabId -> { from, to }: renames sent but not seen yet
    this.seen = {}; // tabId -> title seen last tick (rename only once it holds)
    cx.spawn(async () => {
      try {
        for (const a of await knownAgents()) DEFAULTS.add(a.name);
      } catch {}
    });
    cx.timer.every(TICK_MS, () => this.sync());
  }

  sync() {
    const ready = new Set(machines().filter((m) => m.layout === "ready").map((m) => m.name));
    const byTab = new Map();
    for (const a of agents()) {
      if (!a.pane) continue; // parked or sub-agent without a pane
      const title = cleanTitle(a);
      if (title && !byTab.has(a.tab)) byTab.set(a.tab, title);
    }
    const live = new Set();
    let dirty = false;
    for (const space of spaces()) {
      if (!ready.has(space.machine)) {
        for (const tab of space.tabs) live.add(tab.id);
        continue;
      }
      for (const tab of space.tabs) {
        live.add(tab.id);
        if (!tab.named && this.locked[tab.id]) { delete this.locked[tab.id]; dirty = true; }
        const want = byTab.get(tab.id);
        if (!want) continue;
        const mine = this.owned[tab.id];
        const ours = tab.name === mine || this.pending[tab.id]?.from === tab.name;
        // A launcher default ("Claude Code") counts as unnamed, until you rename a tab we named.
        const claimable = !tab.named || ours
          || (!this.locked[tab.id] && mine === undefined && (DEFAULTS.has(tab.name) || tab.name === want));
        if (!claimable) {
          if (mine !== undefined) { delete this.owned[tab.id]; this.locked[tab.id] = true; dirty = true; }
          delete this.pending[tab.id];
          continue;
        }
        if (tab.name === want) {
          delete this.pending[tab.id];
          if (mine !== want) { this.owned[tab.id] = want; dirty = true; }
          continue;
        }
        const stable = this.seen[tab.id] === want;
        this.seen[tab.id] = want;
        if (!stable) continue;
        this.pending[tab.id] = { from: tab.name, to: want };
        this.owned[tab.id] = want;
        dirty = true;
        run("tab.rename", { id: tab.id, name: want });
      }
    }
    for (const map of [this.owned, this.locked]) {
      for (const id of Object.keys(map)) {
        if (!live.has(id)) { delete map[id]; dirty = true; }
      }
    }
    if (dirty) {
      try { localStorage.setItem(STORE, JSON.stringify({ owned: this.owned, locked: this.locked })); } catch {}
    }
  }

  render() {
    return div();
  }
}
