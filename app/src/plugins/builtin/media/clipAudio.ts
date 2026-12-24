// The decoded sound and waveforms of the clips a timeline uses, filled in as their files reach this device.
import { createEffect, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { ChannelContext } from "../../types";
import { decode, peaksOf, type Peaks } from "./audioEngine";

export interface AudioClip { id: number; url: string }

export function createClipAudio(options: { files: NonNullable<ChannelContext["files"]>; clip(id: number): AudioClip | undefined; used(): number[] }) {
  const { files } = options;
  const [buffers, setBuffers] = createStore<Record<number, AudioBuffer | "error">>({});
  const peaks = new Map<number, Peaks>();
  const [version, setVersion] = createSignal(0);
  const loading = new Set<number>();

  async function load(clip: AudioClip) {
    const blob = await files.blob(clip.url);
    if (!blob) throw new Error("That sound hasn't synced to this device yet.");
    const buffer = await decode(blob);
    peaks.set(clip.id, peaksOf(buffer));
    setBuffers(clip.id, buffer);
    setVersion((v) => v + 1);
    return buffer;
  }

  createEffect(() => {
    for (const id of options.used()) {
      const clip = options.clip(id);
      if (!clip || buffers[id] || loading.has(id) || !files.src(clip.url)) continue;
      loading.add(id);
      void load(clip).catch(() => setBuffers(id, "error")).finally(() => loading.delete(id));
    }
  });

  const bufferOf = (id: number) => {
    const buffer = buffers[id];
    return buffer && buffer !== "error" ? buffer : undefined;
  };
  return {
    bufferOf,
    loading: () => options.used().some((id) => !buffers[id]),
    failed: (id: number) => buffers[id] === "error",
    peaksOf: (id: number) => (version(), peaks.get(id)),
    // The clip's sound, decoded now if it isn't yet.
    async need(id: number) {
      const have = bufferOf(id);
      if (have) return have;
      const clip = options.clip(id);
      if (!clip) throw new Error("That sound is no longer here.");
      return load(clip);
    },
    all: () => new Map(Object.entries(buffers).flatMap(([id, b]) => (b === "error" ? [] : [[Number(id), b] as const]))),
  };
}

export type ClipAudio = ReturnType<typeof createClipAudio>;
