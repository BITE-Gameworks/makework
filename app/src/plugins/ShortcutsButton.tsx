// The button in a view that opens its shortcuts (ui/KeymapPanel) in the side panel, to look up and rebind. It sits in
// the bottom right corner of the view's work area (whose own pointer handling it keeps out of), or at the end of a bar along the view's bottom edge (`inBar`).
import type { Keymap } from "../core/keymap";
import { Icon } from "../theme/icons";
import KeymapPanel from "../ui/KeymapPanel";
import { solidMount } from "./solid";
import type { ChannelContext } from "./types";

const panel = "shortcuts";

export default function ShortcutsButton(props: { ctx: ChannelContext; keymaps: Keymap[]; hints?: [string, string][]; inBar?: boolean }) {
  const open = () => props.ctx.isSidePanelOpen(panel);
  return (
    <button class="icon-button" classList={{ on: open(), "mw-shortcuts-corner": !props.inBar, "mw-box": !props.inBar, "mw-shortcuts-end": props.inBar }} title="Shortcuts" aria-label="Shortcuts" aria-expanded={open()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => props.ctx.toggleSidePanel(panel, "Shortcuts", solidMount(() => <KeymapPanel keymaps={props.keymaps} hints={props.hints} />))}>
      <Icon name="keyboard" />
    </button>
  );
}
