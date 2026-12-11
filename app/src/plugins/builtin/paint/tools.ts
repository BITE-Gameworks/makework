// The paint tools and their settings, kept on this device for every paint channel.
import { createStore } from "solid-js/store";
import { readJson, writeJson } from "../../../core/storage";

export type Tool = "select" | "lasso" | "move" | "brush" | "eraser" | "smudge" | "blur" | "fill" | "picker" | "line" | "rect" | "ellipse" | "text" | "hand" | "mask";

export const tools: { id: Tool; label: string; icon: string; key: string }[] = [
  { id: "select", label: "Select", icon: "paint-select", key: "M" },
  { id: "lasso", label: "Lasso select", icon: "paint-lasso", key: "Q" },
  { id: "move", label: "Move and transform", icon: "paint-move", key: "V" },
  { id: "brush", label: "Brush", icon: "paint-brush", key: "B" },
  { id: "eraser", label: "Eraser", icon: "paint-eraser", key: "E" },
  { id: "smudge", label: "Smudge", icon: "paint-smudge", key: "R" },
  { id: "blur", label: "Blur", icon: "paint-blur", key: "Shift+R" },
  { id: "fill", label: "Fill", icon: "paint-bucket", key: "G" },
  { id: "picker", label: "Pick a color", icon: "paint-picker", key: "I" },
  { id: "line", label: "Line", icon: "design-line", key: "L" },
  { id: "rect", label: "Rectangle", icon: "design-rect", key: "U" },
  { id: "ellipse", label: "Ellipse", icon: "design-ellipse", key: "O" },
  { id: "text", label: "Text", icon: "design-text", key: "T" },
  { id: "hand", label: "Hand", icon: "design-hand", key: "H" },
];

// Painting where an image model may change the picture, shown while image generation is on.
export const maskTool = { id: "mask" as const, label: "Mask for image generation", icon: "paint-mask", key: "Shift+M" };

export interface ToolSettings {
  tool: Tool;
  color: string;
  secondary: string;
  recent: string[];
  brush: { key: string; size: number; opacity: number };
  eraser: { key: string; size: number; opacity: number };
  pixelBrush: { key: string; size: number; opacity: number };
  pixelEraser: { key: string; size: number; opacity: number };
  shape: { width: number; fill: boolean; outline: boolean; opacity: number };
  fill: { tolerance: number; sampleAll: boolean; contiguous: boolean; opacity: number };
  smudge: { size: number; strength: number };
  blur: { size: number; strength: number };
  text: { size: number; font: string; bold: boolean; opacity: number };
  // paint: a brush; click: Segment Anything finds the object under clicks; box: or inside a box.
  mask: { size: number; erase: boolean; mode: "paint" | "click" | "box" };
}

const storageKey = "paint.tools";
const defaults: ToolSettings = {
  tool: "brush", color: "#1a1a1a", secondary: "#ffffff", recent: [],
  brush: { key: "builtin:round", size: 12, opacity: 1 },
  eraser: { key: "builtin:soft-round", size: 24, opacity: 1 },
  pixelBrush: { key: "builtin:pixel", size: 1, opacity: 1 },
  pixelEraser: { key: "builtin:pixel", size: 1, opacity: 1 },
  shape: { width: 4, fill: false, outline: true, opacity: 1 },
  fill: { tolerance: 24, sampleAll: false, contiguous: true, opacity: 1 },
  smudge: { size: 24, strength: 0.6 },
  blur: { size: 24, strength: 0.5 },
  text: { size: 32, font: "sans-serif", bold: false, opacity: 1 },
  mask: { size: 48, erase: false, mode: "paint" },
};

const saved = readJson<Partial<ToolSettings>>(storageKey, {});
export const [toolSettings, setToolSettings] = createStore<ToolSettings>({ ...defaults, ...saved });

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
