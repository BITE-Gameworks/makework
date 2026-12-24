// The sounds generated since the app opened, and the one being made: kept apart from the panel, so closing the channel
// or going to another one neither stops the work nor loses its result.
import { createSignal } from "solid-js";
import type { AudioGenRequest, AudioModelInfo } from "../../../core/audioGen";
import type { AudioAction } from "../../../core/audioSpec";
import type { SavedVoice } from "../../../core/savedVoice";
import type { ImageProgress } from "../../../core/imageGen";
import type { ChannelAi } from "../../types";
import { decode } from "../media/audioEngine";

export interface TakeFile { name: string; blob: Blob; url: string; seconds: number }
export interface AudioTake {
  id: string;
  name: string;
  // One, or a stem each.
  files: TakeFile[];
  action: AudioAction;
  prompt: string;
  lyrics: string;
  model: string;
  // The sound it was made from, and where that starts on its timeline.
  from?: { name: string; at?: number };
  // Speech in a voice no saved one is behind, so it can become one.
  speech: boolean;
  // The voice it is said in, for credits.
  voice?: Omit<SavedVoice, "id">;
}

const mostTakes = 12;
const [takes, setTakes] = createSignal<AudioTake[]>([]);
const [making, setMaking] = createSignal<{ stop: AbortController; progress: ImageProgress | null; since: number } | null>(null);
export { takes as audioTakes, making as makingAudio };

const release = (take: AudioTake) => take.files.forEach((f) => URL.revokeObjectURL(f.url));
export function dropAudioTake(take: AudioTake): void {
  release(take);
  setTakes((list) => list.filter((t) => t !== take));
}

const changed: Partial<Record<AudioAction, string>> = { restyle: "restyled", redo: "redone", extend: "longer", layer: "layer", split: "stems", revoice: "voiced" };
const longestName = 48;
export function takeName(request: Pick<AudioGenRequest, "action" | "prompt" | "layer">, from?: string, voice?: string): string {
  const words = request.prompt.replace(/\s+/g, " ").trim();
  const short = words.length > longestName ? `${words.slice(0, longestName).replace(/\s\S*$/, "")}…` : words;
  if (request.action === "make") return short || "Sound";
  return `${(from ?? "Sound").replace(/\.[^.]+$/, "")} ${request.action === "revoice" && voice ? `as ${voice}` : request.action === "layer" && request.layer ? request.layer : changed[request.action]}`;
}

// What a library keeps on where a take is from: its model, and the voice with its maker and license.
export function takeCredit(take: Pick<AudioTake, "model" | "voice">): { text: string; author?: string; license?: string; source?: string } {
  const { voice } = take;
  if (!voice) return { text: `Made with ${take.model}` };
  const about = [voice.author && `by ${voice.author}`, voice.license || "license not stated", voice.source].filter(Boolean).join(", ");
  return { text: `Made with ${take.model} in the voice "${voice.name}" (${about})`, author: voice.author, license: voice.license, source: voice.source };
}

// A file of a take, named for a library.
export const takeFile = (take: AudioTake, file: TakeFile) =>
  new File([file.blob], `${`${take.name}${file.name ? ` ${file.name}` : ""}`.replace(/[\\/:*?"<>|]+/g, "-")}.wav`, { type: "audio/wav" });

// One at a time. Gives null when it was stopped.
export async function makeAudioTake(ai: NonNullable<ChannelAi["audio"]>, model: AudioModelInfo, request: AudioGenRequest, from?: AudioTake["from"], voice?: AudioTake["voice"]): Promise<AudioTake | null> {
  if (making()) throw new Error("A sound is being made already.");
  const stop = new AbortController();
  setMaking({ stop, progress: null, since: Date.now() });
  try {
    const made = await ai.make(request, stop.signal, (progress) => setMaking((m) => m && { ...m, progress }));
    const files = await Promise.all(made.map(async ({ name, blob }) => ({ name, blob, seconds: (await decode(blob)).duration })));
    const take: AudioTake = {
      id: crypto.randomUUID(), name: takeName(request, from?.name, voice?.name), files: files.map((f) => ({ ...f, url: URL.createObjectURL(f.blob) })),
      action: request.action, prompt: request.prompt, lyrics: request.lyrics ?? "", model: model.name, from, voice, speech: model.audio.kind === "speech",
    };
    setTakes((list) => {
      list.slice(mostTakes - 1).forEach(release);
      return [take, ...list].slice(0, mostTakes);
    });
    return take;
  } catch (e) {
    if (stop.signal.aborted) return null;
    throw e;
  } finally {
    setMaking(null);
  }
}
