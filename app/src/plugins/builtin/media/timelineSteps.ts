// Changes to a timeline an agent asks for in one go, as a list of steps done in order: adding clips, moving, trimming,
// splitting, fading, effects. Audio and Video bring what differs. Only the difference is saved, as one commit.
import type { ApiValue } from "../../../api/types";
import type { Changes } from "../../batch";
import type { EffectParameter, EffectValues } from "../../types";
import { effectKinds, newEffect, type Effect } from "./audioEffects";
import { cutTime, closeGaps, openGap, regionEnd, splitRegion, type Region, type TimelineEdit } from "./regions";

export interface StepRegion extends Region { timelineId: number; effects: Effect[] }
export interface StepTrack { id: number; timelineId: number; name: string; position: number; gain: number; pan: number; mute: boolean; solo: boolean; mono: boolean; color: string; effects: Effect[] }
export interface StepTimeline { id: number; name: string; bpm: number; gain: number; effects: Effect[] }
export interface StepClip { id: number; name: string; duration: number }
export type Step = Record<string, unknown>;

export interface TimelineState<M extends StepTimeline, T extends StepTrack, R extends StepRegion> { timeline: M; tracks: T[]; regions: R[]; last: number | null }
export interface StepKit<M extends StepTimeline, T extends StepTrack, R extends StepRegion> {
  clips: StepClip[];
  // How long a clip without a length of its own is shown; null for one that can't be placed yet.
  stillSeconds(clip: StepClip): number | null;
  newTrack(state: TimelineState<M, T, R>, name: string | undefined): Omit<T, "id">;
  // The tracks a clip goes on when none is named, the best first.
  tracksFor(state: TimelineState<M, T, R>, clip: StepClip | null): T[];
  newRegion(clipId: number, start: number, length: number): Omit<R, "id" | "trackId" | "timelineId">;
  // The channel's own values in a "set" or "add" step, and in a "track" and "timeline" step.
  setRegion?(r: R, step: Step, state: TimelineState<M, T, R>): R;
  setTrack?(t: T, step: Step): T;
  setTimeline?(m: M, step: Step): M;
  // How long its clip is at the speed it plays, when more than its rate changes that; null for one without an end.
  clipLength?(r: R): number | null;
  // Changes a region's speed, for channels that keep more than its rate.
  atRate?(r: R, rate: number): R;
  // Steps only this channel has.
  steps?: Record<string, (state: TimelineState<M, T, R>, step: Step, tools: StepTools<T, R>) => void>;
}
export interface StepTools<T, R> { nextId(): number; regionsOf(step: Step): R[]; change(ids: number[], to: (r: R) => R): void; trackAt(step: Step, clip: StepClip | null, start: number, length: number): T }

