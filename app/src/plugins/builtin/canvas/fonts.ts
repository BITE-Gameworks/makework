// The fonts to pick from: ones most devices have, and those installed here where the browser can list them.
import { createSignal } from "solid-js";

const generic = ["sans-serif", "serif", "monospace", "cursive", "fantasy", "system-ui"];
const common = ["Inter", "Roboto", "Open Sans", "Lato", "Montserrat", "Poppins", "Arial", "Helvetica", "Georgia", "Times New Roman", "Courier New",
  "Verdana", "Trebuchet MS", "Impact", "Comic Sans MS"];

type FontLister = () => Promise<{ family: string }[]>;
const lister = () => (globalThis as { queryLocalFonts?: FontLister }).queryLocalFonts;

const [installed, setInstalled] = createSignal<string[]>([]);
const [askable, setAskable] = createSignal(false);

export const fontFamilies = () => (installed().length ? [...generic, ...installed()] : [...generic, ...common]);
// Whether the browser would ask the person before listing this device's fonts.
export const canAskForFonts = askable;

export async function loadInstalledFonts(): Promise<void> {
  const list = lister();
  if (!list) return;
  const found = await list.call(globalThis);
  setInstalled([...new Set(found.map((f) => f.family))].sort((a, b) => a.localeCompare(b)));
  setAskable(false);
}

let looked = false;
// Lists the installed fonts when that is already allowed (the desktop app); never asks.
export async function lookForFonts(): Promise<void> {
  if (looked || !lister()) return;
  looked = true;
  const state = await navigator.permissions.query({ name: "local-fonts" as PermissionName }).then((p) => p.state, () => "prompt");
  if (state === "granted") await loadInstalledFonts().catch(() => setAskable(true));
  else setAskable(state === "prompt");
}

// A family as CSS and canvas take it, with a fallback for devices without it.
export const fontStack = (family: string) => (generic.includes(family) ? family : `"${family.replace(/["\\]/g, "")}", sans-serif`);
