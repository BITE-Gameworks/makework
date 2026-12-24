// What is picked on a timeline as one sound: the selected regions by themselves, else everything heard in the selected
// range.
import { render, type Mix, type MixRegion } from "./audioEngine";
import { regionEnd } from "./regions";

export interface PickedSound {
  name: string;
  seconds: number;
  // Where it starts on the timeline.
  at: number;
  // The part of it the range covers, when the range is within picked regions.
  part?: { from: number; to: number };
  render(rate: number): Promise<AudioBuffer>;
}

export function pickedSound(mix: Mix, selected: readonly Pick<MixRegion, "id">[], range: { from: number; to: number } | null, nameOf: (region: MixRegion) => string): PickedSound | null {
  const ids = new Set(selected.map((r) => r.id));
  const own = mix.regions.filter((r) => ids.has(r.id));
  const span = own.length ? { from: Math.min(...own.map((r) => r.start)), to: Math.max(...own.map(regionEnd)) } : ids.size ? null : range;
  const heard = own.length ? own : mix.regions.filter((r) => span && r.start < span.to && regionEnd(r) > span.from);
  if (!span || !heard.length) return null;
  // Picked regions go back on a timeline whose tracks and master have their effects already.
  const plain = { gain: 1, effects: [] };
  const source: Mix = own.length
    ? { ...mix, timeline: plain, regions: own, tracks: mix.tracks.map((t) => ({ ...plain, id: t.id, pan: 0, mute: false, solo: false, mono: false })) } : mix;
  const part = own.length && range ? { from: Math.max(0, range.from - span.from), to: Math.min(span.to, range.to) - span.from } : null;
  return {
    name: own.length === 1 ? nameOf(own[0]!) : own.length ? `${own.length} regions` : "Selected range",
    seconds: span.to - span.from, at: span.from,
    ...(part && part.to > part.from ? { part } : {}),
    async render(rate) {
      if (heard.some((r) => !mix.buffers.has(r.clipId))) throw new Error("Some of these sounds haven't loaded on this device yet.");
      return render(source, span.from, span.to, { rate, tail: false });
    },
  };
}
