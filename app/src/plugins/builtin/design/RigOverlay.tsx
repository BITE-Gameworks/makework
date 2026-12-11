// Bones on the canvas: drawn over rigged frames, picked and dragged. The Bone tool adds bones and moves them without
// their layers (setting the rig up); the Move tool poses them, and the layers on them follow.
import { For, Index, Show, createMemo, createSignal } from "solid-js";
import type { Editor } from "./editor";
import { addCorner, meshPoints, meshScale, movePoint, paintWeights, rebind, removeCorner, weightsOf, type Mesh } from "./mesh";
import { apply, compose, invert, normalizeAngle, type Point, type Rigid } from "./model";
import { addBone, boneWorlds, emptyRig, inverse, localAt, tailOf, withBone, type Follower, type Rig } from "./rig";
import { followers, rigChanges, rigFrameOf } from "./rigActions";
import type { RigView } from "./rigView";

type Part = "head" | "tail" | "body";
// Alt held, and Ctrl or Cmd held (adds).
type Keys = { alt: boolean; add: boolean };

type Drag =
  | { kind: "create"; frame: number; rig: Rig; parent: string | null; head: Point; tail: Point }
  | { kind: "turn" | "move"; frame: number; rig: Rig; bone: string; part: Part; start: Point; follow: Follower[] | null; moved: boolean; animate: boolean }
  | { kind: "corner"; id: number; mesh: Mesh; index: number; moved: boolean }
  | { kind: "paint"; id: number; rig: Rig; bone: string; mesh: Mesh; erase: boolean; last: Point };

const snapDegrees = 15;
const reachPx = 12;
const minLengthPx = 4;

