// The paint tools and their settings, kept on this device for every paint channel.
import { createStore } from "solid-js/store";
import { readJson, writeJson } from "../../../core/storage";
import { fluidDefaults } from "./fluid";
import { brushDefaults, type Modifiers } from "./modifiers";
import type { SelectMode } from "./selection";
import type { SymmetrySettings } from "./symmetry";
import type { GradientKind } from "../media/image/gradient";
import type { ShapeStyle } from "./objects";
import { noEffects, type TextStyle } from "./textArt";
import type { ToneRange } from "./tone";
import type { WarpMode } from "./warp";

export type Tool = "select" | "lasso" | "wand" | "move" | "brush" | "eraser" | "clone" | "heal" | "smudge" | "blur" | "sharpen" | "dodge" | "burn" | "warp" | "fill" | "gradient" | "picker" | "line" | "rect" | "ellipse" | "text" | "hand" | "mask";

export const toolGroups = ["Select", "Paint", "Retouch", "Shapes", "View"] as const;
export const tools: { id: Tool; label: string; icon: string; key: string; group: (typeof toolGroups)[number]; hint: string }[] = [
  { id: "select", label: "Select", icon: "paint-select", key: "M", group: "Select", hint: "Marks a box to paint in, move or copy" },
  { id: "lasso", label: "Lasso select", icon: "paint-lasso", key: "Q", group: "Select", hint: "Marks a part by drawing around it" },
  { id: "wand", label: "Select by color", icon: "paint-wand", key: "W", group: "Select", hint: "Marks pixels of a similar color" },
  { id: "move", label: "Move and transform", icon: "paint-move", key: "V", group: "Select", hint: "Moves, resizes and turns what is selected, or the layer" },
  { id: "brush", label: "Brush", icon: "paint-brush", key: "B", group: "Paint", hint: "Paints with any brush, also wet paint and patterns" },
  { id: "eraser", label: "Eraser", icon: "paint-eraser", key: "E", group: "Paint", hint: "Clears pixels with a brush" },
  { id: "clone", label: "Clone", icon: "paint-clone", key: "S", group: "Retouch", hint: "Paints with a copy of another spot" },
  { id: "heal", label: "Heal", icon: "paint-heal", key: "Shift+S", group: "Retouch", hint: "Covers a flaw with another spot, matched to its surroundings" },
  { id: "smudge", label: "Smudge", icon: "paint-smudge", key: "R", group: "Retouch", hint: "Drags colors along like a finger in wet paint" },
  { id: "blur", label: "Blur", icon: "paint-blur", key: "Shift+R", group: "Retouch", hint: "Softens what you go over" },
  { id: "sharpen", label: "Sharpen", icon: "paint-sharpen", key: "Y", group: "Retouch", hint: "Brings out the details you go over" },
  { id: "dodge", label: "Dodge (lighten)", icon: "paint-dodge", key: "Shift+D", group: "Retouch", hint: "Lightens what you go over" },
  { id: "burn", label: "Burn (darken)", icon: "paint-burn", key: "Shift+B", group: "Retouch", hint: "Darkens what you go over" },
  { id: "warp", label: "Warp", icon: "paint-warp", key: "Shift+W", group: "Retouch", hint: "Pushes, swells, pinches or twirls the picture like jelly" },
  { id: "fill", label: "Fill", icon: "paint-bucket", key: "G", group: "Paint", hint: "Fills an area of one color" },
  { id: "gradient", label: "Gradient", icon: "paint-gradient", key: "Shift+G", group: "Paint", hint: "Drag to blend from one color to the other" },
  { id: "picker", label: "Pick a color", icon: "paint-picker", key: "I", group: "Paint", hint: "Takes a color from the picture" },
  { id: "line", label: "Line", icon: "design-line", key: "L", group: "Shapes", hint: "Draws a straight line" },
  { id: "rect", label: "Rectangle", icon: "design-rect", key: "U", group: "Shapes", hint: "Draws a rectangle, with round corners if you like" },
  { id: "ellipse", label: "Ellipse", icon: "design-ellipse", key: "O", group: "Shapes", hint: "Draws a circle or an ellipse" },
  { id: "text", label: "Text", icon: "design-text", key: "T", group: "Shapes", hint: "Writes text, with effects and bends" },
  { id: "hand", label: "Hand", icon: "design-hand", key: "H", group: "View", hint: "Drag to look around" },
];

// Painting where an image model may change the picture, shown while image generation is on.
export const maskTool = { id: "mask" as const, label: "Mask for image generation", icon: "paint-mask", key: "Shift+M", group: "Paint" as const, hint: "Marks what an image model may change" };

// The tools that change the pixels there with a round brush: each has a size and strength.
export const retouchTools = ["smudge", "blur", "sharpen", "dodge", "burn", "clone", "heal", "warp"] as const;
export type RetouchTool = (typeof retouchTools)[number];

