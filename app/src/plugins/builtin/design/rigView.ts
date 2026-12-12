// Animating a rig in the editor: which rigged frame shows a pose, the animation and moment shown, the parameters'
// sliders and playback. The pose is shown over the saved layers (editor `setPose`) and never saved; posing bones
// while animating sets keys instead.
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { Editor } from "./editor";
import type { Change, Point } from "./model";
import {
  animationOf, newAnimation, newParam, playedAnimation, poseChanges, poseRig, shownState, withKey, withParamKey, withParamStates, withoutKeys,
  type PoseState,
} from "./pose";
import { newRigKey, type Bone, type BoneField, type LayerField, type Rig, type RigAnimation, type RigParam, type Track } from "./rig";

// What posing sets keys in: the animation at the moment shown, or a parameter at its slider's value.
export type KeyTarget = { kind: "animation" } | { kind: "param"; id: string };

const boneFields: BoneField[] = ["x", "y", "rotation"];

// Play mode: each rigged frame under `roots` plays its animation (playedAnimation) from when it shows, on a timer at
// the fastest frame rate among them.
export function playRigs(ed: Editor, roots: () => number[]) {
  const look = { node: ed.baseNode, children: ed.children, world: ed.baseWorld };
  const rigs = createMemo(() => {
    const out: { frame: number; animation: RigAnimation }[] = [];
    const walk = (id: number) => {
      const n = ed.baseNode(id);
      if (!n || !n.props.visible) return;
      const a = n.props.rig ? playedAnimation(n.props.rig) : undefined;
      if (a) out.push({ frame: id, animation: a });
      for (const child of ed.children(id)) walk(child);
    };
    for (const id of roots()) walk(id);
    return out;
  });
  const started = new Map<number, number>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const tick = () => {
    if (document.hidden) return;
    const now = performance.now();
    const changes = new Map<number, Change>();
    for (const { frame, animation: a } of rigs()) {
      if (!started.has(frame)) started.set(frame, now);
      const t = (now - started.get(frame)!) / 1000;
      const time = a.loop ? t % Math.max(1e-3, a.length) : Math.min(t, a.length);
      for (const [id, c] of poseChanges(look, frame, { animation: a.id, time, params: {} })) changes.set(id, { ...changes.get(id), ...c });
    }
    ed.setPose(changes);
  };
  createEffect(on(rigs, (list) => {
    clearInterval(timer);
    for (const frame of [...started.keys()]) if (!list.some((r) => r.frame === frame)) started.delete(frame);
    if (!list.length) return ed.setPose(new Map());
    tick();
    timer = setInterval(tick, 1000 / Math.min(60, Math.max(...list.map((r) => r.animation.fps))));
  }));
  onCleanup(() => {
    clearInterval(timer);
    ed.setPose(new Map());
  });
}

// Shapes drawn over a picture to split it by (rigParts splitImage), in its box units.
export interface SplitDraw {
  id: number;
  shapes: Point[][];
  drawing: Point[];
}

// Changing a mesh on the canvas: dragging its corners, or painting how much they follow `bone` (a brush `radius`
// screen pixels wide, adding `amount` a dab; Alt takes away).
export interface MeshEdit {
  id: number;
  mode: "points" | "weights";
  bone: string | null;
  radius: number;
  amount: number;
}