const degrees = (from: Point, to: Point) => (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI;

// The bone under a pointer, from the attributes the overlay puts on its shapes.
export function boneAt(target: EventTarget | null): { frame: number; id: string; part: Part } | null {
  const el = (target as Element | null)?.closest?.("[data-bone]");
  const value = el?.getAttribute("data-bone");
  if (!value) return null;
  const at = value.indexOf(":");
  return { frame: Number(value.slice(0, at)), id: value.slice(at + 1), part: (el!.getAttribute("data-part") ?? "body") as Part };
}

export function createRigTool(ed: Editor, view: RigView) {
  let drag: Drag | null = null;
  // The bone being drawn, in its frame's coordinates.
  const [drawn, setDrawn] = createSignal<{ frame: number; head: Point; tail: Point } | null>(null);
  const zoom = () => ed.view().zoom;
  const frameRigid = (frame: number): Rigid => ed.world(frame);
  const toFrame = (frame: number, p: Point) => invert(frameRigid(frame), p);
  const snap = (angle: number) => Math.round(angle / snapDegrees) * snapDegrees;

  // Where a new bone goes: the frame of the picked bone if the point is on it, else the frame under the point.
  const frameFor = (w: Point): number | null => {
    const picked = ed.bone();
    if (picked) {
      const n = ed.node(picked.frame);
      const p = n && toFrame(picked.frame, w);
      if (n && p && p.x >= 0 && p.y >= 0 && p.x <= n.width && p.y <= n.height) return picked.frame;
    }
    return ed.frameAt(w);
  };

  // The mesh layer being edited with its mesh rebound to the pose shown, its rig, and a world point in its box units.
  const meshTarget = () => {
    const m = view.meshEdit();
    const n = m && ed.baseNode(m.id);
    const frame = n ? rigFrameOf(ed, n.id) : null;
    const rig = frame === null ? undefined : ed.baseNode(frame)?.props.rig;
    if (!m || !n?.props.mesh || frame === null || !rig) return null;
    const scale = meshScale(n.props.mesh, n.width, n.height);
    const layer = compose(inverse(ed.baseWorld(frame)), ed.baseWorld(n.id));
    const toBox = (w: Point) => {
      const p = invert(ed.baseWorld(n.id), w);
      return { x: p.x / scale[0], y: p.y / scale[1] };
    };
    return { m, n, frame, rig, scale, toBox, mesh: () => rebind(n.props.mesh!, rig, layer, scale) };
  };

  const dab = (d: Extract<Drag, { kind: "paint" }>, at: Point) => {
    const t = meshTarget();
    if (!t) return;
    const radius = t.m.radius / zoom() / ((t.scale[0] + t.scale[1]) / 2);
    d.mesh = paintWeights(d.mesh, d.rig, d.bone, at, radius, d.erase ? -t.m.amount : t.m.amount);
    d.last = at;
    ed.preview(new Map([[d.id, { props: { ...t.n.props, mesh: d.mesh } }]]));
  };

  // True when the pointer went to the mesh being edited.
  const meshDown = (w: Point, target: EventTarget | null, keys: Keys): boolean => {
    const t = meshTarget();
    if (!t) return false;
    const hit = boneAt(target);
    if (hit && t.m.mode === "weights" && hit.frame === t.frame) {
      view.setMeshEdit({ ...t.m, bone: hit.id });
      return true;
    }
    const corner = (target as Element | null)?.closest?.("[data-mesh-corner]")?.getAttribute("data-mesh-corner");
    if (t.m.mode === "points" && corner == null && !keys.add) return false;
    if (!ed.canEdit()) return true;
    if (view.frame() === t.frame) {
      ed.setError("Stop animating to change the mesh.");
      return true;
    }
    if (t.m.mode === "points" && (keys.add || keys.alt)) {
      const mesh = keys.alt && corner != null ? removeCorner(t.mesh(), Number(corner)) : keys.add ? addCorner(t.mesh(), t.toBox(w)) : null;
      if (!mesh) {
        if (keys.alt && corner != null) ed.setError("A mesh keeps at least one triangle.");
        return keys.alt && corner != null;
      }
      ed.update(new Map([[t.n.id, { props: { ...t.n.props, mesh } }]]), keys.alt ? "Remove mesh corner" : "Add mesh corner", "design-bone");
      return true;
    }
    if (t.m.mode === "points") {
      drag = { kind: "corner", id: t.n.id, mesh: t.mesh(), index: Number(corner), moved: false };
      return true;
    }
    if (!t.m.bone || !t.rig.bones.some((b) => b.id === t.m.bone)) {
      ed.setError("Click a bone to paint its weights.");
      return true;
    }
    const at = t.toBox(w);
    const d: Extract<Drag, { kind: "paint" }> = { kind: "paint", id: t.n.id, rig: t.rig, bone: t.m.bone, mesh: t.mesh(), erase: keys.alt, last: at };
    drag = d;
    dab(d, at);
    return true;
  };

  const meshMove = (d: Extract<Drag, { kind: "corner" | "paint" }>, w: Point) => {
    const t = meshTarget();
    if (!t) return;
    const at = t.toBox(w);
    if (d.kind === "paint") {
      const step = (t.m.radius / zoom() / ((t.scale[0] + t.scale[1]) / 2)) * 0.3;
      if (Math.hypot(at.x - d.last.x, at.y - d.last.y) >= step) dab(d, at);
      return;
    }
    d.moved = true;
    ed.preview(new Map([[d.id, { props: { ...t.n.props, mesh: movePoint(d.mesh, d.index, at) } }]]));
  };

  // True when the pointer went to a bone, the mesh being edited or the Bone tool.
  // Drawing shapes to split a picture by: each click adds a corner; clicking the first corner closes the shape.
  const splitDown = (w: Point): boolean => {
    const d = view.split();
    const n = d && ed.baseNode(d.id);
    if (!d || !n) return false;
    const local = invert(ed.baseWorld(n.id), w);
    const p = { x: Math.min(n.width, Math.max(0, local.x)), y: Math.min(n.height, Math.max(0, local.y)) };
    const first = d.drawing[0];
    if (first && d.drawing.length >= 3 && Math.hypot(first.x - p.x, first.y - p.y) * zoom() < reachPx) view.finishShape();
    else view.setSplit({ ...d, drawing: [...d.drawing, p] });
    return true;
  };

  const down = (w: Point, target: EventTarget | null, keys: Keys = { alt: false, add: false }): boolean => {
    if (splitDown(w)) return true;
    if (meshDown(w, target, keys)) return true;
    const hit = boneAt(target);
    if (hit) {
      ed.select([hit.frame]);
      if (!ed.selected().includes(hit.frame)) return true;
      ed.setBone({ frame: hit.frame, id: hit.id });
      const rig = ed.node(hit.frame)?.props.rig;
      if (!ed.canEdit() || !rig) return true;
      const animate = view.frame() === hit.frame;
      const follow = ed.tool() === "bone" && !animate ? null : followers(ed, hit.frame);
      drag = { kind: hit.part === "head" ? "move" : "turn", frame: hit.frame, rig, bone: hit.id, part: hit.part, start: toFrame(hit.frame, w), follow, moved: false, animate };
      return true;
    }
    if (ed.tool() !== "bone") return false;
    if (!ed.canEdit()) return true;
    const frame = frameFor(w);
    if (frame === null) {
      ed.setError("Bones go on a frame: draw a frame around the character first.");
      return true;
    }
    if (!ed.free(frame)) return true;
    if (view.frame() === frame) {
      ed.setError("Stop animating to add bones.");
      return true;
    }
    const rig = ed.node(frame)!.props.rig ?? emptyRig();
    const picked = ed.bone();
    const parent = picked?.frame === frame && rig.bones.some((b) => b.id === picked.id) ? picked.id : null;
    let head = toFrame(frame, w);
    if (parent !== null) {
      const bone = rig.bones.find((b) => b.id === parent)!;
      const tail = tailOf(boneWorlds(rig).get(parent)!, bone.length);
      if (Math.hypot(tail.x - head.x, tail.y - head.y) * zoom() < reachPx) head = tail;
    }
    drag = { kind: "create", frame, rig, parent, head, tail: head };
    return true;
  };

  const pose = (d: Extract<Drag, { kind: "turn" | "move" }>, p: Point, shift: boolean): Rig => {
    const bone = d.rig.bones.find((b) => b.id === d.bone)!;
    const world = boneWorlds(d.rig).get(d.bone)!;
    if (d.kind === "move") {
      const head = { x: world.origin.x + p.x - d.start.x, y: world.origin.y + p.y - d.start.y };
      return withBone(d.rig, d.bone, localAt(d.rig, bone.parent, { origin: head, angle: world.angle }));
    }
    let angle = world.angle + degrees(world.origin, p) - degrees(world.origin, d.start);
    if (d.part === "tail") angle = degrees(world.origin, p);
    if (shift) angle = snap(angle);
    const local = localAt(d.rig, bone.parent, { origin: world.origin, angle: normalizeAngle(angle) });
    const length = d.part === "tail" && !d.follow ? Math.hypot(p.x - world.origin.x, p.y - world.origin.y) : bone.length;
    return withBone(d.rig, d.bone, { rotation: local.rotation, length });
  };

  const move = (w: Point, shift: boolean) => {
    const d = drag;
    if (!d) return;
    if (d.kind === "corner" || d.kind === "paint") return meshMove(d, w);
    const p = toFrame(d.frame, w);
    if (d.kind === "create") {
      let tail = p;
      if (shift) {
        const angle = (snap(degrees(d.head, p)) * Math.PI) / 180;
        const length = Math.hypot(p.x - d.head.x, p.y - d.head.y);
        tail = { x: d.head.x + Math.cos(angle) * length, y: d.head.y + Math.sin(angle) * length };
      }
      d.tail = tail;
      return setDrawn({ frame: d.frame, head: d.head, tail });
    }
    if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) * zoom() < 3) return;
    d.moved = true;
    const changes = rigChanges(ed, d.frame, d.rig, pose(d, p, shift), d.follow);
    if (!d.animate) return ed.preview(changes);
    const shown = new Map(view.shown());
    for (const [id, change] of changes) shown.set(id, { ...shown.get(id), ...change });
    ed.setPose(shown);
  };

  const up = (w: Point, shift: boolean) => {
    const d = drag;
    drag = null;
    setDrawn(null);
    if (!d) return;
    if (d.kind === "corner" || d.kind === "paint") {
      const n = ed.baseNode(d.id);
      const mesh = d.kind === "paint" ? d.mesh : d.moved ? movePoint(d.mesh, d.index, meshTarget()?.toBox(w) ?? { x: 0, y: 0 }) : null;
      if (!n || !mesh) return void ed.clearPreview([d.id]);
      return void ed.update(new Map([[d.id, { props: { ...n.props, mesh } }]]), d.kind === "paint" ? "Paint weights" : "Move mesh corner", "design-bone");
    }
    if (d.kind === "create") {
      if (Math.hypot(d.tail.x - d.head.x, d.tail.y - d.head.y) * zoom() < minLengthPx) return void ed.setBone(null);
      const { rig, id } = addBone(d.rig, d.parent, d.head, d.tail);
      ed.select([d.frame]);
      ed.update(rigChanges(ed, d.frame, d.rig, rig, null), "Add bone", "design-bone");
      return void ed.setBone({ frame: d.frame, id });
    }
    if (!d.moved) return;
    if (d.animate) {
      const posed = pose(d, toFrame(d.frame, w), shift).bones.find((b) => b.id === d.bone);
      const before = d.rig.bones.find((b) => b.id === d.bone);
      if (posed && before) view.keyBone(posed, before, d.kind === "move" ? ["x", "y"] : ["rotation"]);
      return ed.setPose(view.shown());
    }
    const name = d.rig.bones.find((b) => b.id === d.bone)?.name ?? "bone";
    const changes = rigChanges(ed, d.frame, d.rig, pose(d, toFrame(d.frame, w), shift), d.follow);
    ed.update(changes, `${d.kind === "move" ? "Move" : d.follow ? "Turn" : "Shape"} ${name}`, "design-bone");
  };

  const cancel = () => {
    const d = drag;
    drag = null;
    setDrawn(null);
    if (d?.kind === "corner" || d?.kind === "paint") ed.clearPreview([d.id]);
    else if (d?.kind !== "create" && d?.animate) ed.setPose(view.shown());
    else if (d && d.kind !== "create") ed.clearPreview([d.frame, ...(d.follow ?? []).map((f) => f.id)]);
  };

  return { down, move, up, cancel, drawn };
}

