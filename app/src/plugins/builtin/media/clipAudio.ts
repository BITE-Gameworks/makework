// The decoded sound and waveforms of the clips a timeline uses, filled in as their files reach this device.
import { createEffect, createRoot, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { ChannelContext } from "../../types";
import { decode, peaksOf, type Peaks } from "./audioEngine";

export interface AudioClip { id: number; url: string }

export function createClipAudio(options: { files: NonNullable<ChannelContext["files"]>; clip(id: number): AudioClip | undefined; used(): number[];
  // Reads a clip's sound out of its file, as a sound file unless given.
  read?(clip: AudioClip): Promise<AudioBuffer>;
}) {
  const { files } = options;
  const [buffers, setBuffers] = createStore<Record<number, AudioBuffer | "error">>({});
  const peaks = new Map<number, Peaks>();
  const [version, setVersion] = createSignal(0);
  const loading = new Set<string>();
  // The version of each clip that is decoded; a file changed since is decoded again.
  const decoded = new Map<number, string>();

  // Waits for the file, fetching it from other members or nodes.
  const arrived = (url: string) => new Promise<void>((resolve, reject) => createRoot((dispose) => {
    const giveUp = setTimeout(() => { dispose(); reject(new Error("That sound hasn't synced to this device yet.")); }, 60_000);
    createEffect(() => {
      if (!files.src(url)) return;
      clearTimeout(giveUp);
      dispose();
      resolve();
    });
  }));

  async function load(clip: AudioClip) {
    if (!files.src(clip.url)) await arrived(clip.url);
    const buffer = await (options.read ?? readSound)(clip);
    peaks.set(clip.id, peaksOf(buffer));
    decoded.set(clip.id, clip.url);
    setBuffers(clip.id, buffer);
    setVersion((v) => v + 1);
    return buffer;
  }

  async function readSound(clip: AudioClip) {
    const blob = await files.blob(clip.url);
    if (!blob) throw new Error("That sound hasn't synced to this device yet.");
    return decode(blob);
  }

  createEffect(() => {
    for (const id of options.used()) {
      const clip = options.clip(id);
      const key = clip && `${id} ${clip.url}`;
      if (!key || (buffers[id] && decoded.get(id) === clip.url) || loading.has(key) || !files.src(clip.url)) continue;
      loading.add(key);
      void load(clip).catch(() => { decoded.set(id, clip.url); setBuffers(id, "error"); }).finally(() => loading.delete(key));
    }
  });

  const bufferOf = (id: number) => {
    const buffer = buffers[id];
    return buffer && buffer !== "error" ? buffer : undefined;
  };
  return {
    bufferOf, version,
    loading: () => options.used().some((id) => !buffers[id]),
    failed: (id: number) => buffers[id] === "error",
    peaksOf: (id: number) => (version(), peaks.get(id)),
    // The clip's sound, decoded now if it isn't yet.
    async need(id: number) {
      const clip = options.clip(id);
      const have = bufferOf(id);
      if (have && (!clip || decoded.get(id) === clip.url)) return have;
      if (!clip) throw new Error("That sound is no longer here.");
      return load(clip);
    },
    all: () => new Map(Object.entries(buffers).flatMap(([id, b]) => (b === "error" ? [] : [[Number(id), b] as const]))),
  };
}

export type ClipAudio = ReturnType<typeof createClipAudio>;
