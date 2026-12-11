// Prompts made pictures with on this device, newest first, to use again or delete.
import { createSignal } from "solid-js";
import { readJson, writeJson } from "../../../core/storage";

export interface PastPrompt { prompt: string; negative: string; model: string; at: number }

const storageKey = "paint.promptHistory";
const kept = 50;
const [history, setHistory] = createSignal<PastPrompt[]>(readJson<PastPrompt[]>(storageKey, []));
export const promptHistory = history;

const save = (list: PastPrompt[]) => {
  setHistory(list);
  writeJson(storageKey, list);
};

// A prompt used again moves to the top rather than showing twice.
export function rememberPrompt(entry: Omit<PastPrompt, "at">): void {
  const same = (p: PastPrompt) => p.prompt === entry.prompt && p.negative === entry.negative;
  save([{ ...entry, at: Date.now() }, ...history().filter((p) => !same(p))].slice(0, kept));
}

export const forgetPrompt = (at: number) => save(history().filter((p) => p.at !== at));
export const forgetAllPrompts = () => save([]);
