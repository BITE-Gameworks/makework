// The paint view's shortcuts (core/keymap.ts), rebound from its Shortcuts panel. Pen buttons and a drawing pad's
// buttons bind like keys.
import { chordLabel, createKeymap } from "../../../core/keymap";
import { maskTool, tools } from "./tools";

export const paintKeymap = createKeymap("paint", "Image", [
  ...[...tools, maskTool].map((t) => ({ id: `tool-${t.id}`, label: t.label, keys: [t.key], group: "Tools" })),
  { id: "erase-stroke", label: "Erase while pressed (pen eraser)", keys: ["Pen eraser"] },
  { id: "pick", label: "Pick a color while pressed", keys: ["Pen button"] },
  { id: "pan", label: "Pan while held", keys: ["Space", "Middle button"] },
  { id: "scale-brush", label: "Brush size: hold and move", keys: ["F"] },
  { id: "fade-brush", label: "Brush opacity: hold and move", keys: ["Shift+F"] },
  { id: "smaller", label: "Smaller brush", keys: ["["] },
  { id: "bigger", label: "Bigger brush", keys: ["]"] },
  { id: "save", label: "Save now", keys: ["Mod+S"] },
  { id: "swap-colors", label: "Swap colors", keys: ["X"] },
  { id: "default-colors", label: "Black and white", keys: ["D"] },
  { id: "new-layer", label: "New layer", keys: ["Mod+Shift+N"] },
  { id: "layer-above", label: "Layer above", keys: ["Alt+]"] },
  { id: "layer-below", label: "Layer below", keys: ["Alt+["] },
  { id: "merge-down", label: "Merge down", keys: ["Mod+E"] },
  { id: "copy", label: "Copy the selection or layer", keys: ["Mod+C"] },
  { id: "clear-layer", label: "Clear the selection or layer", keys: ["Delete", "Backspace"] },
  { id: "symmetry", label: "Symmetry on or off", keys: ["Alt+S"] },
  { id: "tiled", label: "Tiled view on or off", keys: ["Alt+T"] },
  { id: "onion", label: "Onion skin on or off", keys: ["Alt+O"] },
  { id: "group", label: "Group layers", keys: ["Mod+G"] },
  { id: "clip", label: "Clip to the layer below, or stop", keys: ["Mod+Alt+G"] },
  { id: "select-all", label: "Select all", keys: ["Mod+A"] },
  { id: "deselect", label: "Deselect, or cancel a move", keys: ["Mod+D", "Escape"] },
  { id: "invert-selection", label: "Select everything else", keys: ["Mod+I"] },
  { id: "apply", label: "Put down moved pixels", keys: ["Enter"] },
  { id: "zoom-in", label: "Zoom in", keys: ["=", "Shift+=", "Num+"] },
  { id: "zoom-out", label: "Zoom out", keys: ["-", "Num-"] },
  { id: "actual-size", label: "Actual size", keys: ["Shift+0"] },
  { id: "fit", label: "Fit the picture", keys: ["Shift+1"] },
]);

export const paintHints: [string, string][] = [
  ["Alt + click", "Pick a color with the brush or fill"],
  ["Alt + click", "Clone and heal: where to copy from"],
  ["Alt with dodge or burn", "The other of the two"],
  ["Shift / Alt when starting a selection", "Add to the selection / take from it"],
  ["Shift while drawing a shape", "Straight lines, squares and circles"],
  ["Move: drag a corner / the dot above", "Scale from the center / turn"],
  ["Shift while moving, scaling or turning", "One direction, keep the ratio, 15 degree steps"],
  ["Ctrl + wheel", "Zoom"],
  ["Wheel", "Pan (Shift: sideways)"],
  ["Ctrl + V", "Paste an image as a layer or a new picture"],
];

// "Brush (B)" for a tooltip, with the first key bound now.
export const withKey = (label: string, id: string) => {
  const key = paintKeymap.keysOf(id)[0];
  return key ? `${label} (${chordLabel(key)})` : label;
};
