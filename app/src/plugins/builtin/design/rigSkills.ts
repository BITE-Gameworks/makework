// Agent skills for rigs: bones on a frame, layers put on them, and poses.
import { findChannel } from "../../../agents/skillKit";
import type { AgentSkill } from "../../types";
import { change, layerNamed, layers } from "./agentSkills";
import { apply, boxAt, compose, identity, invert, localTransform, type Change, type DesignNode, type Rigid } from "./model";
import { svgForModel } from "../../../agents/images";
import { contentBlob, isLocal } from "../../../core/content";
import { prepareUpload } from "../../../core/files";
import { addNodes } from "./data";
import { exportSvg, withChanges } from "./export";
import { snapshotOf } from "./exportProvider";
import { newAnimation, newParam, poseChanges, poseRig, shownState, stateChanges, withKey, withParamKey, withParamStates } from "./pose";
import { aiOn } from "../../../core/ai/settings";
import { cutPicture, cutPreview, meshFor, splitNodes, splitPicture, type CutFill } from "./rigParts";
import {
  addBone, boneWorlds, inverse, newRigKey, emptyRig, followBones, followersOf, nearestBone, removeBone, tailOf, withBone, type Bone, type Rig,
} from "./rig";

const lower = (value: unknown) => String(value ?? "").trim().toLowerCase();
const round = (v: number) => Math.round(v * 10) / 10;
const given = (value: unknown) => value !== undefined && value !== null && String(value).trim() !== "";

// Reads layers as the editor does, for finding where they are on the page.
function lookIn(all: DesignNode[]) {
  const byId = new Map(all.map((n) => [n.id, n]));
  const kids = new Map<number, number[]>();
  for (const n of [...all].sort((a, b) => a.z - b.z))
    if (n.parentId !== null) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n.id]);
  const world = (id: number | null): Rigid => {
    const n = id === null ? undefined : byId.get(id);
    return n ? compose(world(n.parentId), localTransform(n)) : identity;
  };
  return { node: (id: number | null) => (id === null ? undefined : byId.get(id)), children: (id: number) => kids.get(id) ?? [], world };
}

// A state group's state by its layer's name or #id, or its number counted from 0 at the bottom.
function stateIndex(all: DesignNode[], group: DesignNode, ref: unknown): number {
  if (!group.props.states) throw new Error(`"${group.name}" doesn't hold states: make it one with design_rig_states.`);
  const kids = lookIn(all).children(group.id);
  const text = String(ref ?? "").trim();
  if (/^\d+$/.test(text) && Number(text) < kids.length) return Number(text);
  const id = layerNamed(all.filter((n) => n.parentId === group.id), text).id;
  return kids.indexOf(id);
}

function boneNamed(rig: Rig, ref: unknown): Bone {
  const text = lower(ref);
  const bone = rig.bones.find((b) => b.id === String(ref).trim()) ?? rig.bones.find((b) => lower(b.name) === text);
  if (!bone) throw new Error(`No bone '${ref}'. Bones: ${rig.bones.map((b) => `"${b.name}"`).join(", ") || "none"}.`);
  return bone;
}

function rigOf(frame: DesignNode): Rig {
  if (!frame.props.rig?.bones.length) throw new Error(`"${frame.name}" has no bones yet. Add some with design_rig_add_bone.`);
  return frame.props.rig;
}

// The frame's new rig and, with `follow`, its layers moved with the bones.
function rigChange(all: DesignNode[], frame: DesignNode, after: Rig, follow: boolean): Map<number, Change> {
  const look = lookIn(all);
  const changes = new Map<number, Change>([[frame.id, { props: { ...frame.props, rig: after } }]]);
  const before = frame.props.rig ?? emptyRig();
  if (follow) for (const [id, box] of followBones(look.world(frame.id), boneWorlds(before), boneWorlds(after), followersOf(frame.id, look))) changes.set(id, box);
  return changes;
}

