// Panel buttons: buttons in the status bar for side panels the stock tab bar
// doesn't draw a button for (it only knows Files and Changes), plus a key
// command per panel: "panel-buttons.<panel>" in keys.json toggles it
// (Ctrl+Shift+G: Forgejo).
//
// Took over from the retired my-tabs clone, so the stock `tabs` can stay stock.
// The stock tab bar remembers the open panel per space for any panel listed in
// shared "workspace.panels", so list these there too.
import { View, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, theme, layout, nextCommand, shared, setShared, checking } from "herdr";

// [panel id (a child of the layout's "panel-body" stack), label, icon]
const PANELS = [["forgejo", "Forgejo", "mods/forgejo/forgejo.svg"]];

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function toggle(id) {
  const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
  if (!panel || !body?.children?.some((c) => c.id === id)) return;
  if (!panel.hidden && body.active === id) run("layout.hide", { id: "panel" });
  else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
}

export default class PanelButtons extends View {
  init(_props, cx) {
    // The stock tab bar keeps a panel per space only when it's listed here.
    if (!checking()) {
      const listed = shared("workspace.panels") ?? ["files", "changes"];
      const missing = PANELS.map(([id]) => id).filter((id) => !listed.includes(id));
      if (missing.length) setShared("workspace.panels", [...listed, ...missing]);
    }
    cx.spawn(async () => { for (;;) toggle(await nextCommand()); });
  }

  render() {
    const t = theme();
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    const have = PANELS.filter(([id]) => body?.children?.some((c) => c.id === id));
    return h_flex().size_full().px(6).gap(4).items_center().justify_end().bg(t.chrome).border_t(1).border_color(t.border)
      .children(have.map(([id, label, icon]) => {
        const on = panel && !panel.hidden && body?.active === id;
        return h_flex().id(`panel-${id}`).h(20).px(7).gap(5).flex_none().items_center().rounded(5)
          .text_size(11.8).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover)).on_click(() => toggle(id))
          .child(svg(icon).size(13)).child(label);
      }));
  }
}
