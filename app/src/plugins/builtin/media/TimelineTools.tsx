// The tools that change a timeline's regions, in its bar or wherever the member put them (ui/ToolPalette).
import ToolPalette, { type ToolGroup } from "../../../ui/ToolPalette";
import type { ChannelContext } from "../../types";
import type { TimelineView } from "./createTimeline";
import type { Region } from "./regions";

// Shorter fades only keep a region from clicking.
const heardFade = 0.02;

const fadeSeconds = 1;
const mostGain = 4;

export default function TimelineTools(props: { ctx: ChannelContext; timeline: TimelineView; gapLabel: string; more?: ToolGroup[]; at: "bar" | "body" }) {
  const t = props.timeline;
  const run = (work: Promise<unknown>) => void work.catch(t.onError);
  const locked = () => !t.canEdit();
  const unpicked = () => locked() || !t.selected().length;
  const change = (label: string, icon: string, to: Parameters<TimelineView["adjust"]>[2]) => () => run(t.adjust(label, icon, to));
  const fade = (r: Region) => Math.min(fadeSeconds, r.length / 2);
  const louder = (by: number) => (r: Region) => ({ gain: Math.min(mostGain, r.gain * by) });
  const faster = (by: number) => (r: Region) => {
    const rate = Math.min(10, Math.max(0.1, r.rate * by));
    return { rate, length: r.length * r.rate / rate };
  };
  const groups: ToolGroup[] = [{ label: "Edit", items: [
    { id: "split", label: "Split", icon: "flip-h", key: "S", hint: "Cuts the regions in two at the cursor", disabled: locked, run: () => run(t.split()) },
    { id: "duplicate", label: "Duplicate", icon: "copy", key: "Ctrl+D", hint: "Puts a copy of the selected regions after them", disabled: unpicked, run: () => run(t.duplicate()) },
    { id: "delete", label: "Delete regions", icon: "delete", key: "Delete", disabled: unpicked, run: () => run(t.remove()) },
    { id: "delete-time", label: "Delete time", icon: "remove", key: "Shift+Delete", hint: "Takes the selected time out of every track and closes the gap", disabled: () => locked() || !t.range(), run: () => run(t.rippleDelete()) },
    { id: "gap", label: props.gapLabel, icon: "distribute-h", hint: "At the cursor: the selected range's length, or a bar", disabled: locked, run: () => run(t.insertGap(props.gapLabel)) },
  ] }, { label: "Change", items: [
    { id: "fade-in", label: "Fade in", icon: "sort-up", hint: "Starts the selected regions softly. Again to stop that", disabled: unpicked, run: change("Fade in", "volume", (r) => ({ fadeIn: r.fadeIn > heardFade ? 0 : fade(r) })) },
    { id: "fade-out", label: "Fade out", icon: "sort-down", hint: "Ends the selected regions softly. Again to stop that", disabled: unpicked, run: change("Fade out", "volume", (r) => ({ fadeOut: r.fadeOut > heardFade ? 0 : fade(r) })) },
    { id: "louder", label: "Louder", icon: "volume", disabled: unpicked, run: change("Louder", "volume", louder(1.25)) },
    { id: "quieter", label: "Quieter", icon: "volume-off", disabled: unpicked, run: change("Quieter", "volume", louder(0.8)) },
    { id: "faster", label: "Faster", icon: "play", hint: "Plays the selected regions a quarter faster", disabled: unpicked, run: change("Faster", "activity", faster(1.25)) },
    { id: "slower", label: "Slower", icon: "schedule", hint: "Plays the selected regions a fifth slower", disabled: unpicked, run: change("Slower", "activity", faster(0.8)) },
  ] }, ...(props.more ?? [])];
  return <ToolPalette view="timeline" at={props.at} groups={groups} openMenu={props.ctx.openContextMenu} />;
}
