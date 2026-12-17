// The button in a view that opens its shortcuts (ui/KeymapPanel) in the side panel, to look up and rebind. It sits at the
// top right of the view, left of the right pane's toggle.
import type { Keymap } from "../core/keymap";
import { Icon } from "../theme/icons";
import KeymapPanel from "../ui/KeymapPanel";
import { solidMount } from "./solid";
import type { ChannelContext } from "./types";

const panel = "shortcuts";

export default function ShortcutsButton(props: { ctx: ChannelContext; keymaps: Keymap[]; hints?: [string, string][] }) {
  const open = () => props.ctx.isSidePanelOpen(panel);
  return (
    <button class="icon-button" classList={{ on: open() }} title="Shortcuts" aria-label="Shortcuts" aria-expanded={open()}
      onClick={() => props.ctx.toggleSidePanel(panel, "Shortcuts", solidMount(() => <KeymapPanel keymaps={props.keymaps} hints={props.hints} />))}>
      <Icon name="keyboard" />
    </button>
  );
}
