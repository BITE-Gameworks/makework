// A timeline's sound as a mix for the shared audio engine. Regions whose speed changes, timelines used as clips and
// camera clips can't play straight from a file: their sound is made first.
import { render, type Mix } from "../media/audioEngine";
import { timelineEnd } from "../media/regions";
import type { Project } from "./compositor";
import { localTime, plainSpeed, regionBefore, sourceTime, type Clip, type Region, type Timeline, type Track } from "./model";

export type VideoMix = Mix<Region, Track, Timeline>;
interface Job { key: string; make(): Promise<AudioBuffer> }
const deepest = 4;
const madeRate = 48000;

// The clip a region's sound comes from, and when that clip starts in the region's: a camera clip sounds like its first camera.
function soundClip(project: Project, r: Region): { clip: Clip; from: number } | null {
  const clip = r.kind === "clip" ? project.clip(r.clipId) : undefined;
  if (clip?.kind !== "cameras") return clip && (clip.hasSound || clip.kind === "timeline") ? { clip, from: 0 } : null;
  const camera = clip.made.cameras?.find((x) => project.clip(x.clipId)?.hasSound);
  return camera ? { clip: project.clip(camera.clipId)!, from: camera.offset } : null;
}

// Every clip whose sound a timeline needs, in timelines inside it too.
export function soundClips(project: Project, timelineId: number, depth = 0): number[] {
  if (depth > deepest) return [];
  return [...new Set(project.regionsOf(timelineId).flatMap((r) => {
    const found = soundClip(project, r);
    if (!found) return [];
    return found.clip.kind === "timeline" ? soundClips(project, found.clip.made.timelineId!, depth + 1) : [found.clip.id];
  }))];
}

// The mix, with the sounds in `made` in place, jobs for the ones still to make, and the `keys` of all it needs, made or
// not. `soundOf` gives a clip's sound once it is read.
export function mixOf(project: Project, timelineId: number, soundOf: (clipId: number) => AudioBuffer | undefined, made: ReadonlyMap<string, AudioBuffer>, depth = 0): { mix: VideoMix; jobs: Job[]; keys: string[] } {
  const timeline = { ...project.timeline(timelineId)! };
  const tracks = project.tracksOf(timelineId).map((t) => ({ ...t }));
  const all = project.regionsOf(timelineId);
  const buffers: VideoMix["buffers"] = new Map();
  const jobs: Job[] = [];
  const keys: string[] = [];
  let ids = 0;
  const regions = all.flatMap((original): Region[] => {
    const r = crossfaded(project, all, original);
    const found = soundClip(project, r);
    if (!found) return [];
    const { clip, from } = found;
    const nested = clip.kind === "timeline" ? clip.made.timelineId! : null;
    if (nested !== null && (depth >= deepest || !project.timeline(nested))) return [];
    const inside = nested === null ? null : mixOf(project, nested, soundOf, made, depth + 1);
    const sound = inside ? null : soundOf(clip.id);
    if (!inside && !sound) return [];
    if (sound && plainSpeed(r.look) && r.offset - from * r.rate >= 0) {
      buffers.set(clip.id, sound);
      return [{ ...r, clipId: clip.id, offset: r.offset - from * r.rate }];
    }
    const { id: _id, trackId: _track, start: _start, gain: _gain, fadeIn: _in, fadeOut: _out, effects: _effects, look, steady: _steady, ...part } = r;
    const key = JSON.stringify([part, look.speed, look.reverse, look.keys.speed, from, clip.url, inside && [inside.mix.timeline, inside.mix.tracks, inside.mix.regions, inside.jobs.map((j) => j.key)]]);
    keys.push(...(inside?.keys ?? []), key);
    const ready = made.get(key);
    if (!ready) {
      jobs.push(...(inside?.jobs ?? []));
      // One made inside comes first.
      if (!inside?.jobs.length) jobs.push({ key, make: async () => {
        const source = sound ?? await render(inside!.mix, 0, Math.max(0.05, timelineEnd(project.regionsOf(nested!))), { rate: madeRate, tail: false });
        return retimed(source, r, clip.duration || source.duration, from);
      } });
      return [];
    }
    const id = -(++ids);
    buffers.set(id, ready);
    return [{ ...r, clipId: id, offset: 0, rate: 1 }];
  });
  return { mix: { timeline, tracks, regions, buffers }, jobs, keys };
}

// The mix with every sound made, reading what isn't yet.
export async function fullMix(project: Project, timelineId: number, need: (clipId: number) => Promise<AudioBuffer>, signal?: AbortSignal): Promise<VideoMix> {
  const sounds = new Map<number, AudioBuffer>();
  for (const id of soundClips(project, timelineId)) {
    signal?.throwIfAborted();
    sounds.set(id, await need(id));
  }
  const made = new Map<string, AudioBuffer>();
  for (;;) {
    const { mix, jobs } = mixOf(project, timelineId, (id) => sounds.get(id), made);
    if (!jobs.length) return mix;
    for (const job of jobs) {
      signal?.throwIfAborted();
      made.set(job.key, await job.make());
    }
  }
}

// A region's sound across a transition: it goes on under the next one, which fades in over it.
function crossfaded(project: Project, all: Region[], r: Region): Region {
  const into = r.look.transition;
  const next = all.find((other) => other.look.transition && other.id !== r.id && regionBefore(all, other)?.id === r.id);
  if (!into && !next) return r;
  const clip = project.clip(r.clipId);
  const out = { ...r };
  if (into && regionBefore(all, r)) out.fadeIn = Math.max(r.fadeIn, into.length);
  if (next && clip && plainSpeed(r.look)) {
    const spare = Math.max(0, (clip.duration - r.offset) / r.rate - r.length);
    const more = Math.min(next.look.transition!.length, spare);
    if (more > 0.01) Object.assign(out, { length: r.length + more, fadeOut: Math.max(r.fadeOut, more) });
  }
  return out;
}

// The part of a sound a region plays, at the speed and in the direction it plays it.
function retimed(source: AudioBuffer, r: Region, duration: number, from: number): AudioBuffer {
  const rate = source.sampleRate;
  const out = new AudioBuffer({ numberOfChannels: source.numberOfChannels, length: Math.max(1, Math.ceil(r.length * rate)), sampleRate: rate });
  const block = 128;
  const places = Float64Array.from({ length: Math.ceil(out.length / block) + 1 }, (_, i) => (sourceTime(r, localTime(r, r.start + (i * block) / rate), duration) - from) * rate);
  for (let channel = 0; channel < source.numberOfChannels; channel++) {
    const [data, result] = [source.getChannelData(channel), out.getChannelData(channel)];
    for (let i = 0; i < result.length; i++) {
      const b = Math.floor(i / block);
      const place = places[b]! + ((places[b + 1]! - places[b]!) * (i - b * block)) / block;
      const at = Math.floor(place);
      if (at < 0 || at + 1 >= data.length) continue;
      result[i] = data[at]! + (data[at + 1]! - data[at]!) * (place - at);
    }
  }
  return out;
}
