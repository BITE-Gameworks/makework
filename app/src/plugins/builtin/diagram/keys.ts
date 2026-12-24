// The diagram view's shortcuts (core/keymap.ts), rebound from its Shortcuts panel.
import { createKeymap } from "../../../core/keymap";

export const diagramKeymap = createKeymap("diagram", "Diagrams", [
  { id: "pan", label: "Pan while held", keys: ["Space"] },
  { id: "deselect", label: "Deselect", keys: ["Escape"] },
  { id: "delete", label: "Delete", keys: ["Delete", "Backspace"] },
  { id: "group", label: "Group", keys: ["Mod+G"] },
  { id: "ungroup", label: "Ungroup", keys: ["Mod+Shift+G"] },
  { id: "zoom-in", label: "Zoom in", keys: ["=", "Shift+=", "Num+"] },
  { id: "zoom-out", label: "Zoom out", keys: ["-", "Num-"] },
  { id: "fit", label: "Fit diagram", keys: ["Shift+1"] },
]);

export const diagramHints: [string, string][] = [
  ["Ctrl + wheel", "Zoom"],
  ["Wheel", "Pan"],
];