export const designRigSkills: AgentSkill[] = [{
  name: "design_rig_bones",
  description: "Lists the bones of a rigged frame (a 2D character rig): each bone's parent, head and tail in the frame's coordinates "
    + "(from its top left), its turn from its parent in degrees, and the layers that follow it.",
  args: { channel: "string", frame: "string" },
  permissions: ["read:design"], channelType: "design",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "design");
    const all = await layers(context, channel.id);
    const frame = layerNamed(all, args.frame);
    const rig = rigOf(frame);
    const worlds = boneWorlds(rig);
    const on = followersOf(frame.id, lookIn(all));
    return rig.bones.map((b) => {
      const w = worlds.get(b.id)!;
      const tail = tailOf(w, b.length);
      const parent = rig.bones.find((p) => p.id === b.parent)?.name;
      const names = on.filter((f) => f.bone === b.id).map((f) => `"${all.find((n) => n.id === f.id)?.name}"`).join(", ");
      return `"${b.name}"${parent ? ` on "${parent}"` : ""}: ${round(w.origin.x)},${round(w.origin.y)} to ${round(tail.x)},${round(tail.y)}, turned ${round(b.rotation)} degrees`
        + (names ? `; layers ${names}` : "");
    }).concat(
      (rig.animations ?? []).map((a) => `Animation "${a.name}": ${a.length} s at ${a.fps} fps${a.loop ? ", loops" : ""}, ${a.tracks.length} keyed values`),
      (rig.params ?? []).map((p) => `Parameter "${p.name}": ${p.min} to ${p.max}, default ${p.value}, keys at ${p.keys.map((k) => k.at).join(", ") || "none"}`),
    ).join("\n");
  },
}, {
  name: "design_rig_add_bone",
  description: "Adds a bone to a frame, making it a 2D rig: from its head x, y to its tail to_x, to_y, in the frame's coordinates (from its "
    + "top left). parent: the bone it hangs from (it then turns with it), empty for a root bone. Put layers on bones with design_rig_attach.",
  args: { channel: "string", frame: "string", name: "string", parent: "string", x: "number", y: "number", to_x: "number", to_y: "number" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    let added = "";
    const { channel, nodes } = await change(context, String(args.channel), [args.frame], ([frame], all) => {
      if (frame.kind !== "frame") throw new Error(`"${frame.name}" isn't a frame; bones go on frames.`);
      const rig = frame.props.rig ?? emptyRig();
      const parent = given(args.parent) ? boneNamed(rig, args.parent).id : null;
      const name = String(args.name ?? "").trim() || undefined;
      if (name && rig.bones.some((b) => lower(b.name) === lower(name))) throw new Error(`"${frame.name}" already has a bone "${name}".`);
      const head = { x: Number(args.x) || 0, y: Number(args.y) || 0 };
      const tail = { x: Number(args.to_x) || 0, y: Number(args.to_y) || 0 };
      if (Math.hypot(tail.x - head.x, tail.y - head.y) < 1) throw new Error("A bone's head and tail must be apart.");
      const next = addBone(rig, parent, head, tail, name);
      added = next.rig.bones.find((b) => b.id === next.id)!.name;
      return rigChange(all, frame, next.rig, false);
    });
    return `Added bone "${added}" to "${nodes[0].name}" in #${channel.name}.`;
  },
}, {
  name: "design_rig_pose",
  description: "Poses a bone of a rigged frame: turn is its angle from its parent bone in degrees (clockwise; root bones: from the frame's x axis), "
    + "x and y move its head (in its parent bone's coordinates, or the frame's for a root bone), length changes it. Layers on it and on the bones "
    + "below it follow. setup yes moves the bone without its layers, to fit bones to the picture.",
  args: { channel: "string", frame: "string", bone: "string", turn: "number", x: "number", y: "number", length: "number", setup: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    let name = "";
    const setup = ["yes", "true", "1"].includes(lower(args.setup));
    const { channel, nodes } = await change(context, String(args.channel), [args.frame], ([frame], all) => {
      const rig = rigOf(frame);
      const bone = boneNamed(rig, args.bone);
      name = bone.name;
      const part: Partial<Bone> = {};
      if (given(args.turn)) part.rotation = Number(args.turn) || 0;
      if (given(args.x)) part.x = Number(args.x) || 0;
      if (given(args.y)) part.y = Number(args.y) || 0;
      if (given(args.length)) part.length = Math.max(0, Number(args.length) || 0);
      return rigChange(all, frame, withBone(rig, bone.id, part), !setup);
    });
    return `Posed "${name}" in "${nodes[0].name}" in #${channel.name}${setup ? " (its layers stayed)" : ""}.`;
  },
}, {
  name: "design_rig_attach",
  description: "Puts layers inside a rigged frame on a bone, so they move with it. layers: names or #ids separated by commas. "
    + "bone: a bone's name, nearest (each layer on the bone nearest its center) or none (takes them off).",
  args: { channel: "string", layers: "string", bone: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    const refs = String(args.layers).split(",").map((x) => x.trim()).filter(Boolean);
    if (refs.length === 0) throw new Error("Name at least one layer.");
    const wanted = lower(args.bone);
    const { channel, nodes } = await change(context, String(args.channel), refs, (picked, all) => {
      const look = lookIn(all);
      const changes = new Map<number, Change>();
      for (const n of picked) {
        const frame = [...ancestorsOf(look, n.id)].find((a) => look.node(a)?.props.rig);
        const rig = frame === undefined ? undefined : look.node(frame)!.props.rig!;
        if (!rig) throw new Error(`"${n.name}" isn't inside a rigged frame.`);
        let bone: string | null = null;
        if (wanted === "nearest") bone = nearestBone(rig, invert(look.world(frame!), apply(look.world(n.id), { x: n.width / 2, y: n.height / 2 })));
        else if (wanted !== "none" && wanted !== "") bone = boneNamed(rig, args.bone).id;
        changes.set(n.id, { props: { ...n.props, bone } });
      }
      return changes;
    });
    return wanted === "none" ? `Took ${nodes.length} layers in #${channel.name} off their bones.` : `Put ${nodes.length} layers in #${channel.name} on bones.`;
  },
}, {
  name: "design_rig_remove_bone",
  description: "Removes a bone from a rigged frame. The bones on it go to its parent, and its layers follow the parent.",
  args: { channel: "string", frame: "string", bone: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    let name = "";
    const { channel, nodes } = await change(context, String(args.channel), [args.frame], ([frame], all) => {
      const rig = rigOf(frame);
      const bone = boneNamed(rig, args.bone);
      name = bone.name;
      const changes = rigChange(all, frame, removeBone(rig, bone.id), false);
      for (const f of followersOf(frame.id, lookIn(all)).filter((f) => f.bone === bone.id)) {
        const n = all.find((x) => x.id === f.id)!;
        changes.set(n.id, { props: { ...n.props, bone: bone.parent } });
      }
      return changes;
    });
    return `Removed bone "${name}" from "${nodes[0].name}" in #${channel.name}.`;
  },
}];

