// Prompts kept on this device, newest first: those pictures were made with, and those saved to use again.
import { createSignal } from "solid-js";
import { readJson, writeJson } from "../../../core/storage";

export interface PastPrompt { prompt: string; negative: string; model: string; at: number }
export type PromptList = ReturnType<typeof promptList>;

// `limit`: the oldest beyond it are dropped.
function promptList(storageKey: string, limit = Infinity) {
  const [list, setList] = createSignal<PastPrompt[]>(readJson<PastPrompt[]>(storageKey, []));
  const save = (next: PastPrompt[]) => {
    setList(next);
    writeJson(storageKey, next);
  };
  const same = (a: Omit<PastPrompt, "at">) => (b: PastPrompt) => a.prompt === b.prompt && a.negative === b.negative;
  return {
    list,
    has: (entry: Omit<PastPrompt, "at">) => list().some(same(entry)),
    // One that is there already moves to the top rather than showing twice.
    add: (entry: Omit<PastPrompt, "at">) =>
      save([{ prompt: entry.prompt, negative: entry.negative, model: entry.model, at: Date.now() }, ...list().filter((p) => !same(entry)(p))].slice(0, limit)),
    remove: (entry: PastPrompt) => save(list().filter((p) => !same(entry)(p))),
    clear: () => save([]),
  };
}

export const earlierPrompts = promptList("paint.promptHistory", 50);
export const savedPrompts = promptList("paint.savedPrompts");
export const earlierVideoPrompts = promptList("paint.videoPromptHistory", 50);
export const savedVideoPrompts = promptList("paint.savedVideoPrompts");
export const earlierAudioPrompts = promptList("generate.audioPromptHistory", 50);
export const savedAudioPrompts = promptList("generate.savedAudioPrompts");
