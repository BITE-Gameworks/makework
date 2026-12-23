import { createKeymap } from "../../../core/keymap";

export const soundKeymap = createKeymap("sound", "Audio", [
  { id: "play", label: "Play or pause", keys: ["Space"] },
  { id: "split", label: "Split at the cursor", keys: ["S"] },
  { id: "duplicate", label: "Duplicate regions", keys: ["Mod+D"] },
  { id: "select-all", label: "Select all regions", keys: ["Mod+A"] },
  { id: "delete", label: "Delete regions", keys: ["Delete", "Backspace"] },
  { id: "delete-time", label: "Delete the selected time on every track", keys: ["Shift+Delete"] },
  { id: "loop", label: "Loop the selected range", keys: ["L"] },
  { id: "start", label: "Back to start", keys: ["Home"] },
  { id: "end", label: "To the end", keys: ["End"] },
  { id: "deselect", label: "Clear the selection", keys: ["Escape"] },
  { id: "zoom-in", label: "Zoom in", keys: ["=", "Shift+=", "Num+"] },
  { id: "zoom-out", label: "Zoom out", keys: ["-", "Num-"] },
  { id: "nudge-left", label: "Nudge regions earlier", keys: ["ArrowLeft"] },
  { id: "nudge-right", label: "Nudge regions later", keys: ["ArrowRight"] },
]);

export const soundHints: [string, string][] = [
  ["Drag on the ruler", "Select a time range"],
  ["Shift while dragging", "Ignore snapping"],
  ["Alt + drag a region", "Copy it"],
  ["Ctrl + Shift + drag a region up or down", "Its volume"],
  ["Drag a region's edge / top corner dot", "Trim / fade"],
  ["Ctrl + scroll", "Zoom"],
];
