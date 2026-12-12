// Picks a font by name, each shown in itself.
import { Show, onMount } from "solid-js";
import { Icon } from "../../../theme/icons";
import Combobox from "../../../ui/Combobox";
import { canAskForFonts, fontFamilies, fontStack, loadInstalledFonts, lookForFonts } from "./fonts";

export default function FontField(props: { value: string; placeholder?: string; onCommit(family: string): void }) {
  onMount(() => void lookForFonts());
  return (
    <div class="canvas-font-field">
      <Combobox label="Font" placeholder={props.placeholder} suggestions={fontFamilies()} value={props.value}
        itemStyle={(f) => ({ "font-family": fontStack(f), "content-visibility": "auto", "contain-intrinsic-height": "auto 1.6em" })}
        onCommit={(family) => family.trim() && props.onCommit(family.trim())} />
      <Show when={canAskForFonts()}>
        <button class="icon-button" title="Use the fonts installed on this device" aria-label="Use the fonts installed on this device"
          onClick={() => void loadInstalledFonts().catch(() => {})}><Icon name="add" size={14} /></button>
      </Show>
    </div>
  );
}