const mostSteps = 200;
export const has = (step: Step, key: string) => step[key] !== undefined && step[key] !== null && step[key] !== "";
export function numberIn(step: Step, key: string, min = -Infinity, max = Infinity): number | undefined {
  if (!has(step, key)) return undefined;
  const value = Number(step[key]);
  if (!Number.isFinite(value)) throw new Error(`${key} must be a number.`);
  return Math.min(max, Math.max(min, value));
}
const needed = (step: Step, key: string, min?: number, max?: number) => {
  const value = numberIn(step, key, min, max);
  if (value === undefined) throw new Error(`${key} is missing.`);
  return value;
};
export const flagIn = (step: Step, key: string) => (has(step, key) ? step[key] === true || step[key] === 1 || step[key] === "1" || step[key] === "true" : undefined);
const same = (a: string, b: unknown) => a.trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
const stem = (name: string) => name.replace(/\.[^.]+$/, "");
export function named<N extends { id: number; name: string }>(list: N[], wanted: unknown, what: string): N {
  const found = list.find((n) => same(n.name, wanted)) ?? list.find((n) => same(stem(n.name), stem(String(wanted ?? "")))) ?? list.find((n) => String(n.id) === String(wanted ?? "").replace(/^#/, ""));
  if (!found) throw new Error(`No ${what} "${String(wanted ?? "")}". There are: ${list.map((n) => n.name).join(", ") || "none"}.`);
  return found;
}

// Settings given for an effect, kept to what it takes.
export function effectValues(parameters: readonly EffectParameter[], given: unknown): EffectValues {
  const values: EffectValues = {};
  for (const [key, value] of Object.entries((given ?? {}) as Record<string, unknown>)) {
    const p = parameters.find((q) => q.key === key);
    if (!p) throw new Error(`It has no setting "${key}". Its settings: ${parameters.map((q) => q.key).join(", ") || "none"}.`);
    if (p.type !== "number") values[key] = value as EffectValues[string];
    else if (!Number.isFinite(Number(value))) throw new Error(`${key} must be a number.`);
    else values[key] = Math.min(p.max, Math.max(p.min, Number(value)));
  }
  return values;
}
export const effectLine = (type: string, parameters: readonly EffectParameter[] = []) =>
  `- ${type}${parameters.length ? `: ${parameters.map((p) => (p.type === "number" ? `${p.key} ${p.min} to ${p.max} (${p.default})` : `${p.key} (${String(p.default)})`)).join(", ")}` : ""}`;
export const audioEffectLines = () => effectKinds.map((k) => effectLine(k.type, k.parameters));

function withEffect(effects: Effect[], step: Step): Effect[] {
  const kind = effectKinds.find((k) => same(k.type, step.type) || same(k.label, step.type));
  if (!kind) throw new Error(`No sound effect "${String(step.type ?? "")}". There are: ${effectKinds.map((k) => k.type).join(", ")}.`);
  const others = effects.filter((e) => e.type !== kind.type);
  if (flagIn(step, "remove")) return others;
  const now = effects.find((e) => e.type === kind.type) ?? newEffect(kind.type);
  const next = { ...now, on: true, values: { ...now.values, ...(effectValues(kind.parameters, step.values) as Record<string, number>) } };
  return effects.includes(now) ? effects.map((e) => (e === now ? next : e)) : [...effects, next];
}

export function parseSteps(text: unknown): Step[] {
  let steps: unknown;
  try {
    steps = JSON.parse(String(text));
  } catch {
    throw new Error("steps must be a JSON list of steps.");
  }
  if (!Array.isArray(steps) || !steps.length || steps.length > mostSteps || steps.some((s) => !s || typeof s !== "object")) throw new Error(`steps must list 1 to ${mostSteps} steps.`);
  return steps as Step[];
}

// Runs the steps on a copy of the timeline. New tracks and regions have ids below 0 until they are saved.
export function runSteps<M extends StepTimeline, T extends StepTrack, R extends StepRegion>(before: Omit<TimelineState<M, T, R>, "last">, steps: Step[], kit: StepKit<M, T, R>): TimelineState<M, T, R> {
  const state: TimelineState<M, T, R> = { ...structuredClone(before), last: null };
  let made = Math.min(0, ...state.tracks.map((t) => t.id), ...state.regions.map((r) => r.id));
  const nextId = () => --made;
  const clipOf = (r: Region) => kit.clips.find((c) => c.id === r.clipId);
  // Within its clip and the timeline, with fades that fit.
  const fitted = (r: R): R => {
    const played = kit.clipLength?.(r);
    const source = played === undefined ? clipOf(r)?.duration ?? 0 : played !== null && Number.isFinite(played) ? played : 0;
    const offset = source ? Math.min(Math.max(0, r.offset), Math.max(0, source - 0.05)) : Math.max(0, r.offset);
    const length = Math.max(0.05, source ? Math.min(r.length, (source - offset) / r.rate) : r.length);
    const fadeIn = Math.min(r.fadeIn, length);
    return { ...r, start: Math.max(0, r.start), offset, length, fadeIn, fadeOut: Math.min(r.fadeOut, length - fadeIn) };
  };
  const change = (ids: number[], to: (r: R) => R) => { state.regions = state.regions.map((r) => (ids.includes(r.id) ? fitted(to(r)) : r)); };
  const regionsOf = (step: Step): R[] => {
    const wanted = step.region;
    if (same("all", wanted)) return state.regions;
    const ids = (Array.isArray(wanted) ? wanted : [wanted]).map((id) => (same("last", id) ? state.last : Number(String(id ?? "").replace(/^#/, ""))));
    return ids.map((id, i) => {
      const found = state.regions.find((r) => r.id === id);
      if (!found) throw new Error(`No region "${String((Array.isArray(wanted) ? wanted : [wanted])[i] ?? "")}". region is an id from the list, "last" for the one added last, a list of those, or "all".`);
      return found;
    });
  };
  const addTrack = (name?: string): T => {
    const track = { ...kit.newTrack(state, name), id: nextId(), timelineId: state.timeline.id } as T;
    state.tracks = [...state.tracks, track].sort((a, b) => a.position - b.position);
    return track;
  };
  const trackAt = (step: Step, clip: StepClip | null, start: number, length: number): T => {
    if (has(step, "track")) return state.tracks.find((t) => same(t.name, step.track)) ?? addTrack(String(step.track).trim());
    const free = (t: T) => !state.regions.some((r) => r.trackId === t.id && r.start < start + length - 0.005 && regionEnd(r) > start + 0.005);
    return kit.tracksFor(state, clip).find(free) ?? addTrack();
  };
  const apply = (edit: TimelineEdit<R>) => {
    const changed = new Map((edit.changes ?? []).map((c) => [c.id, c.values]));
    state.regions = [
      ...state.regions.filter((r) => !edit.removed?.includes(r.id)).map((r) => (changed.has(r.id) ? { ...r, ...changed.get(r.id) } : r)),
      ...(edit.added ?? []).map((r) => ({ ...r, id: nextId() }) as R),
    ];
  };
  const withValues = (r: R, step: Step): R => {
    let next = { ...r };
    const rate = numberIn(step, "rate", 0.1, 10);
    if (rate !== undefined && rate !== r.rate) {
      next = { ...(kit.atRate?.(next, rate) ?? next), rate, length: next.length * r.rate / rate };
    }
    next.start = numberIn(step, "at", 0) ?? next.start;
    next.offset = numberIn(step, "from", 0) ?? next.offset;
    next.length = numberIn(step, "length", 0.05) ?? next.length;
    next.gain = numberIn(step, "gain", 0, 4) ?? next.gain;
    next.fadeIn = numberIn(step, "fade_in", 0) ?? next.fadeIn;
    next.fadeOut = numberIn(step, "fade_out", 0) ?? next.fadeOut;
    return kit.setRegion?.(next, step, state) ?? next;
  };
  const tools: StepTools<T, R> = { nextId, regionsOf, change, trackAt };

  const common: Record<string, (step: Step) => void> = {
    add(step) {
      const clip = named(kit.clips, step.clip, "clip");
      const length = clip.duration || kit.stillSeconds(clip);
      if (!length) throw new Error(`How long "${clip.name}" is isn't known yet.`);
      const start = numberIn(step, "at", 0) ?? Math.max(0, ...state.regions.map(regionEnd));
      const made = fitted(withValues({ ...kit.newRegion(clip.id, start, length), id: nextId(), trackId: 0, timelineId: state.timeline.id } as R, { ...step, at: start }));
      state.regions = [...state.regions, { ...made, trackId: trackAt(step, clip, made.start, made.length).id }];
      state.last = made.id;
    },
    set(step) {
      const ids = regionsOf(step).map((r) => r.id);
      const track = has(step, "track") ? trackAt(step, null, 0, 0).id : null;
      change(ids, (r) => ({ ...withValues(r, step), ...(track === null ? {} : { trackId: track }) }));
    },
    split(step) {
      const at = needed(step, "at", 0);
      const list = has(step, "region") ? regionsOf(step) : state.regions;
      const parts = list.flatMap((r) => {
        const { id, ...rest } = r;
        const halves = splitRegion(rest as Omit<R, "id"> & Omit<Region, "id">, at);
        return halves ? [{ id, halves }] : [];
      });
      if (!parts.length) throw new Error(`No region is under ${at} s.`);
      apply({ changes: parts.map((p) => ({ id: p.id, values: p.halves[0] as Partial<R> })), added: parts.map((p) => p.halves[1] as unknown as Omit<R, "id">) });
      state.last = state.regions.at(-1)!.id;
    },
    duplicate(step) {
      const list = regionsOf(step);
      const from = Math.min(...list.map((r) => r.start));
      const span = Math.max(...list.map(regionEnd)) - from;
      const times = Math.round(numberIn(step, "times", 1, 100) ?? 1);
      const by = has(step, "at") ? needed(step, "at", 0) - from : span;
      for (let i = 0; i < times; i++) apply({ added: list.map((r) => ({ ...r, start: r.start + by + span * i })) });
      state.last = state.regions.at(-1)!.id;
    },
    remove(step) {
      const ids = regionsOf(step).map((r) => r.id);
      apply(flagIn(step, "close") ? closeGaps(state.regions, ids) : { removed: ids });
    },
    cut(step) {
      const [from, to] = [needed(step, "from", 0), needed(step, "to", 0)];
      if (to <= from) throw new Error("to must be after from.");
      apply(cutTime(state.regions, from, to));
    },
    gap: (step) => apply(openGap(state.regions, needed(step, "at", 0), needed(step, "length", 0.01))),
    effect(step) {
      if (has(step, "region")) return change(regionsOf(step).map((r) => r.id), (r) => ({ ...r, effects: withEffect(r.effects, step) }));
      if (!has(step, "track")) return void (state.timeline = { ...state.timeline, effects: withEffect(state.timeline.effects, step) });
      const track = named(state.tracks, step.track, "track");
      state.tracks = state.tracks.map((t) => (t.id === track.id ? { ...t, effects: withEffect(t.effects, step) } : t));
    },
    track(step) {
      const { id } = state.tracks.find((t) => same(t.name, step.track)) ?? addTrack(String(step.track ?? "").trim() || undefined);
      if (flagIn(step, "remove")) {
        state.tracks = state.tracks.filter((t) => t.id !== id);
        state.regions = state.regions.filter((r) => r.trackId !== id);
        return;
      }
      state.tracks = state.tracks.map((t) => {
        if (t.id !== id) return t;
        const next = { ...t, name: has(step, "name") ? String(step.name) : t.name, gain: numberIn(step, "gain", 0, 4) ?? t.gain, pan: numberIn(step, "pan", -1, 1) ?? t.pan,
          mute: flagIn(step, "mute") ?? t.mute, solo: flagIn(step, "solo") ?? t.solo, mono: flagIn(step, "mono") ?? t.mono };
        return kit.setTrack?.(next, step) ?? next;
      });
    },
    timeline(step) {
      const m = state.timeline;
      const next = { ...m, name: has(step, "name") ? String(step.name) : m.name, bpm: numberIn(step, "bpm", 20, 400) ?? m.bpm, gain: numberIn(step, "gain", 0, 4) ?? m.gain };
      state.timeline = kit.setTimeline?.(next, step) ?? next;
    },
  };
  steps.forEach((step, i) => {
    const name = String(step.do ?? "").trim().toLowerCase();
    try {
      if (kit.steps && Object.hasOwn(kit.steps, name)) kit.steps[name]!(state, step, tools);
      else if (Object.hasOwn(common, name)) common[name]!(step);
      else throw new Error(`do is one of: ${[...Object.keys(common), ...Object.keys(kit.steps ?? {})].join(", ")}.`);
    } catch (e) {
      throw new Error(`Nothing was changed. Step ${i + 1} (${name || "no do"}): ${(e as Error).message}`);
    }
  });
  return state;
}

type Columns = Record<string, ApiValue>;
export interface StepTables<M, T, R> {
  timelines: string; tracks: string; regions: string;
  timelineColumns(values: Partial<M>): Columns; trackColumns(values: Partial<T>): Columns; regionColumns(values: Partial<R>): Columns;
}
// Puts what the steps changed in `changes`. A timeline with an id below 0 is new.
export function saveSteps<M extends StepTimeline, T extends StepTrack, R extends StepRegion>(changes: Changes, channelId: number, before: Omit<TimelineState<M, T, R>, "last">, after: TimelineState<M, T, R>, t: StepTables<M, T, R>): void {
  const different = (now: Columns, was: Columns) => Object.fromEntries(Object.entries(now).filter(([key, value]) => value !== was[key]));
  const isNew = before.timeline.id < 0;
  const timeline = isNew ? changes.insert(t.timelines, { ...t.timelineColumns(after.timeline), channel_id: channelId }) : before.timeline.id;
  if (!isNew) {
    const values = different(t.timelineColumns(after.timeline), t.timelineColumns(before.timeline));
    if (Object.keys(values).length) changes.update(t.timelines, values, { id: before.timeline.id });
  }
  const refs = new Map<number, ReturnType<Changes["insert"]>>();
  const save = <N extends { id: number }>(table: string, was: N[], now: N[], columns: (values: Partial<N>) => Columns, more: (row: N) => Record<string, ApiValue | ReturnType<Changes["insert"]>>) => {
    for (const row of now) {
      const old = was.find((o) => o.id === row.id);
      if (row.id < 0 || !old) {
        refs.set(row.id, changes.insert(table, { ...columns(row), ...more(row), channel_id: channelId, timeline_id: timeline }));
        continue;
      }
      const values = { ...different(columns(row), columns(old)), ...Object.fromEntries(Object.entries(more(row)).filter(([key, value]) => typeof value === "object" && value !== null && key)) };
      if (Object.keys(values).length) changes.update(table, values as Columns, { id: row.id });
    }
    for (const old of was) if (!now.some((row) => row.id === old.id)) changes.update(table, { deleted: true }, { id: old.id });
  };
  // New tracks first: a region moved to one names it by its insert, which an update can't, so that region is made anew.
  save(t.tracks, before.tracks, after.tracks, t.trackColumns, () => ({}));
  const moved = after.regions.map((r) => (r.id > 0 && r.trackId < 0 ? { ...r, id: -1e9 - r.id } : r));
  save(t.regions, before.regions, moved, t.regionColumns, (r): Record<string, ApiValue | ReturnType<Changes["insert"]>> => (r.id < 0 ? { track_id: refs.get(r.trackId) ?? r.trackId } : {}));
}

const seconds = (n: number) => `${Number(n.toFixed(2))} s`;
// A timeline's tracks and regions for an agent, with the ids steps take.
export function timelineLines<T extends StepTrack, R extends StepRegion>(tracks: T[], regions: R[], nameOf: (r: R) => string, more: (r: R) => string[] = () => []): string[] {
  return [...tracks].sort((a, b) => a.position - b.position || a.id - b.id).map((track) => {
    const about = [track.gain !== 1 && `gain ${track.gain}`, track.pan && `pan ${track.pan}`, track.mute && "muted", ...track.effects.map((e) => e.type)].filter(Boolean).join(", ");
    const on = regions.filter((r) => r.trackId === track.id).sort((a, b) => a.start - b.start).map((r) => {
      const details = [r.offset && `from ${seconds(r.offset)}`, r.gain !== 1 && `gain ${r.gain}`, r.rate !== 1 && `rate ${r.rate}`, r.fadeIn && `fade in ${seconds(r.fadeIn)}`, r.fadeOut && `fade out ${seconds(r.fadeOut)}`,
        ...r.effects.map((e) => e.type), ...more(r)].filter(Boolean).join(", ");
      return `#${r.id} ${nameOf(r)} at ${seconds(r.start)} for ${seconds(r.length)}${details ? ` (${details})` : ""}`;
    });
    return `- ${track.name}${about ? ` (${about})` : ""}: ${on.join("; ") || "empty"}`;
  });
}

export const stepsHelp = "steps is a JSON list done in order, all or nothing, times in seconds: "
  + `{"do":"add","clip":name,"at":0,"track":name (empty: a free one, made if needed),"from":where in the clip,"length","gain" (1 is as it is),"fade_in","fade_out","rate" (speed)}, `
  + `{"do":"set","region":id, and any of those to change}, {"do":"split","at","region" (empty: every track)}, {"do":"duplicate","region","at","times"}, `
  + `{"do":"remove","region","close":true to close the gap}, {"do":"cut","from","to"} (takes that time out of every track), {"do":"gap","at","length"}, `
  + `{"do":"effect","type","values":{...},"region" or "track" (neither: the whole mix),"remove":true}, {"do":"track","track":name (made if new),"name","gain","pan" (-1 to 1),"mute","solo","remove"}, `
  + `{"do":"timeline","name","bpm","gain"}. region is an id from the list, "last" for the one added last, a list of those, or "all". `;