export type RigTool = ReturnType<typeof createRigTool>;

// The mesh being edited: its triangles, and its corners to drag or colored by the weight of the bone painted.
function MeshEditView(props: { editor: Editor; view: RigView; toScreen: (p: Point) => Point }) {
  const ed = props.editor;
  const edit = () => props.view.meshEdit();
  const node = () => (edit() ? ed.node(edit()!.id) : undefined);
  const corners = createMemo(() => {
    const n = node();
    const points = n && meshPoints(ed, n.id);
    if (!n || !points) return [];
    const world = ed.world(n.id);
    return Array.from({ length: points.length / 2 }, (_, k) => props.toScreen(apply(world, { x: points[k * 2], y: points[k * 2 + 1] })));
  });
  const lines = createMemo(() => {
    const mesh = node()?.props.mesh;
    const c = corners();
    if (!mesh || !c.length) return "";
    const seen = new Set<string>();
    let d = "";
    for (let i = 0; i < mesh.triangles.length; i += 3)
      for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
        const [p, q] = [mesh.triangles[i + a], mesh.triangles[i + b]];
        const key = p < q ? `${p}-${q}` : `${q}-${p}`;
        if (seen.has(key)) continue;
        seen.add(key);
        d += `M${c[p].x} ${c[p].y}L${c[q].x} ${c[q].y}`;
      }
    return d;
  });
  const weights = createMemo(() => {
    const mesh = node()?.props.mesh;
    const bone = edit()?.bone;
    return mesh && bone && edit()?.mode === "weights" ? weightsOf(mesh, bone) : null;
  });
  return (
    <g class="design-mesh-edit" classList={{ weights: edit()?.mode === "weights" }}>
      <path class="wire" d={lines()} />
      <Index each={corners()}>
        {(c, k) => (
          <circle class="corner" cx={c().x} cy={c().y} r={edit()?.mode === "weights" ? 3.5 : 4} data-mesh-corner={k}
            style={weights() ? { "fill-opacity": String(0.08 + weights()![k] * 0.92) } : undefined} />
        )}
      </Index>
    </g>
  );
}

