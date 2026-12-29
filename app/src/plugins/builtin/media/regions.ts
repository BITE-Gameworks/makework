// Regions: the parts of clips placed on a timeline's tracks, and what editing does to them. No signals or drawing here.

export interface Region {
  id: number; trackId: number; clipId: number;
  // Timeline seconds, and `offset` in the clip's own seconds.
  start: number; length: number; offset: number;
  gain: number; fadeIn: number; fadeOut: number; rate: number;
}

// One action's changes to a timeline's regions, saved together as one undo step.
export interface TimelineEdit<R extends Region = Region> {
  changes?: { id: number; values: Partial<R> }[];
  removed?: number[];
  added?: Omit<R, "id">[];
}

export type DragMode = "move" | "trim-start" | "trim-end" | "fade-in" | "fade-out" | "gain" | "slip" | "roll";
export interface Drag { mode: DragMode; ids: number[]; dt: number; tracks: number; copy: boolean; value: number }

export const regionEnd = (r: Pick<Region, "start" | "length">) => r.start + r.length;
export const timelineEnd = (regions: Region[]) => regions.reduce((end, r) => Math.max(end, regionEnd(r)), 0);

export function formatTime(seconds: number, precise = true) {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${(precise ? rest.toFixed(2) : Math.floor(rest).toString()).padStart(precise ? 5 : 2, "0")}`;
}

// Whether an effect turns the region's sound around, so its start plays the end of its part of the clip.
const isTurned = (r: object) => ((r as { effects?: { type: string; on: boolean }[] }).effects ?? []).filter((e) => e.on && e.type === "reverse").length % 2 === 1;
// The offset of the part of a region that plays between two timeline seconds.
const offsetOf = (r: Omit<Region, "id">, from: number, to: number) => r.offset + (isTurned(r) ? regionEnd(r) - to : from - r.start) * r.rate;
// What else changes when a region is shortened to end at `to`.
const startPart = (r: Omit<Region, "id">, to: number) => (isTurned(r) ? { offset: offsetOf(r, r.start, to) } : {});

// The two halves of a region cut at `at` (timeline seconds), or null when `at` isn't inside it.
export function splitRegion<R extends Omit<Region, "id">>(r: R, at: number): [Partial<Region>, R] | null {
  if (at <= r.start + 0.005 || at >= regionEnd(r) - 0.005) return null;
  return [
    { length: at - r.start, ...startPart(r, at), fadeOut: 0, fadeIn: Math.min(r.fadeIn, at - r.start) },
    { ...r, start: at, offset: offsetOf(r, at, regionEnd(r)), length: regionEnd(r) - at, fadeIn: 0, fadeOut: Math.min(r.fadeOut, regionEnd(r) - at) },
  ];
}

// What cutting [from, to) out of the timeline does to each region: moved, trimmed, removed or split in two.
export function cutTime<R extends Region>(regions: R[], from: number, to: number): TimelineEdit<R> {
  const cut = to - from;
  const changes: { id: number; values: Partial<Region> }[] = [];
  const removed: number[] = [];
  const added: Omit<R, "id">[] = [];
  const fit = (r: Region, length: number) => ({ fadeIn: Math.min(r.fadeIn, length), fadeOut: Math.min(r.fadeOut, length) });
  for (const r of regions) {
    const end = regionEnd(r);
    if (end <= from) continue;
    if (r.start >= to) changes.push({ id: r.id, values: { start: r.start - cut } });
    else if (r.start >= from && end <= to) removed.push(r.id);
    else if (r.start < from && end > to) {
      changes.push({ id: r.id, values: { length: from - r.start, ...startPart(r, from), ...fit(r, from - r.start), fadeOut: 0 } });
      const { id: _, ...rest } = r;
      added.push({ ...rest, start: from, offset: offsetOf(r, to, end), length: end - to, fadeIn: 0, fadeOut: Math.min(r.fadeOut, end - to) });
    } else if (r.start < from) changes.push({ id: r.id, values: { length: from - r.start, ...startPart(r, from), ...fit(r, from - r.start) } });
    else changes.push({ id: r.id, values: { start: from, offset: offsetOf(r, to, end), length: end - to, ...fit(r, end - to) } });
  }
  return { changes: changes as TimelineEdit<R>["changes"], removed, added };
}

// Removes regions and moves what is after them on their tracks earlier, so no gap is left.
export function closeGaps<R extends Region>(regions: R[], ids: number[]): TimelineEdit<R> {
  const gone = regions.filter((r) => ids.includes(r.id));
  const changes = regions.filter((r) => !ids.includes(r.id)).flatMap((r) => {
    const before = gone.filter((g) => g.trackId === r.trackId && g.start < r.start).reduce((sum, g) => sum + g.length, 0);
    return before ? [{ id: r.id, values: { start: Math.max(0, r.start - before) } as Partial<R> }] : [];
  });
  return { removed: ids, changes };
}

// Opens `length` seconds at `at` for something new: what is after moves later, and what is across it is cut in two.
export function openGap<R extends Region>(regions: R[], at: number, length: number): TimelineEdit<R> {
  const changes: { id: number; values: Partial<R> }[] = [];
  const added: Omit<R, "id">[] = [];
  for (const r of regions) {
    if (r.start >= at - 0.005) changes.push({ id: r.id, values: { start: r.start + length } as Partial<R> });
    else {
      const { id, ...rest } = r;
      const halves = splitRegion(rest as Omit<R, "id"> & Omit<Region, "id">, at);
      if (!halves) continue;
      changes.push({ id, values: halves[0] as Partial<R> });
      added.push({ ...halves[1], start: halves[1].start + length });
    }
  }
  return { changes, added };
}

// A region's level over time as points (timeline seconds, gain) joined by straight lines.
export function levelPoints(r: Pick<Region, "start" | "length" | "gain" | "fadeIn" | "fadeOut">): [number, number][] {
  const fadeIn = Math.min(r.fadeIn, r.length);
  const fadeOut = Math.min(r.fadeOut, r.length - fadeIn);
  const end = r.start + r.length;
  return [
    [r.start, fadeIn > 0 ? 0 : r.gain], [r.start + fadeIn, r.gain], [end - fadeOut, r.gain], [end, fadeOut > 0 ? 0 : r.gain],
  ];
}

export function levelAt(points: [number, number][], t: number) {
  if (t <= points[0]![0]) return points[0]![1];
  for (let i = 1; i < points.length; i++) {
    const [t1, v1] = points[i]!;
    const [t0, v0] = points[i - 1]!;
    if (t <= t1) return t1 > t0 ? v0 + ((v1 - v0) * (t - t0)) / (t1 - t0) : v1;
  }
  return points.at(-1)![1];
}

// A region with a drag applied. `order` is the tracks from top to bottom, `source` the clip's length in seconds, null for
// one that has no start or end (a still picture).
export function dragRegion<R extends Region>(r: R, d: Drag, order: number[], source: number | null): R {
  const longest = source ?? Infinity;
  // How many seconds of the clip are left before and after what the region plays.
  const [before, after] = [source === null ? Infinity : r.offset / r.rate, (longest - r.offset) / r.rate - r.length];
  const [earlier, later] = isTurned(r) ? [after, before] : [before, after];
  switch (d.mode) {
    case "move": {
      const index = Math.max(0, Math.min(order.length - 1, order.indexOf(r.trackId) + d.tracks));
      return { ...r, start: Math.max(0, r.start + d.dt), trackId: order[index] ?? r.trackId };
    }
    case "trim-start": {
      const dt = Math.max(-earlier, -r.start, Math.min(r.length - 0.01, d.dt));
      return { ...r, start: r.start + dt, offset: offsetOf(r, r.start + dt, regionEnd(r)), length: r.length - dt };
    }
    case "trim-end": {
      const length = Math.max(0.01, r.length + Math.min(later, d.dt));
      return { ...r, length, offset: offsetOf(r, r.start, r.start + length) };
    }
    // Shows another part of the clip in the same place.
    case "slip": return source === null ? r : { ...r, offset: Math.max(0, Math.min(Math.max(0, longest - r.length * r.rate), r.offset - d.dt * r.rate)) };
    // Moves the cut between two regions: the first of `ids` ends there and the second starts there.
    case "roll": return dragRegion(r, { ...d, mode: d.ids[0] === r.id ? "trim-end" : "trim-start" }, order, source);
    case "fade-in": return { ...r, fadeIn: Math.max(0, Math.min(r.length - r.fadeOut, r.fadeIn + d.dt)) };
    case "fade-out": return { ...r, fadeOut: Math.max(0, Math.min(r.length - r.fadeIn, r.fadeOut - d.dt)) };
    case "gain": return { ...r, gain: Math.max(0, Math.min(4, r.gain * 10 ** (d.value / 20))) };
  }
}

// A move as far as every region can go, so several keep their distances: none before 0, none past the outer tracks.
export function moveTogether(regions: Region[], d: Drag, order: number[]): Drag {
  const list = regions.filter((r) => d.ids.includes(r.id));
  if (d.mode !== "move" || !list.length) return d;
  const rows = list.map((r) => order.indexOf(r.trackId));
  return {
    ...d, dt: Math.max(d.dt, -Math.min(...list.map((r) => r.start))),
    tracks: Math.max(-Math.min(...rows), Math.min(order.length - 1 - Math.max(...rows), d.tracks)),
  };
}

// Copied regions put down at `at`, the topmost on `row` of the tracks, or lower ones as high as lets all of them fit.
export function placeCopies<R extends Region>(copied: { row: number; region: Omit<R, "id"> }[], at: number, row: number, order: number[]): Omit<R, "id">[] {
  if (!copied.length || !order.length) return [];
  const first = Math.min(...copied.map((c) => c.region.start));
  const top = Math.min(...copied.map((c) => c.row));
  const deep = Math.max(...copied.map((c) => c.row)) - top;
  const from = Math.max(0, Math.min(row, order.length - 1 - deep));
  return copied.map(({ row: own, region }) => ({
    ...region, start: at + region.start - first, trackId: order[Math.min(order.length - 1, from + own - top)]!,
  }));
}

// The nearest grid step or edge to `t`; an edge counts within `reach` seconds.
export function snapTime(t: number, step: number, edges: number[], reach: number) {
  let best = Math.round(t / step) * step;
  let distance = Math.abs(best - t);
  for (const edge of edges) {
    const d = Math.abs(edge - t);
    if (d < reach && d < distance) { best = edge; distance = d; }
  }
  return distance <= Math.max(reach, step / 2) ? best : t;
}