export function createRigView(ed: Editor) {
  const [frame, setFrame] = createSignal<number | null>(null);
  const [animationId, setAnimationId] = createSignal<string | null>(null);
  const [time, setTimeRaw] = createSignal(0);
  const [params, setParams] = createSignal<Record<string, number>>({});
  const [playing, setPlaying] = createSignal(false);
  const [target, setTarget] = createSignal<KeyTarget>({ kind: "animation" });
  const [meshEdit, setMeshEdit] = createSignal<MeshEdit | null>(null);
  const [split, setSplit] = createSignal<SplitDraw | null>(null);
  createEffect(() => {
    const d = split();
    if (d && (ed.selected().length !== 1 || ed.selected()[0] !== d.id || ed.baseNode(d.id)?.kind !== "image")) setSplit(null);
  });
  // The shape being drawn, closed when it has three corners or more.
  const finishShape = () => setSplit((d) => (d && d.drawing.length >= 3 ? { ...d, shapes: [...d.shapes, d.drawing], drawing: [] } : d));
  // Mesh editing ends when its layer isn't the one selection or the layer goes.
  createEffect(() => {
    const m = meshEdit();
    if (m && (ed.selected().length !== 1 || ed.selected()[0] !== m.id || !ed.baseNode(m.id)?.props.mesh)) setMeshEdit(null);
  });

  const look = { node: ed.baseNode, children: ed.children, world: ed.baseWorld };
  const rig = (): Rig | undefined => {
    const f = frame();
    return f === null ? undefined : ed.baseNode(f)?.props.rig ?? undefined;
  };
  const animations = () => rig()?.animations ?? [];
  const animation = (): RigAnimation | undefined => {
    const r = rig();
    return r ? animationOf(r, animationId()) ?? r.animations?.[0] : undefined;
  };
  const state = (): PoseState => ({ animation: animation()?.id ?? null, time: time(), params: params() });
  const shown = createMemo(() => {
    const f = frame();
    return f !== null && rig() ? poseChanges(look, f, state()) : new Map<number, Change>();
  });
  createEffect(() => ed.setPose(shown()));
  // A rig that went away, or lost its bones, stops animating.
  createEffect(() => {
    if (frame() !== null && !rig()?.bones.length) close();
  });
  onCleanup(() => ed.setPose(new Map()));

  const setTime = (t: number) => setTimeRaw(Math.max(0, Math.min(animation()?.length ?? 1, t)));

  // Plays on a timer at the animation's rate, not every screen frame; stops when the page is hidden.
  let timer: ReturnType<typeof setInterval> | undefined;
  createEffect(on([playing, () => animation()?.fps], ([on_, fps]) => {
    clearInterval(timer);
    if (!on_ || !fps) return;
    let last = performance.now();
    timer = setInterval(() => {
      if (document.hidden) return setPlaying(false);
      const a = animation();
      if (!a) return setPlaying(false);
      const now = performance.now();
      let t = time() + (now - last) / 1000;
      last = now;
      if (t > a.length) {
        if (!a.loop) {
          setTimeRaw(a.length);
          return setPlaying(false);
        }
        t %= a.length;
      }
      setTimeRaw(t);
    }, 1000 / fps);
  }));
  onCleanup(() => clearInterval(timer));

  const open = (id: number) => {
    setFrame(id);
    setTimeRaw(0);
    setPlaying(false);
    setParams({});
    setAnimationId(ed.baseNode(id)?.props.rig?.animations?.[0]?.id ?? null);
    setTarget({ kind: "animation" });
    ed.setTool("move");
  };
  function close() {
    setPlaying(false);
    setFrame(null);
  }

  // Saves the rig with a change to its animations or parameters, from the saved rig (never the pose shown).
  const saveRig = (label: string, change: (rig: Rig) => Rig, extra = new Map<number, Change>()) => {
    const f = frame();
    const n = f === null ? undefined : ed.baseNode(f);
    if (!n?.props.rig) return;
    ed.update(new Map([[n.id, { props: { ...n.props, rig: change(n.props.rig) } }], ...extra]), label, "design-bone");
  };
  const saveAnimation = (label: string, change: (a: RigAnimation) => RigAnimation, extra = new Map<number, Change>()) => {
    let a = animation();
    const created = !a;
    if (!a) a = newAnimation(rig() ?? { bones: [] });
    const next = change(a);
    saveRig(label, (r) => ({ ...r, animations: created ? [...(r.animations ?? []), next] : (r.animations ?? []).map((x) => (x.id === next.id ? next : x)) }), extra);
    if (created) setAnimationId(next.id);
  };
  const saveParam = (id: string, label: string, change: (p: RigParam) => RigParam, extra = new Map<number, Change>()) =>
    saveRig(label, (r) => ({ ...r, params: (r.params ?? []).map((p) => (p.id === id ? change(p) : p)) }), extra);

  // The keys naming these layers, giving a rigKey to those without one in the same change.
  const layerKeys = (ids: number[]) => {
    const extra = new Map<number, Change>();
    const keys = new Map<number, string>();
    for (const id of ids) {
      const n = ed.baseNode(id);
      if (!n) continue;
      const key = n.props.rigKey ?? newRigKey();
      keys.set(id, key);
      if (!n.props.rigKey) extra.set(id, { props: { ...n.props, rigKey: key } });
    }
    return { keys, extra };
  };

  // Keys a bone at its posed values: `posed` is the bone as it now shows, `before` as it showed before the drag.
  const keyBone = (posed: Bone, before: Bone, fields = boneFields) => {
    const t = target();
    const name = posed.name;
    if (t.kind === "animation") {
      const at = time();
      // Parameters add to what animations key, so a key holds the pose less what they add now.
      const r = rig()!;
      const state = { animation: animation()?.id ?? null, time: at, params: params() };
      const full = poseRig(r, state).rig.bones.find((b) => b.id === posed.id);
      const bare = poseRig(r, state, false).rig.bones.find((b) => b.id === posed.id);
      const added = (field: BoneField) => (full && bare ? full[field] - bare[field] : 0);
      return saveAnimation(`Key ${name}`, (a) => fields.reduce((x, field) => withKey(x, { kind: "bone", id: posed.id, field }, at, posed[field] - added(field)), a));
    }
    const param = rig()?.params?.find((p) => p.id === t.id);
    const saved = rig()?.bones.find((b) => b.id === posed.id);
    if (!param || !saved) return;
    const at = params()[param.id] ?? param.value;
    const current = (field: BoneField) => {
      const keys = param.keys.filter((k) => k.bones[posed.id]?.[field] !== undefined);
      if (!keys.length) return saved[field];
      const below = [...keys].reverse().find((k) => k.at <= at) ?? keys[0];
      const above = keys.find((k) => k.at >= at) ?? keys.at(-1)!;
      const [a, b] = [below.bones[posed.id]![field]!, above.bones[posed.id]![field]!];
      return above.at === below.at ? a : a + (b - a) * (at - below.at) / (above.at - below.at);
    };
    const values = Object.fromEntries(fields.map((f) => [f, current(f) + posed[f] - before[f]]));
    const rest = { [posed.id]: Object.fromEntries(fields.map((f) => [f, saved[f]])) };
    saveParam(param.id, `Key ${name} in ${param.name}`, (p) => withParamKey(p, at, { [posed.id]: values }, rest));
  };

  // Keys layers' looks: in the animation at the moment shown, or opacity in the parameter edited.
  const keyLayers = (ids: number[], field: LayerField, value: (id: number) => number) => {
    const t = target();
    if (t.kind === "animation") {
      const at = time();
      const { keys, extra } = layerKeys(ids);
      return saveAnimation(field === "visible" ? "Key visibility" : field === "state" ? "Key state" : "Key opacity",
        (a) => [...keys].reduce((x, [id, key]) => withKey(x, { kind: "layer", id: key, field }, at, value(id), field === "opacity" ? "smooth" : "step"), a), extra);
    }
    const param = rig()?.params?.find((p) => p.id === t.id);
    if (param && field === "state") {
      const at = params()[param.id] ?? param.value;
      const { keys, extra } = layerKeys(ids);
      const states = Object.fromEntries([...keys].map(([id, key]) => [key, value(id)]));
      const rest = Object.fromEntries([...keys].map(([id, key]) => [key, shownState({ node: (k) => ed.baseNode(k), children: (k) => ed.children(k) }, id)]));
      return saveParam(param.id, `Key state in ${param.name}`, (p) => withParamStates(p, at, states, rest), extra);
    }
    if (!param || field !== "opacity") return;
    const at = params()[param.id] ?? param.value;
    const { keys, extra } = layerKeys(ids);
    const layers = Object.fromEntries([...keys].map(([id, key]) => [key, value(id)]));
    const rest = Object.fromEntries([...keys].map(([id, key]) => [key, ed.baseNode(id)?.props.opacity ?? 1]));
    saveParam(param.id, `Key opacity in ${param.name}`, (p) => withParamKey(p, at, {}, {}, layers, rest), extra);
  };

  const keyParams = () => {
    const at = time();
    saveAnimation("Key parameters", (a) => (rig()?.params ?? []).reduce((x, p) =>
      withKey(x, { kind: "param", id: p.id }, at, params()[p.id] ?? p.value), a));
  };

  const deleteKeys = (match?: (track: Track) => boolean) => {
    const at = time();
    saveAnimation("Delete keys", (a) => withoutKeys(a, at, match));
  };

  return {
    meshEdit, setMeshEdit, split, setSplit, finishShape,
    frame, open, close, rig, animations, animation, setAnimationId, time, setTime, playing, setPlaying, params, setParams, target, setTarget,
    shown, saveRig, saveAnimation, saveParam, keyBone, keyLayers, keyParams, deleteKeys,
    addAnimation: () => {
      const a = newAnimation(rig() ?? { bones: [] });
      saveRig(`Add ${a.name}`, (r) => ({ ...r, animations: [...(r.animations ?? []), a] }));
      setAnimationId(a.id);
      setTimeRaw(0);
    },
    removeAnimation: (id: string) => saveRig("Delete animation", (r) => ({ ...r, animations: (r.animations ?? []).filter((a) => a.id !== id) })),
    addParam: () => {
      const p = newParam(rig() ?? { bones: [] });
      saveRig(`Add ${p.name}`, (r) => ({ ...r, params: [...(r.params ?? []), p] }));
      setTarget({ kind: "param", id: p.id });
    },
    removeParam: (id: string) => {
      if (target().kind === "param") setTarget({ kind: "animation" });
      saveRig("Delete parameter", (r) => ({ ...r, params: (r.params ?? []).filter((p) => p.id !== id) }));
    },
  };
}

export type RigView = ReturnType<typeof createRigView>;