// The shapes drawn to split a picture by, and the one being drawn.
function SplitView(props: { editor: Editor; view: RigView; toScreen: (p: Point) => Point }) {
  const ed = props.editor;
  const d = () => props.view.split();
  const at = (p: Point) => {
    const n = d() ? ed.node(d()!.id) : undefined;
    return n ? props.toScreen(apply(ed.world(n.id), p)) : p;
  };
  const line = (points: Point[]) => points.map((p) => { const s = at(p); return `${s.x},${s.y}`; }).join(" ");
  return (
    <g class="design-split">
      <For each={d()?.shapes ?? []}>{(shape) => <polygon class="shape" points={line(shape)} />}</For>
      <polyline class="drawing" points={line(d()?.drawing ?? [])} />
      <Index each={d()?.drawing ?? []}>
        {(p, i) => <circle classList={{ corner: true, first: i === 0 }} cx={at(p()).x} cy={at(p()).y} r={i === 0 ? 5 : 3.5} />}
      </Index>
    </g>
  );
}

export default function RigOverlay(props: { editor: Editor; tool: RigTool; view: RigView; toScreen: (p: Point) => Point }) {
  const ed = props.editor;
  const screen = (frame: number, p: Point) => props.toScreen(apply(ed.world(frame), p));

  // Rigs show while setting bones up, or while their frame or a layer in it is selected.
  const rigFrames = createMemo(() => ed.live.value.filter((n) => n.kind === "frame").map((n) => n.id)
    .filter((id) => ed.node(id)?.props.rig?.bones.length));
  const shown = () => {
    const selected = ed.selected();
    return rigFrames().filter((id) => ed.isShown(id) && (ed.tool() === "bone" || selected.some((s) => s === id || ed.ancestors(s).includes(id))));
  };
  const interactive = () => ed.tool() === "move" || ed.tool() === "bone" || !!props.view.meshEdit() || !!props.view.split();

  return (
    <svg class="design-rig" classList={{ interactive: interactive() }} aria-hidden="true">
      <For each={shown()}>
        {(frame) => {
          const rig = () => ed.node(frame)?.props.rig ?? emptyRig();
          const worlds = createMemo(() => boneWorlds(rig()));
          return (
            <For each={rig().bones}>
              {(bone) => {
                const world = () => worlds().get(bone.id);
                const shape = () => {
                  const w = world();
                  if (!w) return null;
                  const head = screen(frame, w.origin);
                  const tail = screen(frame, tailOf(w, bone.length));
                  const length = Math.hypot(tail.x - head.x, tail.y - head.y);
                  const [dx, dy] = length ? [(tail.x - head.x) / length, (tail.y - head.y) / length] : [1, 0];
                  const width = Math.min(length * 0.12, 7);
                  const at = { x: head.x + dx * length * 0.18, y: head.y + dy * length * 0.18 };
                  const points = [head, { x: at.x - dy * width, y: at.y + dx * width }, tail, { x: at.x + dy * width, y: at.y - dx * width }];
                  return { head, tail, points: points.map((p) => `${p.x},${p.y}`).join(" ") };
                };
                const picked = () => (ed.bone()?.frame === frame && ed.bone()?.id === bone.id)
                  || (props.view.meshEdit()?.mode === "weights" && props.view.meshEdit()?.bone === bone.id);
                const key = `${frame}:${bone.id}`;
                return (
                  <Show when={shape()}>
                    {(s) => (
                      <g class="design-bone" classList={{ picked: picked() }}>
                        <title>{bone.name}</title>
                        <polygon points={s().points} data-bone={key} data-part="body" />
                        <circle class="head" cx={s().head.x} cy={s().head.y} r={4} data-bone={key} data-part="head" />
                        <circle class="tail" cx={s().tail.x} cy={s().tail.y} r={3} data-bone={key} data-part="tail" />
                      </g>
                    )}
                  </Show>
                );
              }}
            </For>
          );
        }}
      </For>
      <Show when={props.view.split()}>
        <SplitView editor={ed} view={props.view} toScreen={props.toScreen} />
      </Show>
      <Show when={props.view.meshEdit()}>
        <MeshEditView editor={ed} view={props.view} toScreen={props.toScreen} />
      </Show>
      <Show when={props.tool.drawn()}>
        {(d) => {
          const head = () => screen(d().frame, d().head);
          const tail = () => screen(d().frame, d().tail);
          return <line class="design-bone-new" x1={head().x} y1={head().y} x2={tail().x} y2={tail().y} />;
        }}
      </Show>
    </svg>
  );
}