const yes = (value: unknown) => ["yes", "true", "1", "on"].includes(lower(value));

function animationNamed(rig: Rig, ref: unknown) {
  const a = (rig.animations ?? []).find((x) => lower(x.name) === lower(ref) || x.id === String(ref).trim());
  if (!a) throw new Error(`No animation '${ref}'. Animations: ${(rig.animations ?? []).map((x) => `"${x.name}"`).join(", ") || "none"}.`);
  return a;
}

function paramNamed(rig: Rig, ref: unknown) {
  const p = (rig.params ?? []).find((x) => lower(x.name) === lower(ref) || x.id === String(ref).trim());
  if (!p) throw new Error(`No parameter '${ref}'. Parameters: ${(rig.params ?? []).map((x) => `"${x.name}"`).join(", ") || "none"}.`);
  return p;
}

// The key a layer's looks go by, given to it in `extra` when it has none.
function keyFor(layer: DesignNode, extra: Map<number, Change>): string {
  if (layer.props.rigKey) return layer.props.rigKey;
  const key = newRigKey();
  extra.set(layer.id, { props: { ...layer.props, rigKey: key } });
  return key;
}

// The frame's rig with a change to it, saved; bones' layers stay.
const saveRig = (frame: DesignNode, rig: Rig) => new Map<number, Change>([[frame.id, { props: { ...frame.props, rig } }]]);

