// Shortcuts that people can rebind: each view names its actions and their default keys (a keymap), and this device
// keeps the keys someone chose instead. Keys are written as chords: "Mod+Shift+Z", "Space", "Shift+1", where Mod is
// Ctrl (Cmd on a Mac). Letters, digits and punctuation are the key's place on the keyboard, so Shift+1 stays Shift+1
// on every layout. Pen and mouse buttons are chords too ("Pen button", "Pen eraser", "Middle button"), and a drawing
// pad's buttons send keys, so they bind like any key.
import { createStore } from "solid-js/store";
import { readJson, writeJson } from "./storage";

export interface KeyAction {
  id: string;
  label: string;
  keys: string[];
  group?: string;
}

export const pointerChords = ["Pen button", "Pen eraser", "Middle button", "Back button", "Forward button"] as const;

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const storageKey = "keymap.overrides";
const [overrides, setOverrides] = createStore<Record<string, Record<string, string[]>>>(readJson(storageKey, {}));
const save = () => writeJson(storageKey, JSON.parse(JSON.stringify(overrides)));

const codeNames: Record<string, string> = {
  Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",",
  Period: ".", Slash: "/", Backquote: "`", Space: "Space", NumpadAdd: "Num+", NumpadSubtract: "Num-", NumpadMultiply: "Num*",
  NumpadDivide: "Num/", NumpadEnter: "Enter", NumpadDecimal: "Num.",
};
const modifierKeys = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "OS"]);

// The key of an event without its modifiers ("A", "1", "[", "Enter", "F2", "ArrowUp").
export function keyName(e: KeyboardEvent): string | null {
  if (modifierKeys.has(e.key)) return null;
  const code = e.code ?? "";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return `Num${code.slice(6)}`;
  if (codeNames[code]) return codeNames[code];
  if (e.key === " ") return "Space";
  if (!e.key || e.key === "Unidentified" || e.key === "Dead") return code || null;
  return e.key.length === 1 ? e.key.toUpperCase() : e.key;
}

// Space held down together with Ctrl, Alt or Cmd is a modifier too ("Mod+Space+ArrowRight"), for the shortcuts that name
// it. Pressed alone it isn't: it may be a typed space that is still down.
let spaceHeld = false;
export function noteSpace(e: KeyboardEvent) {
  if (e.code !== "Space" || e.repeat) return;
  spaceHeld = e.type === "keydown" && (e.ctrlKey || e.altKey || e.metaKey);
}
if (typeof document !== "undefined") {
  window.addEventListener("keydown", noteSpace, true);
  window.addEventListener("keyup", noteSpace, true);
  // A key let go in another window isn't heard of here.
  window.addEventListener("blur", () => (spaceHeld = false));
}

