// Exporting a rig's animation: frames drawn from the layer data at each moment (a sprite sheet with JSON, GIF or
// APNG), or the rig itself as a Godot scene that bends and plays there.
import type { MenuEntry } from "../../../ui/contextMenu";
import { drawSvg, encodeAnimation, extensionOf, rasterSvg, saveExports, type AnimatedFormat } from "../canvas/export";
import type { Editor } from "./editor";
import { exportSvg, partSvg, rigFrameTimes, withChanges, type SvgSource } from "./export";
import { meshPoints, meshUv } from "./mesh";
import { apply, compose, identity, type Change, type DesignNode } from "./model";
import { layerKey, poseChanges, poseRig, type PoseState } from "./pose";
import { boneWorlds, inverse, type RigAnimation } from "./rig";
import type { RigView } from "./rigView";

// The document with a pose's changes over the saved layers.
export const posedSource = (ed: Editor, changes: Map<number, Change>): SvgSource =>
  withChanges({ node: ed.baseNode, world: ed.baseWorld, children: ed.children, resolve: ed.resolve, image: ed.image }, changes);


const look = (ed: Editor) => ({ node: ed.baseNode, children: ed.children, world: ed.baseWorld });

export const frameTimes = rigFrameTimes;

async function framePixels(ed: Editor, frame: number, a: RigAnimation, params: Record<string, number>, scale: number) {
  const canvases: HTMLCanvasElement[] = [];
  const hrefs = new Map<string, Promise<string | null>>();
  for (const time of frameTimes(a)) {
    const state: PoseState = { animation: a.id, time, params };
    const { svg } = await exportSvg(posedSource(ed, poseChanges(look(ed), frame, state)), frame, hrefs);
    canvases.push(await drawSvg(svg, scale));
  }
  const width = Math.max(...canvases.map((c) => c.width));
  const height = Math.max(...canvases.map((c) => c.height));
  return { canvases, width, height };
}

async function spriteSheet(ed: Editor, view: RigView) {
  const frame = view.frame();
  const a = view.animation();
  if (frame === null || !a) throw new Error("Make an animation first.");
  const { canvases, width, height } = await framePixels(ed, frame, a, view.params(), 1);
  const columns = Math.ceil(Math.sqrt(canvases.length));
  const rows = Math.ceil(canvases.length / columns);
  const sheet = document.createElement("canvas");
  sheet.width = columns * width;
  sheet.height = rows * height;
  const ctx = sheet.getContext("2d")!;
  const frames = canvases.map((c, i) => {
    const [x, y] = [(i % columns) * width, Math.floor(i / columns) * height];
    ctx.drawImage(c, x, y);
    return { x, y, w: width, h: height, duration: Math.round(1000 / a.fps) };
  });
  const png = await new Promise<Blob>((resolve, reject) => sheet.toBlob((b) => (b ? resolve(b) : reject(new Error("The sheet couldn't be drawn."))), "image/png"));
  const name = `${ed.baseNode(frame)?.name || "Rig"} ${a.name}`;
  const data = { image: `${name}.png`, size: { w: sheet.width, h: sheet.height }, fps: a.fps, loop: a.loop, frames };
  await saveExports([
    { name: `${name}.png`, blob: png },
    { name: `${name}.json`, blob: new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }) },
  ], name);
}

async function animated(ed: Editor, view: RigView, format: AnimatedFormat) {
  const frame = view.frame();
  const a = view.animation();
  if (frame === null || !a) throw new Error("Make an animation first.");
  const { canvases, width, height } = await framePixels(ed, frame, a, view.params(), 1);
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d", { willReadFrequently: true })!;
  const frames = canvases.map((c) => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(c, 0, 0);
    return ctx.getImageData(0, 0, width, height).data;
  });
  const name = `${ed.baseNode(frame)?.name || "Rig"} ${a.name}`;
  await saveExports([{ name: `${name}.${extensionOf(format)}`, blob: await encodeAnimation(format, { width, height, frames, delay: 1000 / a.fps, loop: a.loop }) }], name);
}