designRigSkills.push({
  name: "design_rig_animation",
  description: "Adds an animation to a rigged frame, or changes one with that name: length in seconds, fps (frames a second for exports), "
    + "loop yes or no. Key it with design_rig_key; it plays from the Animate button and exports as a sprite sheet, GIF or Godot scene.",
  args: { channel: "string", frame: "string", animation: "string", length: "number", fps: "number", loop: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    let made = false;
    const name = String(args.animation ?? "").trim();
    if (!name) throw new Error("Name the animation.");
    const { channel, nodes } = await change(context, String(args.channel), [args.frame], ([frame]) => {
      const rig = rigOf(frame);
      const found = (rig.animations ?? []).find((a) => lower(a.name) === lower(name));
      made = !found;
      const a = found ?? newAnimation(rig, name);
      const next = {
        ...a, ...(given(args.length) ? { length: Math.max(0.05, Number(args.length) || 1) } : {}),
        ...(given(args.fps) ? { fps: Math.min(60, Math.max(1, Math.round(Number(args.fps) || 12))) } : {}),
        ...(given(args.loop) ? { loop: yes(args.loop) } : {}),
      };
      return saveRig(frame, { ...rig, animations: found ? rig.animations!.map((x) => (x.id === a.id ? next : x)) : [...(rig.animations ?? []), next] });
    });
    return `${made ? "Added" : "Changed"} animation "${name}" of "${nodes[0].name}" in #${channel.name}.`;
  },
}, {
  name: "design_rig_key",
  description: "Sets keys in a rig's animation at a time in seconds. For a bone: turn (degrees from its parent), x and y (its head in its "
    + "parent's coordinates), any of them: leave out what shouldn't be keyed (most keys are only a turn). For a layer in the frame: visible (yes or no) and opacity (0 to 1); "
    + "for a state group (design_rig_states) as layer: state, the name of the layer to show from then on (mouth open, smile). For a parameter: param and value. "
    + "ease: smooth (default), linear or step.",
  args: { channel: "string", frame: "string", animation: "string", time: "number", bone: "string", turn: "number", x: "number", y: "number",
    layer: "string", visible: "string", opacity: "number", state: "string", param: "string", value: "number", ease: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    const ease = (["smooth", "linear", "step"] as const).find((e) => e === lower(args.ease)) ?? "smooth";
    const t = Math.max(0, Number(args.time) || 0);
    let count = 0;
    const { channel, nodes } = await change(context, String(args.channel), [args.frame], ([frame], all) => {
      const rig = rigOf(frame);
      let a = animationNamed(rig, args.animation);
      if (given(args.bone)) {
        const bone = boneNamed(rig, args.bone);
        for (const [arg, field] of [["turn", "rotation"], ["x", "x"], ["y", "y"]] as const)
          if (given(args[arg])) {
            a = withKey(a, { kind: "bone", id: bone.id, field }, t, Number(args[arg]) || 0, ease);
            count++;
          }
      }
      const extra = new Map<number, Change>();
      if (given(args.layer)) {
        const layer = layerNamed(all, args.layer);
        const key = keyFor(layer, extra);
        if (given(args.visible)) {
          a = withKey(a, { kind: "layer", id: key, field: "visible" }, t, yes(args.visible) ? 1 : 0, "step");
          count++;
        }
        if (given(args.opacity)) {
          a = withKey(a, { kind: "layer", id: key, field: "opacity" }, t, Math.min(1, Math.max(0, Number(args.opacity) || 0)), ease);
          count++;
        }
        if (given(args.state)) {
          a = withKey(a, { kind: "layer", id: key, field: "state" }, t, stateIndex(all, layer, args.state), "step");
          count++;
        }
      }
      if (given(args.param) && given(args.value)) {
        a = withKey(a, { kind: "param", id: paramNamed(rig, args.param).id }, t, Number(args.value) || 0, ease);
        count++;
      }
      if (!count) throw new Error("Give a bone with turn, x or y; a layer with visible, opacity or state; or a param with a value.");
      if (t > a.length) a = { ...a, length: t };
      return new Map([...saveRig(frame, { ...rig, animations: rig.animations!.map((x) => (x.id === a.id ? a : x)) }), ...extra]);
    });
    return `Set ${count} key${count === 1 ? "" : "s"} at ${t} s in "${nodes[0].name}" in #${channel.name}.`;
  },
}, {
  name: "design_rig_param",
  description: "Adds a parameter to a rigged frame (a slider that blends poses, like Head turn, Blink or Mouth open), or changes one with "
    + "that name: min, max and default. Key poses in it with design_rig_param_key.",
  args: { channel: "string", frame: "string", name: "string", min: "number", max: "number", default: "number" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    const name = String(args.name ?? "").trim();
    if (!name) throw new Error("Name the parameter.");
    const { channel, nodes } = await change(context, String(args.channel), [args.frame], ([frame]) => {
      const rig = rigOf(frame);
      const found = (rig.params ?? []).find((p) => lower(p.name) === lower(name));
      const p = found ?? newParam(rig, name);
      const min = given(args.min) ? Number(args.min) || 0 : p.min;
      const max = Math.max(min + 1e-3, given(args.max) ? Number(args.max) || 0 : p.max);
      const next = { ...p, min, max, value: Math.min(max, Math.max(min, given(args.default) ? Number(args.default) || 0 : p.value)) };
      return saveRig(frame, { ...rig, params: found ? rig.params!.map((x) => (x.id === p.id ? next : x)) : [...(rig.params ?? []), next] });
    });
    return `Set parameter "${name}" of "${nodes[0].name}" in #${channel.name}.`;
  },
}, {
  name: "design_rig_param_key",
  description: "Keys a pose in a parameter at a slider value (at): a bone's turn, x and y as they should be there, a layer's opacity, or "
    + "for a state group as layer the state (its layer's name) shown from that value (the nearest keyed value's state shows). "
    + "The parameter adds the difference from its default, blending between keys.",
  args: { channel: "string", frame: "string", param: "string", at: "number", bone: "string", turn: "number", x: "number", y: "number", layer: "string", opacity: "number",
    state: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    const { channel, nodes } = await change(context, String(args.channel), [args.frame], ([frame], all) => {
      const rig = rigOf(frame);
      let p = paramNamed(rig, args.param);
      const at = Math.min(p.max, Math.max(p.min, Number(args.at) || 0));
      if (given(args.bone)) {
        const bone = boneNamed(rig, args.bone);
        const values: Partial<Record<"x" | "y" | "rotation", number>> = {};
        if (given(args.turn)) values.rotation = Number(args.turn) || 0;
        if (given(args.x)) values.x = Number(args.x) || 0;
        if (given(args.y)) values.y = Number(args.y) || 0;
        p = withParamKey(p, at, { [bone.id]: values }, { [bone.id]: { x: bone.x, y: bone.y, rotation: bone.rotation } });
      }
      const extra = new Map<number, Change>();
      if (given(args.layer) && given(args.opacity)) {
        const layer = layerNamed(all, args.layer);
        const key = keyFor(layer, extra);
        p = withParamKey(p, at, {}, {}, { [key]: Math.min(1, Math.max(0, Number(args.opacity) || 0)) }, { [key]: layer.props.opacity });
      }
      if (given(args.layer) && given(args.state)) {
        const layer = layerNamed(all, args.layer);
        const key = keyFor(layer, extra);
        p = withParamStates(p, at, { [key]: stateIndex(all, layer, args.state) }, { [key]: shownState(lookIn(all), layer.id) });
      }
      return new Map([...saveRig(frame, { ...rig, params: rig.params!.map((x) => (x.id === p.id ? p : x)) }), ...extra]);
    });
    return `Keyed "${args.param}" at ${args.at} in "${nodes[0].name}" in #${channel.name}.`;
  },
});