const withMods = (e: { ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }, key: string) =>
  [(isMac ? e.metaKey : e.ctrlKey) && "Mod", (isMac && e.ctrlKey) && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", key].filter(Boolean).join("+");

export function eventChord(e: KeyboardEvent): string | null {
  const key = keyName(e);
  return key ? withMods(e, key) : null;
}

// The chord of a key pressed while Space is held as a modifier, else null.
export function spaceChord(e: KeyboardEvent): string | null {
  const key = spaceHeld ? keyName(e) : null;
  return key && key !== "Space" ? withMods(e, `Space+${key}`) : null;
}

// A pen or mouse button as a chord; null for the plain left button, pen tip and touch.
export function pointerChord(e: PointerEvent | MouseEvent): string | null {
  const pen = "pointerType" in e && e.pointerType === "pen";
  const name = pen && (e.button === 5 || (e.buttons & 32) !== 0) ? "Pen eraser"
    : pen && e.button === 2 ? "Pen button"
      : e.button === 1 ? "Middle button" : e.button === 3 ? "Back button" : e.button === 4 ? "Forward button" : null;
  return name ? withMods(e, name) : null;
}

const modifier = /^(Mod|Ctrl|Alt|Shift|Space)\+(?=.)/;
// A chord's modifiers and its key ("Num+" is a key, so the key is what follows the last modifier).
export function parseChord(chord: string): { mods: string[]; key: string } {
  const mods: string[] = [];
  let rest = chord;
  for (let m = modifier.exec(rest); m; m = modifier.exec(rest)) {
    mods.push(m[1]);
    rest = rest.slice(m[0].length);
  }
  return { mods, key: rest };
}

const keyLabels: Record<string, string> = { Escape: "Esc", Delete: "Del", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" };

// For showing a chord: "Ctrl + Shift + Z", or the Mac's names.
export function chordLabel(chord: string): string {
  const { mods, key } = parseChord(chord);
  const modLabel = (m: string) => (m === "Mod" ? (isMac ? "Cmd" : "Ctrl") : m === "Alt" && isMac ? "Option" : m);
  return [...mods.map(modLabel), keyLabels[key] ?? key].join(" + ");
}

export interface Keymap {
  scope: string;
  title: string;
  actions: KeyAction[];
  // The keys bound to an action now; reactive.
  keysOf(id: string): string[];
  changed(id: string): boolean;
  // The action a key press (or a pen or mouse button) is bound to.
  find(e: KeyboardEvent | PointerEvent | MouseEvent): string | null;
  is(e: KeyboardEvent | PointerEvent | MouseEvent, id: string): boolean;
  // Whether a key let go is the key of an action held down (its modifiers may already be up).
  releases(e: KeyboardEvent, id: string): boolean;
  set(id: string, keys: string[]): void;
  reset(id?: string): void;
}

const keymaps = new Map<string, Keymap>();

export function createKeymap(scope: string, title: string, actions: KeyAction[]): Keymap {
  const known = keymaps.get(scope);
  if (known) return known;
  const keysOf = (id: string) => overrides[scope]?.[id] ?? actions.find((a) => a.id === id)?.keys ?? [];
  // The one with Space goes first. Shortcuts without it work the same while Space is held: it pans in several views.
  const chordsOf = (e: KeyboardEvent | PointerEvent | MouseEvent) =>
    ("key" in e ? [spaceChord(e), eventChord(e)] : [pointerChord(e)]).filter((chord) => chord !== null);
  const map: Keymap = {
    scope, title, actions, keysOf,
    changed: (id) => overrides[scope]?.[id] !== undefined,
    find(e) {
      for (const chord of chordsOf(e)) {
        const action = actions.find((a) => keysOf(a.id).includes(chord));
        if (action) return action.id;
      }
      return null;
    },
    is(e, id) {
      return chordsOf(e).some((chord) => keysOf(id).includes(chord));
    },
    releases(e, id) {
      const key = keyName(e);
      return !!key && keysOf(id).some((chord) => parseChord(chord).key === key);
    },
    set(id, keys) {
      const fallback = actions.find((a) => a.id === id)?.keys ?? [];
      const same = keys.length === fallback.length && keys.every((k, i) => k === fallback[i]);
      // Setting undefined in a store deletes the key; an object would merge into the old one.
      if (same) { if (overrides[scope]) setOverrides(scope, id, undefined!); }
      else if (overrides[scope]) setOverrides(scope, id, keys);
      else setOverrides(scope, { [id]: keys });
      save();
    },
    reset(id) {
      if (id === undefined) setOverrides(scope, undefined!);
      else map.set(id, actions.find((a) => a.id === id)?.keys ?? []);
      save();
    },
  };
  keymaps.set(scope, map);
  return map;
}

// Undo and redo, the same in every channel.
export const historyKeymap = createKeymap("history", "In every channel", [
  { id: "undo", label: "Undo", keys: ["Mod+Z"] },
  { id: "redo", label: "Redo", keys: ["Mod+Shift+Z", "Mod+Y"] },
]);

// Renames what is selected, in every view that can (a layer, a file, a page, a shape's text).
export const renameKeymap = createKeymap("rename", "Renaming", [
  { id: "rename", label: "Rename the selection", keys: ["F2"] },
]);

// Deletes what is selected in a list that has the keyboard, once the person has confirmed it.
export const deleteKeymap = createKeymap("delete", "Deleting", [
  { id: "delete", label: "Delete the selection", keys: isMac ? ["Mod+Backspace", "Delete"] : ["Delete"] },
]);
