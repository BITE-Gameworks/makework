// 2D rigs: a frame holds a tree of bones (`props.rig`) and layers inside it follow one bone each (`props.bone`), as
// cut-out parts. A layer's saved box is where it is now: moving a bone moves the layers on it by as much as the bone
// moved, so nothing else has to be stored to draw a pose.
import { apply, boxAt, compose, normalizeAngle, rotate, type Box, type DesignNode, type Point, type Rigid } from "./model";

export interface Bone {
  id: string;           // unique in its rig
  name: string;
  parent: string | null;
  // The head, in the parent bone's coordinates (its head at 0, 0, pointing along +x) or the frame's for a root bone.
  x: number;
  y: number;
  rotation: number;     // degrees, clockwise, relative to the parent
  length: number;
}

export interface Rig {
  bones: Bone[];
  autoplay?: string | null;   // the animation play mode plays; the first when left out, none when null
  animations?: RigAnimation[];
  params?: RigParam[];
}

// Animations: keys of bone values and layer looks over time (pose.ts plays them).
export type Ease = "linear" | "smooth" | "step";
export type BoneField = "x" | "y" | "rotation";
// `state`: which of a state group's layers shows, counted from 0 at the bottom.
export type LayerField = "opacity" | "visible" | "state";
export interface TimeKey {
  t: number;        // seconds
  v: number;        // the value; visible is 1 or 0
  ease: Ease;       // how the value goes on to the next key
}
export type Track =
  | { kind: "bone"; id: string; field: BoneField; keys: TimeKey[] }
  | { kind: "layer"; id: string; field: LayerField; keys: TimeKey[] }   // the layer's rigKey (pose.ts rigLayers)
  | { kind: "param"; id: string; keys: TimeKey[] };

export interface RigAnimation {
  id: string;
  name: string;
  length: number;   // seconds
  fps: number;      // for exports and baked keys
  loop: boolean;
  tracks: Track[];
}

// A parameter: a slider whose keys are poses at some of its values (bone values, layer opacity). Between keys the
// pose blends; what a parameter adds is its pose at its value less its pose at its default, so parameters add up.
export interface ParamKey {
  at: number;
  bones: Record<string, Partial<Record<BoneField, number>>>;
  layers: Record<string, number>;   // a layer's rigKey -> opacity
  states?: Record<string, number>;  // a state group's rigKey -> the state shown from this key on
}
export interface RigParam {
  id: string;
  name: string;
  min: number;
  max: number;
  value: number;    // its default, where it changes nothing
  keys: ParamKey[];
}

export const emptyRig = (): Rig => ({ bones: [] });

export function readRig(value: unknown): Rig | null {
  if (!value || typeof value !== "object" || !Array.isArray((value as Rig).bones)) return null;
  const bones = (value as Rig).bones.filter((b) => b && typeof b.id === "string").map((b): Bone => ({
    id: b.id, name: String(b.name ?? b.id), parent: typeof b.parent === "string" ? b.parent : null,
    x: Number(b.x) || 0, y: Number(b.y) || 0, rotation: Number(b.rotation) || 0, length: Math.max(0, Number(b.length) || 0),
  }));
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []);
  const raw = value as Rig;
  const animations = list<RigAnimation>(raw.animations).filter((a) => a && typeof a.id === "string").map((a): RigAnimation => ({
    id: a.id, name: String(a.name ?? a.id), length: Math.max(0.05, Number(a.length) || 1), fps: Math.min(60, Math.max(1, Number(a.fps) || 12)),
    loop: a.loop !== false,
    tracks: list<Track>(a.tracks).filter((t) => t && (t.kind === "bone" || t.kind === "layer" || t.kind === "param"))
      .map((t) => ({ ...t, ...(t.kind === "layer" ? { id: String(t.id) } : {}), keys: list<TimeKey>(t.keys).map((k) => ({ t: Number(k.t) || 0, v: Number(k.v) || 0, ease: k.ease ?? "smooth" })).sort((x, y) => x.t - y.t) })),
  }));
  const params = list<RigParam>(raw.params).filter((p) => p && typeof p.id === "string").map((p): RigParam => {
    const min = Number(p.min) || 0;
    const max = Math.max(min + 1e-3, Number(p.max) || 1);
    return {
      id: p.id, name: String(p.name ?? p.id), min, max, value: Math.min(max, Math.max(min, Number(p.value) || 0)),
      keys: list<ParamKey>(p.keys).map((k) => ({ at: Number(k.at) || 0, bones: k.bones ?? {}, layers: k.layers ?? {}, ...(k.states ? { states: k.states } : {}) })).sort((x, y) => x.at - y.at),
    };
  });
  const autoplay = raw.autoplay === null || typeof raw.autoplay === "string" ? { autoplay: raw.autoplay } : {};
  return { bones, ...(animations.length ? { animations } : {}), ...(params.length ? { params } : {}), ...autoplay };
}