designRigSkills.push({
  name: "design_rig_mesh",
  description: "Gives a picture layer inside a rigged frame a mesh that bends with the bones near it (the bone it follows and the bones "
    + "next to it, or all bones), so a single picture of a limb or body bends smoothly at the joints instead of turning stiffly. cells: "
    + "how many triangle cells across its longer side (default 12, more bend more smoothly). remove yes takes the mesh away again.",
  args: { channel: "string", layer: "string", cells: "number", remove: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "design");
    const all = await layers(context, channel.id);
    const layer = layerNamed(all, args.layer);
    if (yes(args.remove)) {
      if (!layer.props.mesh) return `"${layer.name}" has no mesh.`;
      await change(context, String(args.channel), [layer.id], ([n]) =>
        new Map([[n.id, { props: { ...n.props, mesh: null, bone: n.props.mesh?.bones[0] ?? null } }]]));
      return `Took the mesh off "${layer.name}" in #${channel.name}.`;
    }
    if (layer.kind !== "image" || !layer.url) throw new Error(`"${layer.name}" is not a picture.`);
    const look = lookIn(all);
    let frame = look.node(layer.parentId);
    while (frame && !frame.props.rig) frame = look.node(frame.parentId);
    if (!frame) throw new Error(`"${layer.name}" is not inside a frame with bones.`);
    const rig = rigOf(frame);
    const blob = isLocal(layer.url) ? await contentBlob(layer.url, "image/*") : await (await fetch(layer.url)).blob();
    const place = compose(inverse(look.world(frame.id)), look.world(layer.id));
    const mesh = await meshFor(blob, layer, rig, place, Math.min(48, Math.max(2, Number(args.cells) || 12)));
    await change(context, String(args.channel), [layer.id], ([n]) => new Map([[n.id, { props: { ...n.props, mesh, bone: null } }]]));
    return `Gave "${layer.name}" a mesh of ${mesh.triangles.length / 3} triangles bending with ${mesh.bones.length} bone${mesh.bones.length === 1 ? "" : "s"} in #${channel.name}.`;
  },
});

const blobDataUrl = async (blob: Blob) => `data:${blob.type};base64,${btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), (b) => String.fromCharCode(b)).join(""))}`;

// Points written "x,y x,y ..." (box units), shapes separated by ";".
function shapesOf(text: unknown) {
  return String(text ?? "").split(";").map((shape) => shape.trim().split(/\s+/).filter(Boolean).map((pair) => {
    const [x, y] = pair.split(",").map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`'${pair}' is not a point: write x,y.`);
    return { x, y };
  })).filter((shape) => shape.length);
}

