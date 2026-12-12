// A rig's pose at a moment of an animation with its parameters set: bone values, layer looks, and the layer boxes
// that follow. Bones start from their saved values; animation keys replace values, then parameters add theirs.
import type { Change, DesignNode, Rigid } from "./model";
import {
  boneWorlds, followBones, followersOf, type BoneField, type Ease, type Rig, type RigAnimation, type RigParam, type TimeKey, type Track,
} from "./rig";

export interface PoseState {
  animation: string | null;
  time: number;                       // seconds
  params: Record<string, number>;     // slider values set here, else each parameter's default
}

const eased = (ease: Ease, u: number) => (ease === "step" ? 0 : ease === "smooth" ? u * u * (3 - 2 * u) : u);

// The value of keys at a time: held before the first and after the last.
export function sample(keys: TimeKey[], t: number): number | undefined {
  if (keys.length === 0) return undefined;
  if (t <= keys[0].t) return keys[0].v;
  for (let i = 0; i < keys.length - 1; i++) {
    const [a, b] = [keys[i], keys[i + 1]];
    if (t < b.t) return a.v + (b.v - a.v) * eased(a.ease, b.t > a.t ? (t - a.t) / (b.t - a.t) : 1);
  }
  return keys.at(-1)!.v;
}

// One value of a parameter's keys at a slider value, blended between the keys that have it.
function paramValue(param: RigParam, at: number, get: (k: RigParam["keys"][number]) => number | undefined): number | undefined {
  const keys = param.keys.map((k) => ({ at: k.at, v: get(k) })).filter((k): k is { at: number; v: number } => k.v !== undefined);
  return sample(keys.map((k) => ({ t: k.at, v: k.v, ease: "linear" })), at);
}

const fields: BoneField[] = ["x", "y", "rotation"];

export const animationOf = (rig: Rig, id: string | null): RigAnimation | undefined => rig.animations?.find((a) => a.id === id);

// Layer looks a pose sets.
export interface LayerLook {
  opacity?: number;
  visible?: boolean;
  state?: number;   // a state group's layer shown
}

// The state a parameter shows at a value: the one keyed at the nearest key that sets it.
function paramState(param: RigParam, at: number, layer: string): number | undefined {
  let best: { d: number; v: number } | undefined;
  for (const k of param.keys) {
    const v = k.states?.[layer];
    if (v === undefined) continue;
    const d = Math.abs(k.at - at);
    if (!best || d < best.d) best = { d, v };
  }
  return best?.v;
}

// What a state group's look does to its layers: only the state's one shows.
export function stateChanges(look: Pick<PoseLook, "node" | "children">, group: number, state: number): Map<number, Change> {
  const out = new Map<number, Change>();
  look.children(group).forEach((id, i) => {
    const n = look.node(id);
    if (n && n.props.visible !== (i === state)) out.set(id, { props: { ...n.props, visible: i === state } });
  });
  return out;
}

// `withParams` false leaves parameters out, to tell what they add.
export function poseRig(rig: Rig, state: PoseState, withParams = true): { rig: Rig; layers: Map<string, LayerLook> } {
  const animation = animationOf(rig, state.animation);
  const tracks = animation?.tracks ?? [];
  const at = (track: Track) => sample(track.keys, state.time);
  const bones = rig.bones.map((b) => ({ ...b }));
  const byId = new Map(bones.map((b) => [b.id, b]));
  const layers = new Map<string, LayerLook>();
  const values: Record<string, number> = {};
  for (const p of rig.params ?? []) values[p.id] = state.params[p.id] ?? p.value;
  for (const track of tracks) {
    const v = at(track);
    if (v === undefined) continue;
    if (track.kind === "bone") {
      const bone = byId.get(track.id);
      if (bone) bone[track.field] = v;
    } else if (track.kind === "param") values[track.id] = v;
  }
  for (const p of withParams ? rig.params ?? [] : []) {
    const value = Math.min(p.max, Math.max(p.min, values[p.id]));
    for (const bone of bones)
      for (const field of fields) {
        const now = paramValue(p, value, (k) => k.bones[bone.id]?.[field]);
        const rest = paramValue(p, p.value, (k) => k.bones[bone.id]?.[field]);
        if (now !== undefined && rest !== undefined) bone[field] += now - rest;
      }
    const keyed = new Set(p.keys.flatMap((k) => Object.keys(k.layers)));
    for (const layer of keyed) {
      const opacity = paramValue(p, value, (k) => k.layers[layer]);
      if (opacity !== undefined) layers.set(layer, { ...layers.get(layer), opacity });
    }
    for (const layer of new Set(p.keys.flatMap((k) => Object.keys(k.states ?? {})))) {
      const shown = paramState(p, value, layer);
      if (shown !== undefined) layers.set(layer, { ...layers.get(layer), state: shown });
    }
  }
  for (const track of tracks) {
    if (track.kind !== "layer") continue;
    const v = at(track);
    if (v === undefined) continue;
    const key = String(track.id);
    const look = layers.get(key) ?? {};
    if (track.field === "opacity") look.opacity = Math.min(1, Math.max(0, v));
    else if (track.field === "state") look.state = Math.max(0, Math.round(v));
    else look.visible = v >= 0.5;
    layers.set(key, look);
  }
  return { rig: { ...rig, bones }, layers };
}

