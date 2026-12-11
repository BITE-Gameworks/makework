// Rig changes in an open document: bones edited with their layers following, and layers put on bones.
import type { MenuEntry } from "../../../ui/contextMenu";
import type { Editor } from "./editor";
import { apply, invert, type Change } from "./model";
import {
  boneWorlds, connectToParent, isConnected, extendBone, followBones, followersOf, mergeIntoParent, mirrorAxis, mirrorBones, nearestBone, removeBone, subdivideBone,
  type Follower, type Rig,
} from "./rig";

// The rigged frame a layer belongs to: itself or the nearest frame around it with a rig.
export function rigFrameOf(ed: Editor, id: number): number | null {
  for (const at of [id, ...ed.ancestors(id)]) if (ed.baseNode(at)?.props.rig) return at;
  return null;
}

// The frame a layer would be rigged in: the nearest rigged frame around it, else the nearest frame.
export function riggableFrameOf(ed: Editor, id: number): number | null {
  const around = ed.ancestors(id);
  return around.find((a) => ed.baseNode(a)?.props.rig) ?? around.find((a) => ed.baseNode(a)?.kind === "frame") ?? null;
}

export const followers = (ed: Editor, frame: number): Follower[] => followersOf(frame, ed);

// The frame's new rig, and with `follow` the layers on bones that moved where those bones take them.
export function rigChanges(ed: Editor, frame: number, before: Rig, after: Rig, follow: Follower[] | null): Map<number, Change> {
  const n = ed.baseNode(frame)!;
  const changes = new Map<number, Change>([[frame, { props: { ...n.props, rig: after } }]]);
  if (follow) for (const [id, box] of followBones(ed.world(frame), boneWorlds(before), boneWorlds(after), follow)) changes.set(id, box);
  return changes;
}

export function setRig(ed: Editor, frame: number, rig: Rig, label: string, follow = true) {
  const before = ed.baseNode(frame)?.props.rig;
  if (!before) return;
  ed.update(rigChanges(ed, frame, before, rig, follow ? followers(ed, frame) : null), label, "design-bone");
}

export function deleteBone(ed: Editor, frame: number, id: string) {
  const n = ed.baseNode(frame);
  const rig = n?.props.rig;
  const bone = rig?.bones.find((b) => b.id === id);
  if (!rig || !bone) return;
  const changes = new Map<number, Change>([[frame, { props: { ...n.props, rig: removeBone(rig, id) } }]]);
  for (const f of followers(ed, frame).filter((f) => f.bone === id)) {
    const layer = ed.baseNode(f.id)!;
    changes.set(f.id, { props: { ...layer.props, bone: bone.parent } });
  }
  ed.setBone(null);
  ed.update(changes, `Delete bone ${bone.name}`, "delete");
}

// Puts layers on a bone (null takes them off). Layers outside a rigged frame are left alone.
export function attachToBone(ed: Editor, ids: number[], bone: string | null) {
  const changes = new Map<number, Change>();
  for (const id of ids) {
    const n = ed.baseNode(id);
    if (!n || n.props.rig || rigFrameOf(ed, id) === null || n.props.bone === bone) continue;
    changes.set(id, { props: { ...n.props, bone } });
  }
  if (changes.size) ed.update(changes, bone ? "Put on bone" : "Take off bone", "design-bone");
}

// Puts each layer on the bone nearest its center.
export function attachToNearest(ed: Editor, ids: number[]) {
  const changes = new Map<number, Change>();
  for (const id of ids) {
    const n = ed.baseNode(id);
    const frame = n && !n.props.rig ? rigFrameOf(ed, id) : null;
    const rig = frame === null ? undefined : ed.baseNode(frame)!.props.rig;
    if (!n || !rig?.bones.length) continue;
    const page = apply(ed.world(id), { x: n.width / 2, y: n.height / 2 });
    const bone = nearestBone(rig, invert(ed.world(frame), page));
    if (bone !== null && bone !== n.props.bone) changes.set(id, { props: { ...n.props, bone } });
  }
  if (changes.size) ed.update(changes, "Put on nearest bones", "design-bone");
}

