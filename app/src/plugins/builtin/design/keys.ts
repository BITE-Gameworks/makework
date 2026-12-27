// The design view's shortcuts (core/keymap.ts), rebound from its Shortcuts panel.
import { chordLabel, createKeymap } from "../../../core/keymap";
import type { Tool } from "./editor";

export const designTools: { id: Tool; icon: string; label: string; key: string; hint: string }[] = [
  { id: "move", icon: "design-move", label: "Move", key: "V", hint: "Selects, moves and resizes layers" },
  { id: "hand", icon: "design-hand", label: "Hand", key: "H", hint: "Drag to look around" },
  { id: "frame", icon: "design-frame", label: "Frame", key: "F", hint: "Draws a frame to hold a screen or a part" },
  { id: "rect", icon: "design-rect", label: "Rectangle", key: "R", hint: "Draws a rectangle" },
  { id: "ellipse", icon: "design-ellipse", label: "Ellipse", key: "O", hint: "Draws a circle or an ellipse" },
  { id: "line", icon: "design-line", label: "Line", key: "L", hint: "Draws a straight line" },
  { id: "pen", icon: "design-pen", label: "Pen", key: "P", hint: "Places points one by one for exact curves" },
  { id: "pencil", icon: "design-pencil", label: "Pencil", key: "Shift+P", hint: "Draws freehand, smoothed into a curve" },
  { id: "text", icon: "design-text", label: "Text", key: "T", hint: "Click to write, or drag a box for it" },
  { id: "bone", icon: "design-bone", label: "Bone", key: "B", hint: "Adds a joint to pose and animate pictures" },
];

export const designKeymap = createKeymap("design", "Design", [
  ...designTools.map((t) => ({ id: `tool-${t.id}`, label: t.label, keys: t.id === "frame" ? [t.key, "A"] : [t.key] })),
  { id: "pan", label: "Pan while held", keys: ["Space"] },
  { id: "escape", label: "Back to Move, or deselect", keys: ["Escape"] },
  { id: "delete", label: "Delete", keys: ["Delete", "Backspace"] },
  { id: "select-all", label: "Select all next to it", keys: ["Mod+A"] },
  { id: "duplicate", label: "Duplicate", keys: ["Mod+D"] },
  { id: "enter", label: "Edit text, or select inside", keys: ["Enter"] },
  { id: "select-parent", label: "Select parent", keys: ["Shift+Enter"] },
  { id: "group", label: "Group", keys: ["Mod+G"] },
  { id: "ungroup", label: "Ungroup", keys: ["Mod+Shift+G"] },
  { id: "frame-selection", label: "Frame selection", keys: ["Mod+Alt+G"] },
  { id: "forward", label: "Bring forward", keys: ["Mod+]"] },
  { id: "backward", label: "Send backward", keys: ["Mod+["] },
  { id: "front", label: "Bring to front", keys: ["Mod+Shift+]"] },
  { id: "back", label: "Send to back", keys: ["Mod+Shift+["] },
  { id: "toggle-visible", label: "Show / hide", keys: ["Mod+Shift+H"] },
  { id: "toggle-locked", label: "Lock / unlock", keys: ["Mod+Shift+L"] },
  { id: "flip-x", label: "Flip horizontal", keys: ["Shift+H"] },
  { id: "flip-y", label: "Flip vertical", keys: ["Shift+V"] },
  { id: "rotate", label: "Rotate 90 degrees", keys: ["Alt+R"] },
  { id: "note", label: "Add a note", keys: ["N"] },
  { id: "create-component", label: "Create component", keys: ["Mod+Alt+K"] },
  { id: "detach", label: "Detach instance", keys: ["Mod+Alt+B"] },
  { id: "play", label: "Play", keys: ["Mod+Alt+Enter"] },
  { id: "nudge-left", label: "Nudge left", keys: ["ArrowLeft"] },
  { id: "nudge-right", label: "Nudge right", keys: ["ArrowRight"] },
  { id: "nudge-up", label: "Nudge up", keys: ["ArrowUp"] },
  { id: "nudge-down", label: "Nudge down", keys: ["ArrowDown"] },
  { id: "nudge-left-far", label: "Nudge left by 10", keys: ["Shift+ArrowLeft"] },
  { id: "nudge-right-far", label: "Nudge right by 10", keys: ["Shift+ArrowRight"] },
  { id: "nudge-up-far", label: "Nudge up by 10", keys: ["Shift+ArrowUp"] },
  { id: "nudge-down-far", label: "Nudge down by 10", keys: ["Shift+ArrowDown"] },
  { id: "zoom-in", label: "Zoom in", keys: ["=", "Shift+=", "Num+"] },
  { id: "zoom-out", label: "Zoom out", keys: ["-", "Num-"] },
  { id: "actual-size", label: "Actual size", keys: ["Shift+0", "Mod+0"] },
  { id: "fit", label: "Fit everything", keys: ["Shift+1"] },
  { id: "zoom-selection", label: "Zoom to selection", keys: ["Shift+2"] },
]);

// What can't be rebound: mouse gestures and keys held while dragging.
export const designHints: [string, string][] = [
  ["Pen: click / drag", "Corner point / curve"], ["Pen: click the first point", "Close the shape"],
  ["Pen: Enter, Esc or double click", "Finish an open path"], ["Pencil: end at the start", "Close the shape"],
  ["Double click a path", "Edit its points"], ["Ctrl while dragging a handle", "Move it alone"],
  ["Double click a point", "Corner / smooth"], ["Wheel", "Pan (Shift: sideways)"], ["Ctrl + wheel", "Zoom"],
  ["Ctrl + click", "Select deep inside"], ["Double click", "Edit text, or select inside"], ["Right click > Edit text", "Edit text"],
  ["Shift while dragging", "Keep ratio, straight lines, 15 degree turns"], ["Alt while resizing", "From the center"],
  ["Alt while moving", "No snapping"],
  ["Bone: drag on a frame", "Add a bone (on the picked one: a child)"], ["Bone: drag a bone", "Set it up; its layers stay"],
  ["Move: drag a bone", "Pose it; its layers follow"], ["Drag a bone's head", "Move it"],
  ["Right click a bone", "Subdivide, extend, connect, merge, mirror"], ["Animating: drag a bone", "Key it (or key the parameter being edited)"],
  ["Animating: drag the timeline", "Scrub"], ["Animating: drag a key", "Move it in time"],
  ["Splitting: click", "Add a corner; click the first to close the shape"], ["Mesh corners: Ctrl+click", "Add a corner"], ["Mesh corners: Alt+click", "Remove a corner"], ["Splitting: Delete", "Take the last corner away"], ["Ctrl + C / X / V", "Copy, cut, paste"], ["Play: Left arrow / R / Esc", "Back / restart / stop"],
];

export const keyLabel = (id: string) => chordLabel(designKeymap.keysOf(id)[0] ?? "");