// Layers name the keys of their looks with `props.rigKey`, which copies keep, so a copied rig keeps its keys. Keys
// made before that name the layer's id.
export function rigLayers(look: Pick<PoseLook, "node" | "children">, frame: number): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (parent: number) => {
    for (const id of look.children(parent)) {
      const n = look.node(id);
      if (!n) continue;
      out.set(String(id), id);
      if (n.props.rigKey) out.set(n.props.rigKey, id);
      if (!n.props.rig) walk(id);
    }
  };
  walk(frame);
  return out;
}

// The animation play mode plays: the one picked, or the first.
export function playedAnimation(rig: Rig | null | undefined): RigAnimation | undefined {
  if (!rig || rig.autoplay === null) return undefined;
  return rig.animations?.find((a) => a.id === rig.autoplay) ?? rig.animations?.[0];
}

// What keys call a layer: its rigKey, or its id until it has one.
export const layerKey = (n: DesignNode) => n.props.rigKey ?? String(n.id);

export interface PoseLook {
  node: (id: number | null) => DesignNode | undefined;
  children: (id: number) => number[];
  world: (id: number | null) => Rigid;
}

// What a pose changes, as layer changes over the saved ones: the frame's bones, the layers following them and the
// layers' looks.
export function poseChanges(look: PoseLook, frame: number, state: PoseState): Map<number, Change> {
  const n = look.node(frame);
  const rig = n?.props.rig;
  const out = new Map<number, Change>();
  if (!n || !rig) return out;
  const posed = poseRig(rig, state);
  out.set(frame, { props: { ...n.props, rig: posed.rig } });
  const boxes = followBones(look.world(frame), boneWorlds(rig), boneWorlds(posed.rig), followersOf(frame, look));
  for (const [id, box] of boxes) out.set(id, box);
  const keyed = rigLayers(look, frame);
  const shown: [number, number][] = [];
  for (const [key, { state, ...set }] of posed.layers) {
    const id = keyed.get(key);
    const layer = id === undefined ? undefined : look.node(id);
    if (!layer || id === undefined || id === frame) continue;
    if (Object.keys(set).length) out.set(id, { ...out.get(id), props: { ...((out.get(id)?.props as typeof layer.props | undefined) ?? layer.props), ...set } });
    if (state !== undefined && layer.props.states) shown.push([id, state]);
  }
  for (const [group, state] of shown)
    for (const [id, change] of stateChanges(look, group, state))
      out.set(id, { ...out.get(id), props: { ...((out.get(id)?.props as typeof change.props) ?? {}), ...change.props } as typeof change.props });
  return out;
}

export const newAnimation = (rig: Rig, name?: string): RigAnimation => {
  const used = new Set((rig.animations ?? []).map((a) => a.id));
  let n = (rig.animations?.length ?? 0) + 1;
  while (used.has(`anim-${n}`)) n++;
  return { id: `anim-${n}`, name: name ?? `Animation ${n}`, length: 1, fps: 12, loop: true, tracks: [] };
};

export const newParam = (rig: Rig, name?: string): RigParam => {
  const used = new Set((rig.params ?? []).map((p) => p.id));
  let n = (rig.params?.length ?? 0) + 1;
  while (used.has(`param-${n}`)) n++;
  return { id: `param-${n}`, name: name ?? `Parameter ${n}`, min: 0, max: 1, value: 0, keys: [] };
};

// Which values a track keys, without its keys.
export type TrackRef = Track extends infer T ? (T extends Track ? Omit<T, "keys"> : never) : never;