designRigSkills.push({
  name: "design_rig_states",
  description: "Makes a group inside a rigged frame hold states: its layers (mouth shapes, open and closed eyes, hands) show one at a "
    + "time, and design_rig_key or design_rig_param_key with state switch between them, without hiding parts by scaling bones. "
    + "Put the state layers in one group first (design_group, or design_put_into), each over the same spot; the group follows a bone "
    + "like any layer. show: the state shown when nothing keys it. states no makes it a plain group again.",
  args: { channel: "string", group: "string", states: "string", show: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    const on = !given(args.states) || yes(args.states);
    let names: string[] = [];
    const { channel, nodes } = await change(context, String(args.channel), [args.group], ([group], all) => {
      if (group.kind !== "group") throw new Error(`"${group.name}" is not a group.`);
      const held = { ...group, props: { ...group.props, states: on } };
      const look = lookIn(all.map((n) => (n.id === group.id ? held : n)));
      const out = new Map<number, Change>([[group.id, { props: held.props }]]);
      if (on) {
        const state = given(args.show) ? stateIndex(all, held, args.show) : shownState(look, group.id);
        for (const [id, c] of stateChanges(look, group.id, state)) out.set(id, c);
        names = look.children(group.id).map((id, i) => `${i === state ? "*" : ""}"${look.node(id)!.name}"`);
      }
      return out;
    });
    return on ? `"${nodes[0].name}" in #${channel.name} now shows one of its layers at a time (* is shown): ${names.join(", ")}.`
      : `"${nodes[0].name}" in #${channel.name} is a plain group again.`;
  },
}, {
  name: "design_put_into",
  description: "Puts layers into a frame or group (into: its name or #id, or page for the page itself), staying where they are on "
    + "the page. layers is names or #ids separated by commas. order top (default) puts them over what is there, bottom under it. "
    + "Use it to swap a rigged frame's picture without rebuilding its bones.",
  args: { channel: "string", layers: "string", into: "string", order: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "design");
    const all = await layers(context, channel.id);
    const toPage = lower(args.into) === "page";
    const target = toPage ? null : layerNamed(all, args.into);
    if (target && target.kind !== "frame" && target.kind !== "group") throw new Error(`"${target.name}" is not a frame or group.`);
    const refs = String(args.layers ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (!refs.length) throw new Error("Name the layers to move.");
    const look = lookIn(all);
    const parentWorld = target ? look.world(target.id) : identity;
    const siblings = all.filter((n) => n.parentId === (target?.id ?? null)).map((n) => n.z);
    const bottom = lower(args.order) === "bottom";
    let z = bottom ? Math.min(0, ...siblings) : Math.max(0, ...siblings);
    const { nodes } = await change(context, String(args.channel), refs, (moved) => new Map(moved.map((n) => {
      for (let p: number | null = target?.id ?? null; p !== null; p = look.node(p)?.parentId ?? null)
        if (p === n.id) throw new Error(`"${n.name}" can't go inside itself.`);
      z = bottom ? z - 1 : z + 1;
      return [n.id, { ...boxAt(look.world(n.id), parentWorld, n.width, n.height), parentId: target?.id ?? null, z }];
    })));
    return `Put ${nodes.map((n) => `"${n.name}"`).join(", ")} into ${target ? `"${target.name}"` : "the page"} in #${channel.name}.`;
  },
}, {
  name: "design_rig_split",
  description: "Splits a picture layer into parts, each its own layer over it (the picture is hidden): by islands (separate opaque areas "
    + "of a transparent picture, like a character sheet with limbs laid out apart) when shapes is empty, or by polygons drawn over it "
    + "(shapes: \"x,y x,y x,y; x,y ...\" in the picture's own box coordinates from its top left, later shapes over earlier ones; what "
    + "no shape covers becomes one more part). Inside a rigged frame each part goes on its nearest bone, so add the bones first. "
    + "Use design_look_picture to see the picture before drawing shapes. Generate a character to rig with transparent 1, its parts "
    + "laid out apart, so islands finds them.",
  args: { channel: "string", layer: "string", shapes: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args) {
    const channel = await findChannel(context, String(args.channel), "design");
    const all = await layers(context, channel.id);
    const n = layerNamed(all, args.layer);
    if (n.kind !== "image" || !n.url) throw new Error(`"${n.name}" is not a picture.`);
    const shapes = given(args.shapes) ? shapesOf(args.shapes) : null;
    const blob = isLocal(n.url) ? await contentBlob(n.url, "image/*") : await (await fetch(n.url)).blob();
    const parts = await splitPicture(blob, n, shapes);
    const stored = [];
    for (const part of parts) {
      const upload = await prepareUpload(new File([part.png], `${part.name}.png`, { type: "image/png" }), { workspaceId: context.workspaceId });
      stored.push({ ...part, url: upload.url, thumb: upload.thumb ?? null });
    }
    const look = lookIn(all);
    let frame = look.node(n.parentId);
    while (frame && !frame.props.rig) frame = look.node(frame.parentId);
    const rig = frame?.props.rig?.bones.length ? { rig: frame.props.rig, frame: frame.id } : null;
    const siblings = look.children(n.parentId ?? -1);
    const above = n.parentId === null ? undefined : siblings[siblings.indexOf(n.id) + 1];
    const nodes = splitNodes(n, stored, look.world, rig, above === undefined ? undefined : look.node(above)?.z);
    const ids = await addNodes(context.write("design"), channel.id, nodes);
    await change(context, String(args.channel), [n.id], ([x]) => new Map([[x.id, { props: { ...x.props, visible: false } }]]));
    const bones = new Map((rig?.rig.bones ?? []).map((b) => [b.id, b.name]));
    return `Split "${n.name}" into ${ids.length} layers in #${channel.name}: ${nodes.map((x, i) =>
      `#${ids[i]} "${x.name}" ${Math.round(x.width ?? 0)}x${Math.round(x.height ?? 0)}${x.props?.bone ? ` on ${bones.get(x.props.bone)}` : ""}`).join(", ")}. The picture is hidden.`;
  },
}, {
  name: "design_rig_cut",
  description: "Cuts one picture of a whole character inside a rigged frame into a part for each bone over it (with Segment "
    + "Anything when there is one, else by following the picture's colors out from each bone, so lay bones along the limbs), each part a layer on its bone, overlapping a little at the joints; the "
    + "picture is hidden. Place the bones over the picture first (design_rig_add_bone, check with design_rig_look). fill "
    + "covers what parts had behind each other (the body under an arm), so nothing is missing when they turn: colors spreads each "
    + "part's own colors there (quick, no AI, right for flat art), ai has an image model paint it, with prompt saying what the picture "
    + "shows; yes is ai when there is a model, else colors. bones: names separated by commas to use only those (empty: every bone over the picture). outlines "
    + "yes keeps dark outlines with the smaller part they ring (an arm's outline with the arm). preview yes only shows you how it "
    + "would cut, each part colored and named, without changing anything: check it first, move bones or change bones/outlines, then "
    + "cut. For a picture with limbs already apart, design_rig_split is quicker; for exact cuts, polygons with design_rig_split.",
  args: { channel: "string", layer: "string", bones: "string", outlines: "string", preview: "string", fill: "string", prompt: "string" },
  permissions: ["read:design", "write:design"], channelType: "design",
  async run(context, args, env) {
    const channel = await findChannel(context, String(args.channel), "design");
    const all = await layers(context, channel.id);
    const n = layerNamed(all, args.layer);
    if (n.kind !== "image" || !n.url) throw new Error(`"${n.name}" is not a picture.`);
    const look = lookIn(all);
    let frame = look.node(n.parentId);
    while (frame && !frame.props.rig) frame = look.node(frame.parentId);
    if (!frame) throw new Error(`"${n.name}" is not inside a frame with bones.`);
    const rig = rigOf(frame);
    const blob = isLocal(n.url) ? await contentBlob(n.url, "image/*") : await (await fetch(n.url)).blob();
    const on = aiOn("image");
    const ai = { segmenter: on ? await context.aiSegmenter().catch(() => null) : null, imageModels: context.aiImageModels, image: context.aiImage };
    const how = lower(args.fill);
    const painted = { prompt: String(args.prompt ?? "").trim() || n.name };
    let fill: CutFill = null;
    if (how === "colors") fill = "colors";
    else if (how === "ai") fill = painted;
    else if (yes(args.fill)) fill = on && (await context.aiImageModels().catch(() => [])).some((m) => m.kind === "checkpoint") ? painted : "colors";
    const options = {
      bones: String(args.bones ?? "").split(",").map((x) => x.trim()).filter(Boolean).map((name) => boneNamed(rig, name).id),
      outlines: yes(args.outlines),
    };
    const toLayer = compose(inverse(look.world(n.id)), look.world(frame.id));
    if (yes(args.preview)) {
      if (!env.seesPictures) throw new Error("The model can't see pictures, so it can't preview a cut.");
      const png = await cutPreview(blob, n, rig, toLayer, ai.segmenter, options, () => undefined);
      return { text: `How "${n.name}" would be cut (nothing changed yet).`, images: [await blobDataUrl(png)] };
    }
    const parts = await cutPicture(blob, n, rig, toLayer, ai, fill, () => undefined, options);
    const stored = [];
    for (const part of parts) {
      const upload = await prepareUpload(new File([part.png], `${part.name}.png`, { type: "image/png" }), { workspaceId: context.workspaceId });
      stored.push({ ...part, url: upload.url, thumb: upload.thumb ?? null });
    }
    const siblings = look.children(n.parentId ?? -1);
    const above = n.parentId === null ? undefined : siblings[siblings.indexOf(n.id) + 1];
    const nodes = splitNodes(n, stored, look.world, { rig, frame: frame.id }, above === undefined ? undefined : look.node(above)?.z);
    const ids = await addNodes(context.write("design"), channel.id, nodes);
    await change(context, String(args.channel), [n.id], ([x]) => new Map([[x.id, { props: { ...x.props, visible: false } }]]));
    const bones = new Map(rig.bones.map((b) => [b.id, b.name]));
    return `Cut "${n.name}" into ${ids.length} parts in #${channel.name}${fill === "colors" ? ", hidden areas covered with each part's colors" : fill ? ", hidden areas painted" : ""}: ${nodes.map((x, i) =>
      `#${ids[i]} "${x.name}" on ${bones.get(x.props?.bone ?? "") ?? "no bone"}`).join(", ")}. The picture is hidden; look with design_rig_look.`;
  },
}, {
  name: "design_rig_look",
  description: "Shows you a rigged frame as it looks at a moment of an animation (animation and time in seconds; empty: the setup pose), "
    + "with parameters at values (params: \"Name=value, ...\"), and its bones drawn over it in red with their names, to check a "
    + "pose or animation before going on.",
  args: { channel: "string", frame: "string", animation: "string", time: "number", params: "string" },
  permissions: ["read:design"], channelType: "design", sees: true,
  async run(context, args, env) {
    if (!env.seesPictures) throw new Error("The model can't see pictures.");
    const channel = await findChannel(context, String(args.channel), "design");
    const all = await layers(context, channel.id);
    const frame = layerNamed(all, args.frame);
    const rig = rigOf(frame);
    const a = given(args.animation) ? animationNamed(rig, args.animation) : null;
    const params: Record<string, number> = {};
    for (const pair of String(args.params ?? "").split(",").filter((x) => x.includes("="))) {
      const [name, value] = pair.split("=");
      params[paramNamed(rig, name).id] = Number(value) || 0;
    }
    const { source } = await snapshotOf(context.write("design"), channel.id, async (url) => (isLocal(url) ? contentBlob(url, "image/*") : null));
    const state = { animation: a?.id ?? null, time: Math.max(0, Number(args.time) || 0), params };
    const posed = withChanges(source, poseChanges({
      node: (id) => (id === null ? undefined : source.node(id)), children: source.children, world: (id) => (id === null ? identity : source.world(id)),
    }, frame.id, state));
    const { svg, width, height } = await exportSvg(posed, frame.id);
    const place = posed.world(frame.id);
    const bones = poseRig(rig, state).rig;
    const worlds = boneWorlds(bones);
    const size = Math.max(width, height) / 160;
    const overlay = bones.bones.map((b) => {
      const w = worlds.get(b.id)!;
      const [head, tail] = [apply(place, w.origin), apply(place, tailOf(w, b.length))];
      const label = b.name.replace(/[&<>"]/g, "");
      return `<line x1="${head.x}" y1="${head.y}" x2="${tail.x}" y2="${tail.y}" stroke="#e03131" stroke-width="${size}"/>`
        + `<circle cx="${head.x}" cy="${head.y}" r="${size * 1.6}" fill="#e03131"/>`
        + `<text x="${(head.x + tail.x) / 2 + size * 2}" y="${(head.y + tail.y) / 2}" font-size="${size * 6}" fill="#e03131">${label}</text>`;
    }).join("");
    const image = await svgForModel(svg.replace(/<\/svg>$/, `${overlay}</svg>`), width, height, env.imageSide);
    const lines = bones.bones.map((b) => {
      const w = worlds.get(b.id)!;
      const tail = tailOf(w, b.length);
      return `${b.name}: turn ${round(b.rotation)}, x ${round(b.x)}, y ${round(b.y)} (from its parent${b.parent ? "" : ", the frame"}); `
        + `head at ${round(w.origin.x)},${round(w.origin.y)}, tail at ${round(tail.x)},${round(tail.y)} in the frame`;
    });
    return { text: `"${frame.name}" ${a ? `in "${a.name}" at ${state.time} s` : "in its setup pose"}. Bones as shown (design_rig_key takes `
      + `these turn, x and y):\n${lines.join("\n")}`, images: [image] };
  },
});

function* ancestorsOf(look: ReturnType<typeof lookIn>, id: number) {
  for (let n = look.node(look.node(id)?.parentId ?? null); n; n = look.node(n.parentId)) yield n.id;
}
