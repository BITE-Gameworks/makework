// The shortcuts every timeline has; a channel makes its own keymap from them, so people can rebind each.
import { historyKeys, type History } from "../../../core/history";
import type { KeyAction, Keymap } from "../../../core/keymap";
import type { Playback } from "./createPlayback";
import type { TimelineView } from "./createTimeline";

export const timelineKeys: KeyAction[] = [
  { id: "play", label: "Play or pause", keys: ["Space"] },
  { id: "split", label: "Split at the cursor", keys: ["S"] },
  { id: "split-all", label: "Split every track at the cursor", keys: ["Shift+S"] },
  { id: "trim-start", label: "Start the region at the cursor", keys: ["Q"] },
  { id: "trim-end", label: "End the region at the cursor", keys: ["W"] },
  { id: "duplicate", label: "Duplicate regions", keys: ["Mod+D"] },
  { id: "select-all", label: "Select all regions", keys: ["Mod+A"] },
  { id: "delete", label: "Delete regions", keys: ["Delete", "Backspace"] },
  { id: "delete-close", label: "Delete regions and close the gap", keys: ["Mod+Delete", "Mod+Backspace"] },
  { id: "delete-time", label: "Delete the selected time on every track", keys: ["Shift+Delete"] },
  { id: "loop", label: "Loop the selected range", keys: ["L"] },
  { id: "start", label: "Back to start", keys: ["Home"] },
  { id: "end", label: "To the end", keys: ["End"] },
  { id: "step-back", label: "One frame or step back", keys: [","] },
  { id: "step-forward", label: "One frame or step forward", keys: ["."] },
  { id: "deselect", label: "Clear the selection", keys: ["Escape"] },
  { id: "zoom-in", label: "Zoom in", keys: ["=", "Shift+=", "Num+"] },
  { id: "zoom-out", label: "Zoom out", keys: ["-", "Num-"] },
  { id: "nudge-left", label: "Nudge regions earlier", keys: ["ArrowLeft"] },
  { id: "nudge-right", label: "Nudge regions later", keys: ["ArrowRight"] },
];

export const timelineHints: [string, string][] = [
  ["Drag on the ruler", "Select a time range"],
  ["Shift while dragging", "Ignore snapping"],
  ["Alt + drag a region", "Copy it"],
  ["Ctrl + Shift + drag a region up or down", "Its volume"],
  ["Drag a region's edge / top corner dot", "Trim / fade"],
  ["Ctrl + drag a region", "Slip what it shows"],
  ["Ctrl + drag an edge where two meet", "Move the cut"],
  ["Alt + drag an edge", "Trim and close the gap"],
  ["Ctrl + scroll", "Zoom"],
];

// Runs the shortcut a key press on a timeline stands for.
export function timelineKeyDown(e: KeyboardEvent, keymap: Keymap, t: TimelineView, playback: Playback, history: History) {
  if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
  const edit = (work: () => Promise<unknown>) => () => { if (t.canEdit()) void work().catch(t.onError); };
  const actions: Record<string, () => void> = {
    play: playback.toggle,
    split: edit(() => t.split()),
    "split-all": edit(() => t.split(undefined, true)),
    "trim-start": edit(() => t.trimToCursor("trim-start")),
    "trim-end": edit(() => t.trimToCursor("trim-end")),
    "delete-close": edit(t.removeAndClose),
    "step-back": () => t.stepBy(-1),
    "step-forward": () => t.stepBy(1),
    duplicate: edit(t.duplicate),
    "select-all": () => t.setSelected(t.tracks().flatMap((track) => t.regionIdsOn(track.id))),
    delete: edit(t.remove),
    "delete-time": edit(t.rippleDelete),
    loop: () => t.setLoop(!t.loop()),
    start: () => { t.seek(0); t.scrollToStart(); },
    end: () => t.setCursor(t.end()),
    deselect: () => { t.setSelected([]); t.setRange(null); },
    "zoom-in": () => t.zoomTo(t.zoom() * 1.5),
    "zoom-out": () => t.zoomTo(t.zoom() / 1.5),
    "nudge-left": edit(() => t.nudge(-1)),
    "nudge-right": edit(() => t.nudge(1)),
  };
  const action = keymap.find(e);
  if (!action || !actions[action]) return historyKeys(history, t.onError)(e);
  e.preventDefault();
  t.focus();
  actions[action]();
}
