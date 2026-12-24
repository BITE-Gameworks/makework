// What a person does on a web page an AI Node shows (streamedPages.tsx), as the acts its browser plays.
import { isMac } from "../core/keymap";
import { heldKeys, type PageAct } from "../core/pageStream";

type Held = Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "shiftKey">;

// The AI Node's browser runs on Linux: a Mac's Cmd is its Ctrl.
export const heldIn = (e: Held, mac = isMac) =>
  (e.altKey ? heldKeys.alt : 0) + (e.ctrlKey || (mac && e.metaKey) ? heldKeys.ctrl : 0) + (!mac && e.metaKey ? heldKeys.meta : 0) + (e.shiftKey ? heldKeys.shift : 0);

// Whether a key types something with AltGr, or Option on a Mac. Browsers may tell those as Ctrl and Alt too.
const typesWithAlt = (e: KeyboardEvent, mac: boolean) =>
  [...e.key].length === 1 && (e.getModifierState("AltGraph") || (mac && e.altKey && !e.ctrlKey && !e.metaKey));

export function keyAct(e: KeyboardEvent, what: "down" | "up", mac = isMac): PageAct {
  if (mac && e.key === "Meta") return { type: "key", what, key: "Control", code: "ControlLeft", number: 17, held: what === "down" ? heldKeys.ctrl : 0 };
  const held = typesWithAlt(e, mac) ? (e.shiftKey ? heldKeys.shift : 0) : heldIn(e, mac);
  const typed = e.key === "Enter" ? "\r" : [...e.key].length === 1 && !(held & ~heldKeys.shift) ? e.key : "";
  return { type: "key", what, key: e.key, code: e.code, number: e.keyCode, held, ...(what === "down" && typed ? { text: typed } : {}) };
}

const press = (key: string, number: number, text?: string): PageAct[] =>
  (["down", "up"] as const).map((what) => ({ type: "key", what, key, code: key, number, held: 0, ...(text && what === "down" ? { text } : {}) }));

// What a phone's keyboard did to the end of a field's text, which it changes without telling of keys.
export function typedActs(before: string, after: string): PageAct[] {
  const [was, now] = [[...before], [...after]];
  let same = 0;
  while (same < was.length && was[same] === now[same]) same++;
  const [first, ...lines] = now.slice(same).join("").split("\n");
  const type = (text: string): PageAct[] => (text ? [{ type: "text", text }] : []);
  return [...was.slice(same).flatMap(() => press("Backspace", 8)), ...type(first), ...lines.flatMap((line) => [...press("Enter", 13, "\r"), ...type(line)])];
}

// Acts on their way. Of a row of moves only the last one matters, and turns of the wheel add up.
export class WaitingActs {
  private acts: PageAct[] = [];
  private lastMoves = false;
  private fingers = "";

  add(act: PageAct): void {
    const fingers = act.type === "touch" ? act.points.map((p) => p.id).join() : "";
    const moves = act.type === "mouse" ? act.what === "move" : fingers !== "" && fingers === this.fingers;
    const last = this.acts.at(-1);
    if (act.type === "wheel" && last?.type === "wheel" && last.held === act.held) this.acts[this.acts.length - 1] = { ...act, dx: last.dx + act.dx, dy: last.dy + act.dy };
    else if (moves && this.lastMoves && last?.type === act.type) this.acts[this.acts.length - 1] = act;
    else this.acts.push(act);
    this.lastMoves = moves;
    if (act.type === "touch") this.fingers = fingers;
  }

  take(): PageAct[] {
    return this.acts.splice(0);
  }
}
