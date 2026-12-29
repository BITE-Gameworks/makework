// Undo/redo per channel: views record what this user did as entries that can be done and undone again.
// Kept for the session per channel, so switching tabs or channels keeps it. Steps run one at a time.
import { createEffect, createRoot, createSignal, on, onCleanup } from "solid-js";
import { historyKeymap } from "./keymap";

export interface HistoryEntry {
  label: string;
  icon?: string;
  undo(): Promise<unknown>;
  redo(): Promise<unknown>;
  // The work after this step, as a small picture's URL.
  picture?: string;
}

export interface History {
  entries(): (HistoryEntry & { at: number })[];
  // How many entries are applied; entries after it can be redone.
  position(): number;
  busy(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  // Records something that was just done.
  push(entry: HistoryEntry): void;
  undo(): Promise<void>;
  redo(): Promise<void>;
  // Undoes or redoes until `position` entries are applied.
  goTo(position: number): Promise<void>;
  // Pictures the work after each step, from what `look` draws, until the returned function is called. Optional: older
  // apps have none, so packages check for it.
  pictured?(look: Look): () => void;
  // The work before the first step.
  startPicture?(): string | undefined;
}

export type Look = () => HTMLCanvasElement | null | undefined | Promise<HTMLCanvasElement | null | undefined>;

const limit = 100;
// The work is drawn anew by then, and a step quickly followed by another needs no picture.
const settleMs = 600;
const pictureSide = 160;
const histories = new Map<string, History>();

export function historyFor(key: string): History {
  let history = histories.get(key);
  if (!history) {
    history = createRoot(createHistory);
    histories.set(key, history);
  }
  return history;
}

function smallPicture(source: HTMLCanvasElement): string {
  const scale = Math.min(1, pictureSide / Math.max(source.width, source.height));
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(source.width * scale));
  out.height = Math.max(1, Math.round(source.height * scale));
  out.getContext("2d")!.drawImage(source, 0, 0, out.width, out.height);
  return out.toDataURL("image/webp", 0.7);
}

function createHistory(): History {
  const [entries, setEntries] = createSignal<(HistoryEntry & { at: number })[]>([]);
  const [position, setPosition] = createSignal(0);
  const [busy, setBusy] = createSignal(false);
  let queue = Promise.resolve();
  const [startPicture, setStartPicture] = createSignal<string>();
  let look: Look | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const takePicture = () => {
    clearTimeout(timer);
    if (!look) return;
    timer = setTimeout(() => void (async () => {
      const at = position();
      const entry = entries()[at - 1];
      if (entry ? entry.picture : startPicture()) return;
      const source = await look?.();
      if (!source?.width || !source.height || position() !== at || entries()[at - 1] !== entry) return;
      const picture = smallPicture(source);
      if (entry) setEntries(entries().map((e) => (e === entry ? { ...e, picture } : e)));
      else setStartPicture(picture);
    })().catch((e: unknown) => console.warn("No picture of this step:", e)), settleMs);
  };

  // A failed step stays where it was, so it can be tried again; the error goes to the caller.
  const step = (direction: -1 | 1) => {
    const run = queue.then(async () => {
      const index = direction < 0 ? position() - 1 : position();
      const entry = entries()[index];
      if (!entry) return;
      setBusy(true);
      try {
        await (direction < 0 ? entry.undo() : entry.redo());
        setPosition(position() + direction);
      } finally {
        setBusy(false);
      }
    });
    queue = run.catch(() => undefined);
    return run;
  };

  return {
    entries,
    position,
    busy,
    canUndo: () => position() > 0,
    canRedo: () => position() < entries().length,
    push(entry) {
      const kept = [...entries().slice(0, position()), { ...entry, at: Date.now() }].slice(-limit);
      setEntries(kept);
      setPosition(kept.length);
      takePicture();
    },
    startPicture,
    pictured(next) {
      look = next;
      takePicture();
      return () => {
        if (look !== next) return;
        look = null;
        clearTimeout(timer);
      };
    },
    undo: () => step(-1),
    redo: () => step(1),
    async goTo(target) {
      while (position() > target) await step(-1);
      while (position() < target && position() < entries().length) await step(1);
    },
  };
}

// A button that went with its own change (Apply, Detach) leaves the focus nowhere: `target` takes it, so an editor's
// shortcuts go on. For use in a component; the function it gives does the same for changes that are no step (Cancel).
export function keepFocus(history: History, target: () => HTMLElement | null | undefined): () => void {
  let frame = 0;
  const check = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) target()?.focus({ preventScroll: true });
    });
  };
  createEffect(on([history.position, history.entries], check, { defer: true }));
  onCleanup(() => cancelAnimationFrame(frame));
  return check;
}

// Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y, except while typing, where text fields keep their own undo.
export function historyKeys(history: History, onError: (e: unknown) => void) {
  return (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true']")) return;
    const action = historyKeymap.find(e);
    if (action === "undo") history.undo().catch(onError);
    else if (action === "redo") history.redo().catch(onError);
    else return;
    e.preventDefault();
  };
}