// A rig change that leaves layers where they are, moving the given layers to other bones in the same step.
function reshape(ed: Editor, frame: number, rig: Rig, label: string, moved = new Map<number, string | null>(), picked?: string) {
  const n = ed.baseNode(frame);
  if (!n?.props.rig) return;
  const changes = new Map<number, Change>([[frame, { props: { ...n.props, rig } }]]);
  for (const [id, bone] of moved) changes.set(id, { props: { ...ed.baseNode(id)!.props, bone } });
  ed.update(changes, label, "design-bone");
  if (picked) ed.setBone({ frame, id: picked });
}

const centerOf = (ed: Editor, id: number) => {
  const n = ed.baseNode(id)!;
  return apply(ed.world(id), { x: n.width / 2, y: n.height / 2 });
};

export function subdivide(ed: Editor, frame: number, id: string, parts: number) {
  const rig = ed.baseNode(frame)?.props.rig;
  if (!rig) return;
  const cut = subdivideBone(rig, id, parts);
  const pieces: Rig = { bones: cut.rig.bones.filter((b) => cut.ids.includes(b.id)) };
  const moved = new Map<number, string | null>();
  for (const f of followers(ed, frame).filter((f) => f.bone === id)) {
    const nearest = nearestBone(pieces, invert(ed.world(frame), centerOf(ed, f.id)));
    if (nearest && nearest !== id) moved.set(f.id, nearest);
  }
  reshape(ed, frame, cut.rig, `Subdivide bone into ${parts}`, moved);
}

export function extend(ed: Editor, frame: number, id: string) {
  const rig = ed.baseNode(frame)?.props.rig;
  if (!rig) return;
  const next = extendBone(rig, id);
  reshape(ed, frame, next.rig, "Extend bone", undefined, next.id);
}

export function connect(ed: Editor, frame: number, id: string) {
  const rig = ed.baseNode(frame)?.props.rig;
  if (rig) reshape(ed, frame, connectToParent(rig, id), "Connect bone to its parent");
}

export function merge(ed: Editor, frame: number, id: string) {
  const rig = ed.baseNode(frame)?.props.rig;
  const parent = rig?.bones.find((b) => b.id === id)?.parent;
  if (!rig || !parent) return;
  const moved = new Map<number, string | null>(followers(ed, frame).filter((f) => f.bone === id).map((f) => [f.id, parent]));
  reshape(ed, frame, mergeIntoParent(rig, id), "Merge bone into its parent", moved, parent);
}

export function mirror(ed: Editor, frame: number, id: string) {
  const n = ed.baseNode(frame);
  if (!n?.props.rig) return;
  const copy = mirrorBones(n.props.rig, id, mirrorAxis(n.props.rig, id, n.width));
  reshape(ed, frame, copy.rig, "Mirror bones", undefined, copy.ids.get(id));
}

// What right-clicking a bone offers.
export function boneMenu(ed: Editor, frame: number, id: string): MenuEntry[] {
  const rig = ed.baseNode(frame)?.props.rig;
  const bone = rig?.bones.find((b) => b.id === id);
  if (!rig || !bone) return [];
  const can = ed.canEdit();
  const root = bone.parent === null;
  return [
    { label: "Subdivide", icon: "design-bone", disabled: !can, items: [2, 3, 4].map((parts) => ({
      label: `Into ${parts} bones`, action: () => subdivide(ed, frame, id, parts),
    })) },
    { label: "Extend", icon: "add", disabled: !can, action: () => extend(ed, frame, id) },
    { label: "Connect to parent", icon: "link", disabled: !can || isConnected(rig, bone), action: () => connect(ed, frame, id) },
    { label: "Merge into parent", icon: "design-group", disabled: !can || root, action: () => merge(ed, frame, id) },
    { label: "Mirror", icon: "flip-h", disabled: !can, action: () => mirror(ed, frame, id) },
    "separator",
    { label: "Delete bone", icon: "delete", danger: true, disabled: !can, action: () => deleteBone(ed, frame, id) },
  ];
}