export interface ToolSettings {
  tool: Tool;
  // How long a string the brush and eraser are pulled along by, in pixels of the screen.
  steady: number;
  // What a new selection does to the one there, and how far its edge fades.
  select: { mode: SelectMode; feather: number };
  wand: { tolerance: number; sampleAll: boolean; contiguous: boolean };
  clone: { size: number; strength: number };
  heal: { size: number; strength: number };
  // Clone and heal copy from the whole picture, not just the layer.
  cloneAll: boolean;
  // Where they copy from keeps its distance to the brush between strokes, instead of starting again.
  cloneFollows: boolean;
  // around: how many pixels on each side are averaged.
  picker: { around: number; sampleAll: boolean };
  warp: { size: number; strength: number };
  warpMode: WarpMode;
  // clear: fades out instead of to the second color. dither: only the two colors, in pixel art.
  gradient: { kind: GradientKind; clear: boolean; dither: boolean; opacity: number };
  symmetry: SymmetrySettings;
  // The picture repeats around itself, and strokes leaving one side come in on the other.
  modifiers: Modifiers;
  tiled: boolean;
  color: string;
  secondary: string;
  recent: string[];
  brush: { key: string; size: number; opacity: number };
  eraser: { key: string; size: number; opacity: number };
  pixelBrush: { key: string; size: number; opacity: number };
  pixelEraser: { key: string; size: number; opacity: number };
  // editable: kept as an object on a layer of its own (objects.ts) instead of painted.
  shape: ShapeStyle & { editable: boolean };
  // grow: how many pixels further than the area found, to reach under soft lines.
  fill: { tolerance: number; sampleAll: boolean; contiguous: boolean; opacity: number; grow: number };
  smudge: { size: number; strength: number };
  blur: { size: number; strength: number };
  sharpen: { size: number; strength: number };
  dodge: { size: number; strength: number };
  burn: { size: number; strength: number };
  // For both dodge and burn, and how wide the details are that sharpen brings out (tone.ts).
  tone: { range: ToneRange; keepColor: boolean };
  sharpenDetail: number;
  text: TextStyle & { editable: boolean };
  // paint: a brush; click: Segment Anything finds the object under clicks; box: or inside a box.
  mask: { size: number; erase: boolean; mode: "paint" | "click" | "box" };
}

const storageKey = "paint.tools";
const defaults: ToolSettings = {
  modifiers: { mix: false, wet: false, drip: false, canvas: false, reservoir: false, dynamics: false, impasto: false, perDab: true, ...brushDefaults, ...fluidDefaults },
  steady: 0,
  select: { mode: "new", feather: 0 },
  wand: { tolerance: 24, sampleAll: false, contiguous: true },
  clone: { size: 48, strength: 1 },
  heal: { size: 48, strength: 1 },
  cloneAll: false,
  cloneFollows: false,
  picker: { around: 0, sampleAll: true },
  warp: { size: 120, strength: 0.5 },
  warpMode: "push",
  gradient: { kind: "linear", clear: false, dither: true, opacity: 1 },
  symmetry: { on: false, mode: "across", count: 6, mirror: false, x: 0.5, y: 0.5 },
  tiled: false,
  tool: "brush", color: "#1a1a1a", secondary: "#ffffff", recent: [],
  brush: { key: "builtin:round", size: 12, opacity: 1 },
  eraser: { key: "builtin:soft-round", size: 24, opacity: 1 },
  pixelBrush: { key: "builtin:pixel", size: 1, opacity: 1 },
  pixelEraser: { key: "builtin:pixel", size: 1, opacity: 1 },
  shape: { width: 4, fill: false, outline: true, opacity: 1, corners: 0, twoColors: false, editable: false },
  fill: { tolerance: 24, sampleAll: false, contiguous: true, opacity: 1, grow: 0 },
  smudge: { size: 24, strength: 0.6 },
  blur: { size: 24, strength: 0.5 },
  sharpen: { size: 48, strength: 0.4 },
  dodge: { size: 48, strength: 0.3 },
  burn: { size: 48, strength: 0.3 },
  tone: { range: "midtones", keepColor: true },
  sharpenDetail: 1.5,
  text: {
    size: 32, font: "sans-serif", bold: false, italic: false, underline: false, strike: false, lineWords: false, align: "left", lineHeight: 1.25, spacing: 0,
    opacity: 1, editable: true, ...noEffects,
  },
  mask: { size: 48, erase: false, mode: "paint" },
};

const saved = readJson<Partial<ToolSettings>>(storageKey, {});
export const [toolSettings, setToolSettings] = createStore<ToolSettings>(Object.fromEntries(Object.entries(defaults).map(([key, value]) => {
  const kept = saved[key as keyof ToolSettings];
  const group = typeof value === "object" && !Array.isArray(value);
  return [key, group ? { ...value, ...(kept as object | undefined) } : kept ?? value];
})) as unknown as ToolSettings);

let timer: ReturnType<typeof setTimeout> | undefined;
export function saveToolsSoon() {
  clearTimeout(timer);
  timer = setTimeout(() => writeJson(storageKey, JSON.parse(JSON.stringify(toolSettings))), 400);
}

// The settings of the brush or eraser in use: pixel art projects keep their own.
export const brushSlot = (tool: "brush" | "eraser", pixelArt: boolean): "brush" | "eraser" | "pixelBrush" | "pixelEraser" =>
  pixelArt ? (tool === "brush" ? "pixelBrush" : "pixelEraser") : tool;

export function swapColors() {
  const { color, secondary } = toolSettings;
  setToolSettings({ color: secondary, secondary: color });
  saveToolsSoon();
}

export function useColor(color: string) {
  setToolSettings("color", color);
  setToolSettings("recent", (recent) => [color, ...recent.filter((c) => c !== color)].slice(0, 16));
  saveToolsSoon();
}