const sameTrack = (a: Track, b: TrackRef) =>
  a.kind === b.kind && a.id === b.id && (a.kind === "param" || ("field" in b && a.field === b.field));

const keyTime = 1e-4;

// The animation with a key set at time t (replacing one there).
export function withKey(animation: RigAnimation, track: TrackRef, t: number, v: number, ease: Ease = "smooth"): RigAnimation {
  const tracks = animation.tracks.map((x) => ({ ...x, keys: [...x.keys] })) as Track[];
  let found = tracks.find((x) => sameTrack(x, track));
  if (!found) {
    found = { ...track, keys: [] } as Track;
    tracks.push(found);
  }
  const old = found.keys.find((k) => Math.abs(k.t - t) < keyTime);
  found.keys = [...found.keys.filter((k) => Math.abs(k.t - t) >= keyTime), { t, v, ease: old?.ease ?? ease }].sort((a, b) => a.t - b.t);
  return { ...animation, tracks };
}

// The animation without the keys at time t of the given tracks (all tracks when left out).
export function withoutKeys(animation: RigAnimation, t: number, match?: (track: Track) => boolean): RigAnimation {
  const tracks = animation.tracks.map((x) => (match && !match(x) ? x : { ...x, keys: x.keys.filter((k) => Math.abs(k.t - t) >= keyTime) }))
    .filter((x) => x.keys.length > 0) as Track[];
  return { ...animation, tracks };
}

// The times that have keys, for the timeline's markers.
export const keyTimes = (track: Track) => track.keys.map((k) => k.t);

// A parameter with the given bones' values keyed at slider value `at`. The first key of a bone also keys its default,
// so the parameter adds nothing there.
// A parameter with state groups keyed at a value; `rest` is each group's state at the parameter's default, keyed there
// too the first time so the slider switches back.
export function withParamStates(param: RigParam, at: number, states: Record<string, number>, rest: Record<string, number>): RigParam {
  const keys = param.keys.map((k) => ({ ...k, states: { ...k.states } }));
  const keyAt = (value: number) => {
    let k = keys.find((x) => Math.abs(x.at - value) < keyTime);
    if (!k) keys.push((k = { at: value, bones: {}, layers: {}, states: {} }));
    return k;
  };
  const target = keyAt(at);
  for (const [layer, state] of Object.entries(states)) {
    if (!keys.some((k) => k !== target && k.states[layer] !== undefined) && Math.abs(at - param.value) >= keyTime) {
      const base = keyAt(param.value);
      base.states[layer] ??= rest[layer] ?? 0;
    }
    target.states[layer] = state;
  }
  return { ...param, keys: keys.sort((a, b) => a.at - b.at) };
}

// The state a state group shows as saved: its first visible layer, from the bottom.
export function shownState(look: { node(id: number): DesignNode | undefined; children(id: number): number[] }, group: number): number {
  return Math.max(0, look.children(group).findIndex((id) => look.node(id)?.props.visible));
}

export function withParamKey(param: RigParam, at: number, bones: Record<string, Partial<Record<BoneField, number>>>,
  rest: Record<string, Partial<Record<BoneField, number>>>, layers: Record<string, number> = {}, restLayers: Record<string, number> = {}): RigParam {
  let keys = param.keys.map((k) => ({ ...k, bones: { ...k.bones }, layers: { ...k.layers } }));
  const keyAt = (value: number) => {
    let k = keys.find((x) => Math.abs(x.at - value) < keyTime);
    if (!k) {
      k = { at: value, bones: {}, layers: {} };
      keys.push(k);
    }
    return k;
  };
  const target = keyAt(at);
  for (const [bone, values] of Object.entries(bones)) {
    if (!keys.some((k) => k !== target && k.bones[bone]) && Math.abs(at - param.value) >= keyTime) {
      const base = keyAt(param.value);
      base.bones[bone] = { ...rest[bone], ...base.bones[bone] };
    }
    target.bones[bone] = { ...target.bones[bone], ...values };
  }
  for (const [layer, opacity] of Object.entries(layers)) {
    if (!keys.some((k) => k !== target && k.layers[layer] !== undefined) && Math.abs(at - param.value) >= keyTime) {
      const base = keyAt(param.value);
      base.layers[layer] ??= restLayers[layer] ?? 1;
    }
    target.layers[layer] = opacity;
  }
  keys = keys.sort((a, b) => a.at - b.at);
  return { ...param, keys };
}