export const inverse = (t: Rigid): Rigid => ({ origin: rotate({ x: -t.origin.x, y: -t.origin.y }, -t.angle), angle: -t.angle });

const localOf = (b: Bone): Rigid => ({ origin: { x: b.x, y: b.y }, angle: b.rotation });

// Every bone's place in the frame's coordinates. A bone whose parent is missing, or that would be its own ancestor,
// counts as a root.
export function boneWorlds(rig: Rig): Map<string, Rigid> {
  const byId = new Map(rig.bones.map((b) => [b.id, b]));
  const out = new Map<string, Rigid>();
  const visit = (b: Bone, path: Set<string>): Rigid => {
    const known = out.get(b.id);
    if (known) return known;
    const parent = b.parent !== null && !path.has(b.parent) ? byId.get(b.parent) : undefined;
    path.add(b.id);
    const world = parent ? compose(visit(parent, path), localOf(b)) : localOf(b);
    out.set(b.id, world);
    return world;
  };
  for (const b of rig.bones) visit(b, new Set());
  return out;
}

export const tailOf = (world: Rigid, length: number): Point => apply(world, { x: length, y: 0 });

export const childBones = (rig: Rig, id: string | null) => rig.bones.filter((b) => b.parent === id);

export function boneDescendants(rig: Rig, id: string): string[] {
  const out: string[] = [];
  const queue = [id];
  while (queue.length) {
    const next = queue.shift()!;
    for (const c of childBones(rig, next)) {
      if (c.id === id || out.includes(c.id)) continue;
      out.push(c.id);
      queue.push(c.id);
    }
  }
  return out;
}

// The local values that put a bone at `world` (frame coordinates) under `parent`.
export function localAt(rig: Rig, parent: string | null, world: Rigid): Pick<Bone, "x" | "y" | "rotation"> {
  const parentWorld = parent === null ? undefined : boneWorlds(rig).get(parent);
  const local = parentWorld ? compose(inverse(parentWorld), world) : world;
  return { x: local.origin.x, y: local.origin.y, rotation: normalizeAngle(local.angle) };
}

export const withBone = (rig: Rig, id: string, change: Partial<Bone>): Rig =>
  ({ ...rig, bones: rig.bones.map((b) => (b.id === id ? { ...b, ...change } : b)) });

export function newBoneId(rig: Rig): string {
  const used = new Set(rig.bones.map((b) => b.id));
  let n = rig.bones.length + 1;
  while (used.has(`bone-${n}`)) n++;
  return `bone-${n}`;
}

// Adds a bone from `head` to `tail` (frame coordinates) under `parent`.
export function addBone(rig: Rig, parent: string | null, head: Point, tail: Point, name?: string): { rig: Rig; id: string } {
  const id = newBoneId(rig);
  const angle = (Math.atan2(tail.y - head.y, tail.x - head.x) * 180) / Math.PI;
  const bone: Bone = {
    id, name: name ?? `Bone ${rig.bones.length + 1}`, parent, length: Math.hypot(tail.x - head.x, tail.y - head.y),
    ...localAt(rig, parent, { origin: head, angle }),
  };
  return { rig: { ...rig, bones: [...rig.bones, bone] }, id };
}

// Gives a bone another parent where it is; refused (null) when the new parent is inside it.
export function reparentBone(rig: Rig, id: string, parent: string | null): Rig | null {
  if (parent === id || (parent !== null && boneDescendants(rig, id).includes(parent))) return null;
  const world = boneWorlds(rig).get(id);
  if (!world) return null;
  return withBone(rig, id, { parent, ...localAt(rig, parent, world) });
}

// Takes a bone out, with its keys; the bones on it go to its parent and stay where they are.
export function removeBone(rig: Rig, id: string): Rig {
  const gone = rig.bones.find((b) => b.id === id);
  if (!gone) return rig;
  let next: Rig = rig;
  for (const child of childBones(rig, id)) next = reparentBone(next, child.id, gone.parent) ?? next;
  return {
    ...next, bones: next.bones.filter((b) => b.id !== id),
    ...(next.animations ? { animations: next.animations.map((a) => ({ ...a, tracks: a.tracks.filter((t) => t.kind !== "bone" || t.id !== id) })) } : {}),
    ...(next.params ? { params: next.params.map((p) => ({ ...p, keys: p.keys.map((k) => ({ ...k, bones: Object.fromEntries(Object.entries(k.bones).filter(([bone]) => bone !== id)) })) })) } : {}),
  };
}