// Godot's text scene format (format 3, Godot 4).
const real = (v: number) => {
  const r = Math.round(v * 10000) / 10000;
  return Number.isInteger(r) ? `${r}.0` : String(r);
};
const vec = (x: number, y: number) => `Vector2(${real(x)}, ${real(y)})`;
const text = (s: string) => `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
// Node names can't hold . : @ / " %.
const nodeName = (s: string) => s.replace(/[.:@/"%]/g, "_").trim() || "Part";
const radians = (deg: number) => (deg * Math.PI) / 180;

interface Part {
  id: number;
  node: string;          // its path from the scene's root
  kind: "sprite" | "polygon";
  state?: { group: number; index: number };   // one of a state group's layers
}

export async function godotScene(ed: Editor, frame: number, params: Record<string, number>): Promise<{ name: string; blob: Blob }[]> {
  const n = ed.baseNode(frame);
  const rig = n?.props.rig;
  if (!n || !rig?.bones.length) throw new Error("Godot scenes are made from a frame with bones.");
  const root = nodeName(n.name || "Rig");
  const lines: string[] = [];
  const resources: string[] = [];
  const subResources: string[] = [];
  const files: { name: string; blob: Blob }[] = [];
  const frameWorld = ed.baseWorld(frame);
  const inFrame = (id: number) => compose(inverse(frameWorld), ed.baseWorld(id));

  // Bones, with their saved pose as Godot's rest pose.
  const used = new Map<string, Set<string>>();
  const unique = (parent: string, name: string) => {
    const set = used.get(parent) ?? new Set();
    used.set(parent, set);
    let out = nodeName(name);
    for (let i = 2; set.has(out); i++) out = `${nodeName(name)}${i}`;
    set.add(out);
    return out;
  };
  const bonePaths = new Map<string, string>();
  const boneNodes: string[] = [];
  const addBones = (parent: string | null, parentPath: string) => {
    for (const b of rig.bones.filter((x) => x.parent === parent)) {
      const path = `${parentPath}/${unique(parentPath, b.name)}`;
      bonePaths.set(b.id, path);
      const [c, s] = [Math.cos(radians(b.rotation)), Math.sin(radians(b.rotation))];
      boneNodes.push(`[node name=${text(path.split("/").at(-1)!)} type="Bone2D" parent=${text(parentPath)}]`,
        `position = ${vec(b.x, b.y)}`, `rotation = ${real(radians(b.rotation))}`,
        `rest = Transform2D(${[c, s, -s, c, b.x, b.y].map(real).join(", ")})`,
        "auto_calculate_length_and_angle = false", `length = ${real(Math.max(1, b.length))}`, "bone_angle = 0.0", "");
      addBones(b.id, path);
    }
  };
  addBones(null, "Skeleton2D");

  // Parts: layers on bones go under their bone, meshes become skinned polygons, the rest sit in the scene. Their
  // drawing order is kept with z_index, since parts sit at different places in the tree.
  const worlds = boneWorlds(rig);
  const parts: Part[] = [];
  const partNodes: string[] = [];
  let order = 0;
  const texture = async (id: number, layer: DesignNode) => {
    const shown = layer.props.visible ? ed : withChanges(ed, new Map([[id, { props: { ...layer.props, visible: true } }]]));
    const { svg, width, height } = await partSvg(shown, id);
    const file = `${root}_parts/${nodeName(layer.name || "Part")}_${id}.png`;
    files.push({ name: file, blob: await rasterSvg(svg, 1, "image/png") });
    const ref = `${resources.length + 1}_png`;
    resources.push(`[ext_resource type="Texture2D" path=${text(file)} id=${text(ref)}]`);
    return { ref, width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)), w: width, h: height };
  };
  // `bone`: the bone of a state group the layers are in; `group`: that group, whose hidden layers are states too.
  const walk = async (parent: number, inherited: string | null = null, group: number | null = null) => {
    for (const [index, id] of ed.children(parent).entries()) {
      const base = ed.baseNode(id)!;
      if ((!base.props.visible && group === null) || base.props.mask) continue;
      const layer = inherited !== null && base.props.bone === null ? { ...base, props: { ...base.props, bone: inherited } } : base;
      const state = group === null ? undefined : { group, index };
      const onBone = layer.props.bone !== null && bonePaths.has(layer.props.bone);
      if (layer.kind === "group" && layer.props.states) {
        await walk(id, onBone ? layer.props.bone : inherited, id);
        continue;
      }
      if (!state && !onBone && !layer.props.mesh && (layer.kind === "group" || layer.kind === "frame") && !layer.props.rig) {
        await walk(id, inherited, null);
        continue;
      }
      const tex = await texture(id, layer);
      const z = order++;
      if (layer.kind === "image" && layer.props.mesh) {
        const mesh = layer.props.mesh;
        const local = meshPoints({ node: ed.baseNode, world: ed.baseWorld }, id) ?? mesh.points;
        const place = inFrame(id);
        const polygon: string[] = [];
        for (let i = 0; i < local.length; i += 2) {
          const p = apply(place, { x: local[i], y: local[i + 1] });
          polygon.push(real(p.x), real(p.y));
        }
        const [sx, sy] = [tex.width / (mesh.size[0] || 1), tex.height / (mesh.size[1] || 1)];
        const uv = meshUv(mesh).map((v, i) => real(v * (i % 2 ? sy : sx)));
        const triangles: string[] = [];
        for (let i = 0; i < mesh.triangles.length; i += 3) triangles.push(`PackedInt32Array(${mesh.triangles.slice(i, i + 3).join(", ")})`);
        const weights = mesh.bones.map((bone, b) => {
          const values = Array.from({ length: mesh.points.length / 2 }, (_, k) =>
            (mesh.weights[k * 4] === b ? mesh.weights[k * 4 + 1] : 0) + (mesh.weights[k * 4 + 2] === b ? mesh.weights[k * 4 + 3] : 0));
          const path = bonePaths.get(bone);
          return path ? `NodePath(${text(path.slice("Skeleton2D/".length))}), PackedFloat32Array(${values.map(real).join(", ")})` : null;
        }).filter(Boolean);
        const name = unique(".", layer.name || "Part");
        parts.push({ id, node: name, kind: "polygon", state });
        partNodes.push(`[node name=${text(name)} type="Polygon2D" parent="."]`, `z_index = ${z}`, ...(base.props.visible ? [] : ["visible = false"]),
          `texture = ExtResource(${text(tex.ref)})`,
          `skeleton = NodePath("../Skeleton2D")`, `polygon = PackedVector2Array(${polygon.join(", ")})`, `uv = PackedVector2Array(${uv.join(", ")})`,
          `polygons = [${triangles.join(", ")}]`, `bones = [${weights.join(", ")}]`, "");
        continue;
      }
      const boneWorld = onBone ? worlds.get(layer.props.bone!)! : identity;
      const place = compose(inverse(boneWorld), inFrame(id));
      const parentPath = onBone ? bonePaths.get(layer.props.bone!)! : ".";
      const name = unique(parentPath, layer.name || "Part");
      parts.push({ id, node: parentPath === "." ? name : `${parentPath}/${name}`, kind: "sprite", state });
      partNodes.push(`[node name=${text(name)} type="Sprite2D" parent=${text(parentPath)}]`, `z_index = ${z}`, "z_as_relative = false",
        ...(base.props.visible ? [] : ["visible = false"]),
        `texture = ExtResource(${text(tex.ref)})`, "centered = false", `position = ${vec(place.origin.x, place.origin.y)}`,
        `rotation = ${real(radians(place.angle))}`, ...(tex.w !== tex.width || tex.h !== tex.height ? [`scale = ${vec(tex.w / tex.width, tex.h / tex.height)}`] : []),
        ...(layer.props.opacity < 1 ? [`modulate = Color(1, 1, 1, ${real(layer.props.opacity)})`] : []), "");
    }
  };
  await walk(frame);

  // Animations, baked at their frame rate so easing and parameters come out as they look here.
  const library: string[] = [];
  for (const a of rig.animations ?? []) {
    const times = frameTimes({ ...a, loop: false });
    const poses = times.map((time) => poseRig(rig, { animation: a.id, time, params }));
    const tracks: string[] = [];
    const track = (path: string, values: string[], discrete = false) => {
      const i = tracks.length;
      tracks.push(`tracks/${i}/type = "value"`, `tracks/${i}/imported = false`, `tracks/${i}/enabled = true`, `tracks/${i}/path = NodePath(${text(path)})`,
        `tracks/${i}/interp = 1`, `tracks/${i}/loop_wrap = true`, `tracks/${i}/keys = {`,
        `"times": PackedFloat32Array(${times.map(real).join(", ")}),`, `"transitions": PackedFloat32Array(${times.map(() => "1").join(", ")}),`,
        `"update": ${discrete ? 1 : 0},`, `"values": [${values.join(", ")}]`, "}");
    };
    const moves = (a: number[]) => a.some((v) => Math.abs(v - a[0]) > 1e-6);
    for (const b of rig.bones) {
      const path = bonePaths.get(b.id);
      if (!path) continue;
      const posed = poses.map((p) => p.rig.bones.find((x) => x.id === b.id)!);
      if (moves(posed.map((p) => p.rotation)) || posed.some((p) => Math.abs(p.rotation - b.rotation) > 1e-6))
        track(`${path}:rotation`, posed.map((p) => real(radians(p.rotation))));
      if (moves(posed.flatMap((p) => [p.x, p.y])) || posed.some((p) => Math.abs(p.x - b.x) > 1e-6 || Math.abs(p.y - b.y) > 1e-6))
        track(`${path}:position`, posed.map((p) => vec(p.x, p.y)));
    }
    for (const part of parts) {
      const layer = ed.baseNode(part.id)!;
      const looks = poses.map((p) => p.layers.get(layerKey(layer)) ?? p.layers.get(String(part.id)));
      if (part.state) {
        const { group, index } = part.state;
        const g = ed.baseNode(group)!;
        const states = poses.map((p) => p.layers.get(layerKey(g))?.state);
        if (states.some((x) => x !== undefined)) track(`${part.node}:visible`, states.map((x) => String(x === undefined ? layer.props.visible : x === index)), true);
        continue;
      }
      if (looks.some((l) => l?.visible !== undefined)) track(`${part.node}:visible`, looks.map((l) => String(l?.visible ?? layer.props.visible)), true);
      if (looks.some((l) => l?.opacity !== undefined)) track(`${part.node}:modulate:a`, looks.map((l) => real(l?.opacity ?? layer.props.opacity)));
    }
    const id = `Animation_${subResources.length + 1}`;
    subResources.push(`[sub_resource type="Animation" id=${text(id)}]`, `resource_name = ${text(a.name)}`, `length = ${real(a.length)}`,
      `loop_mode = ${a.loop ? 1 : 0}`, `step = ${real(1 / a.fps)}`, ...tracks, "");
    library.push(`${text(a.name)}: SubResource(${text(id)})`);
  }
  if (library.length) subResources.push(`[sub_resource type="AnimationLibrary" id="AnimationLibrary_1"]`, `_data = {`, library.join(",\n"), "}", "");

  lines.push(`[gd_scene load_steps=${resources.length + subResources.filter((l) => l.startsWith("[sub_resource")).length + 1} format=3]`, "",
    ...resources, "", ...subResources,
    `[node name=${text(root)} type="Node2D"]`, "", `[node name="Skeleton2D" type="Skeleton2D" parent="."]`, "", ...boneNodes, ...partNodes);
  if (library.length) lines.push(`[node name="AnimationPlayer" type="AnimationPlayer" parent="."]`, `libraries = {`, `"": SubResource("AnimationLibrary_1")`, "}", "");
  return [{ name: `${root}.tscn`, blob: new Blob([lines.join("\n")], { type: "text/plain" }) }, ...files];
}

export function rigExportMenu(ed: Editor, view: RigView): MenuEntry[] {
  const has = !!view.animation();
  const frame = view.frame();
  return [
    { label: "Sprite sheet and JSON", icon: "layout-grid", disabled: !has, action: () => void ed.run(() => spriteSheet(ed, view)) },
    { label: "Animated WEBP", icon: "image", disabled: !has, action: () => void ed.run(() => animated(ed, view, "awebp")) },
    { label: "Animated GIF", icon: "image", disabled: !has, action: () => void ed.run(() => animated(ed, view, "gif")) },
    { label: "Animated PNG", icon: "image", disabled: !has, action: () => void ed.run(() => animated(ed, view, "apng")) },
    "separator",
    { label: "Godot scene (bones, meshes, animations)", icon: "download", disabled: frame === null, action: () => void ed.run(async () => {
      const files = await godotScene(ed, frame!, view.params());
      await saveExports(files, ed.baseNode(frame!)?.name || "Rig");
    }) },
  ];
}