// The bone whose line passes nearest a point (frame coordinates), within `reach` if given.
export function nearestBone(rig: Rig, p: Point, reach = Infinity): string | null {
  const worlds = boneWorlds(rig);
  let best: string | null = null;
  let bestDistance = reach;
  for (const b of rig.bones) {
    const w = worlds.get(b.id)!;
    const d = segmentDistance(p, w.origin, tailOf(w, b.length));
    if (d < bestDistance) {
      best = b.id;
      bestDistance = d;
    }
  }
  return best;
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// A layer that follows a bone: its place on the page and its parent's, from before the bones moved.
export interface Follower {
  id: number;
  bone: string;
  world: Rigid;
  parentWorld: Rigid;
  width: number;
  height: number;
}

// The layers that move with a rigged frame's bones. One inside a layer that follows a bone moves with that layer,
// and a rigged frame inside follows its own rig.
export function followersOf(frame: number, look: {
  node: (id: number | null) => DesignNode | undefined;
  children: (id: number) => number[];
  world: (id: number | null) => Rigid;
}): Follower[] {
  const bones = new Set(look.node(frame)?.props.rig?.bones.map((b) => b.id) ?? []);
  const out: Follower[] = [];
  const walk = (parent: number) => {
    for (const id of look.children(parent)) {
      const n = look.node(id);
      if (!n || n.props.rig || n.props.mesh) continue;
      if (n.props.bone !== null && bones.has(n.props.bone))
        out.push({ id, bone: n.props.bone, world: look.world(id), parentWorld: look.world(n.parentId), width: n.width, height: n.height });
      else walk(id);
    }
  };
  if (bones.size) walk(frame);
  return out;
}

// The boxes that keep layers on their bones after the bones went from `before` to `after` (frame coordinates, the
// frame at `frame` on the page). Layers on bones that didn't move are left out.
export function followBones(frame: Rigid, before: Map<string, Rigid>, after: Map<string, Rigid>, followers: Follower[]): Map<number, Box> {
  const out = new Map<number, Box>();
  for (const f of followers) {
    const from = before.get(f.bone);
    const to = after.get(f.bone);
    if (!from || !to || sameRigid(from, to)) continue;
    const delta = compose(compose(frame, to), compose(inverse(from), inverse(frame)));
    out.set(f.id, boxAt(compose(delta, f.world), f.parentWorld, f.width, f.height));
  }
  return out;
}

const sameRigid = (a: Rigid, b: Rigid) =>
  Math.abs(a.origin.x - b.origin.x) < 1e-6 && Math.abs(a.origin.y - b.origin.y) < 1e-6 && Math.abs(normalizeAngle(a.angle - b.angle)) < 1e-6;

// Gives bones other locals so they stay where they were in `before` (after a parent of theirs changed).
function keepWorlds(before: Rig, after: Rig, ids: string[]): Rig {
  const worlds = boneWorlds(before);
  let out = after;
  for (const id of ids) {
    const bone = out.bones.find((b) => b.id === id);
    const world = worlds.get(id);
    if (bone && world) out = withBone(out, id, localAt(out, bone.parent, world));
  }
  return out;
}

// Cuts a bone into `parts` equal bones in a chain; what hung from its tail hangs from the last one.
export function subdivideBone(rig: Rig, id: string, parts: number): { rig: Rig; ids: string[] } {
  const bone = rig.bones.find((b) => b.id === id);
  if (!bone || parts < 2) return { rig, ids: [id] };
  const piece = bone.length / parts;
  const children = childBones(rig, id).map((c) => c.id);
  let out = withBone(rig, id, { length: piece });
  const ids = [id];
  for (let i = 1; i < parts; i++) {
    const next = newBoneId(out);
    out = { ...out, bones: [...out.bones, { id: next, name: `${bone.name} ${i + 1}`, parent: ids[i - 1], x: piece, y: 0, rotation: 0, length: piece }] };
    ids.push(next);
  }
  out = { ...out, bones: out.bones.map((b) => (children.includes(b.id) ? { ...b, parent: ids.at(-1)! } : b)) };
  return { rig: keepWorlds(rig, out, children), ids };
}

// A new bone carrying on from a bone's tail in the same direction.
export function extendBone(rig: Rig, id: string): { rig: Rig; id: string } {
  const bone = rig.bones.find((b) => b.id === id);
  if (!bone) return { rig, id };
  const next = newBoneId(rig);
  return { rig: { ...rig, bones: [...rig.bones, { id: next, name: `Bone ${rig.bones.length + 1}`, parent: id, x: bone.length, y: 0, rotation: 0, length: bone.length }] }, id: next };
}

// Moves a bone's head onto its parent's tail, so they share a joint.
export function connectToParent(rig: Rig, id: string): Rig {
  const bone = rig.bones.find((b) => b.id === id);
  const parent = rig.bones.find((b) => b.id === bone?.parent);
  return bone && parent ? withBone(rig, id, { x: parent.length, y: 0 }) : rig;
}

export const isConnected = (rig: Rig, bone: Bone) => {
  const parent = rig.bones.find((b) => b.id === bone.parent);
  return !parent || (Math.abs(bone.x - parent.length) < 1e-3 && Math.abs(bone.y) < 1e-3);
};

// Makes a bone and its parent one bone, from the parent's head to the bone's tail. What hung from either stays where it is.
export function mergeIntoParent(rig: Rig, id: string): Rig {
  const bone = rig.bones.find((b) => b.id === id);
  const parent = rig.bones.find((b) => b.id === bone?.parent);
  if (!bone || !parent) return rig;
  const worlds = boneWorlds(rig);
  const head = worlds.get(parent.id)!.origin;
  const tail = tailOf(worlds.get(id)!, bone.length);
  const angle = (Math.atan2(tail.y - head.y, tail.x - head.x) * 180) / Math.PI;
  const hanging = rig.bones.filter((b) => (b.parent === id || b.parent === parent.id) && b.id !== id).map((b) => b.id);
  let out: Rig = { ...rig, bones: rig.bones.filter((b) => b.id !== id).map((b) => (b.parent === id ? { ...b, parent: parent.id } : b)) };
  out = withBone(out, parent.id, { ...localAt(out, parent.parent, { origin: head, angle }), length: Math.hypot(tail.x - head.x, tail.y - head.y) });
  return keepWorlds(rig, out, hanging);
}

const sides: [RegExp, string][] = [[/\bleft\b/g, "right"], [/\bright\b/g, "left"], [/\bLeft\b/g, "Right"], [/\bRight\b/g, "Left"],
  [/\bL\b/g, "R"], [/\bR\b/g, "L"], [/\.l\b/g, ".r"], [/\.r\b/g, ".l"]];

// "Arm Left" for "Arm Right" and so on; other names get " mirrored".
export function mirroredName(name: string): string {
  let out = name;
  const marks = sides.map(([pattern, to], i) => {
    const mark = `\u0000${i}\u0000`;
    out = out.replace(pattern, mark);
    return [mark, to] as const;
  });
  for (const [mark, to] of marks) out = out.replaceAll(mark, to);
  return out === name ? `${name} mirrored` : out;
}

// Copies a bone and the bones below it, mirrored across the vertical line x = `axis` (frame coordinates), on the
// same parent.
export function mirrorBones(rig: Rig, id: string, axis: number): { rig: Rig; ids: Map<string, string> } {
  const bone = rig.bones.find((b) => b.id === id);
  if (!bone) return { rig, ids: new Map() };
  const worlds = boneWorlds(rig);
  const ids = new Map<string, string>();
  let out = rig;
  for (const source of [id, ...boneDescendants(rig, id)]) {
    const b = rig.bones.find((x) => x.id === source)!;
    const w = worlds.get(source)!;
    const copy = newBoneId(out);
    ids.set(source, copy);
    const parent = source === id ? b.parent : ids.get(b.parent!)!;
    const world: Rigid = { origin: { x: 2 * axis - w.origin.x, y: w.origin.y }, angle: normalizeAngle(180 - w.angle) };
    out = { ...out, bones: [...out.bones, { ...b, id: copy, name: mirroredName(b.name), parent, x: 0, y: 0, rotation: 0 }] };
    out = withBone(out, copy, localAt(out, parent, world));
  }
  return { rig: out, ids };
}

// Where a bone mirrors to: across its chain's root head, or the frame's middle for a root bone.
export function mirrorAxis(rig: Rig, id: string, frameWidth: number): number {
  let root = rig.bones.find((b) => b.id === id);
  if (!root?.parent) return frameWidth / 2;
  for (let up = 0; root.parent && up < rig.bones.length; up++) root = rig.bones.find((b) => b.id === root!.parent) ?? root;
  return boneWorlds(rig).get(root.id)!.origin.x;
}

// A new key for a layer's looks in a rig.
export const newRigKey = () => `layer-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
