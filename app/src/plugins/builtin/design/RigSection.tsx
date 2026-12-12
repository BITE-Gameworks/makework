// The Properties panel's rig parts: the picked bone, a rigged frame, and which bone selected layers follow.
import { Show, createEffect, createSignal, on } from "solid-js";
import { Icon } from "../../../theme/icons";
import Select from "../../../ui/Select";
import type { Editor } from "./editor";
import { NumberField, Section } from "./fields";
import { boneDescendants, reparentBone, withBone, type Bone, type Rig } from "./rig";
import type { Change } from "./model";
import type { RigView } from "./rigView";
import { cutIntoParts, meshLayer, splitImage, unmeshLayer } from "./rigParts";
import StatePicker, { setStates, showState } from "./StatePicker";
import { attachToBone, attachToNearest, deleteBone, followers, rigChanges, rigFrameOf, setRig } from "./rigActions";

const noBone = "";

const boneOptions = (rig: Rig, skip: string[] = []) => [
  { value: noBone, label: "None" },
  ...rig.bones.filter((b) => !skip.includes(b.id)).map((b) => ({ value: b.id, label: b.name })),
];

export default function RigSection(props: { editor: Editor; view: RigView }) {
  const ed = props.editor;
  const [cells, setCells] = createSignal(12);
  const [busy, setBusy] = createSignal<string | null>(null);
  const [fill, setFill] = createSignal<"none" | "colors" | "ai">("none");
  const [outlines, setOutlines] = createSignal(true);
  const [fillPrompt, setFillPrompt] = createSignal("");
  const run = (action: () => Promise<unknown>) => ed.run(async () => {
    setBusy((b) => b ?? "Working...");
    try {
      await action();
    } finally {
      setBusy(null);
    }
  });

  const picked = () => {
    const b = ed.bone();
    const rig = b ? ed.node(b.frame)?.props.rig : undefined;
    const bone = rig?.bones.find((x) => x.id === b!.id);
    return b && rig && bone ? { frame: b.frame, rig, bone } : undefined;
  };
  const selected = () => ed.topSelected();
  const rigged = () => {
    const ids = selected();
    const n = ids.length === 1 ? ed.node(ids[0]) : undefined;
    return n?.props.rig && !ed.bone() ? n : undefined;
  };
  // One picture selected, which can be split into parts.
  const splittable = () => {
    const ids = selected();
    const n = ids.length === 1 && !ed.bone() ? ed.baseNode(ids[0]) : undefined;
    return n?.kind === "image" && n.url && !n.props.mesh ? n : undefined;
  };
  // Selected layers inside one rigged frame, which can go on its bones.
  const parts = () => {
    const ids = selected().filter((id) => !ed.node(id)?.props.rig);
    if (ids.length === 0 || ids.length !== selected().length) return undefined;
    const frames = new Set(ids.map((id) => rigFrameOf(ed, id)));
    const [frame] = frames;
    return frames.size === 1 && frame != null ? { frame, ids, rig: ed.node(frame)!.props.rig! } : undefined;
  };

  return (
    <>
      <Show when={picked()}>
        {(p) => (
          <Show when={props.view.frame() !== p().frame} fallback={
            <Section title={p().bone.name}>
              <p class="design-hint">Animating: drag the bone to key it, or stop animating to change its setup.</p>
            </Section>
          }>
            <BoneFields editor={ed} frame={p().frame} rig={p().rig} bone={p().bone} />
          </Show>
        )}
      </Show>
      <Show when={rigged()}>
        {(n) => (
          <Section title="Rig" actions={
            <button class="icon-button" title="Remove the rig" aria-label="Remove the rig" onClick={() => {
              const changes = new Map<number, Change>([[n().id, { props: { ...n().props, rig: null } }]]);
              for (const f of followers(ed, n().id)) changes.set(f.id, { props: { ...ed.baseNode(f.id)!.props, bone: null } });
              ed.update(changes, "Remove rig", "delete");
            }}>
              <Icon name="remove" />
            </button>
          }>
            <p class="design-hint">{n().props.rig!.bones.length} bones, {followers(ed, n().id).length} layers on them. Click a bone to edit it.</p>
            <div class="design-button-row">
              <button class="mw-button mw-box" disabled={!n().props.rig!.bones.length}
                onClick={() => attachToNearest(ed, ed.children(n().id).filter((id) => ed.node(id)!.props.bone === null))}>
                Put loose layers on their nearest bones
              </button>
            </div>
          </Section>
        )}
      </Show>
      <Show when={parts()}>
        {(p) => {
          const common = () => {
            const bones = new Set(p().ids.map((id) => ed.node(id)!.props.bone ?? noBone));
            return bones.size === 1 ? [...bones][0] : null;
          };
          const image = () => (p().ids.length === 1 && ed.baseNode(p().ids[0])?.kind === "image" ? ed.baseNode(p().ids[0]) : undefined);
          const group = () => (p().ids.length === 1 && ed.baseNode(p().ids[0])?.kind === "group" ? ed.baseNode(p().ids[0]) : undefined);
          return (
            <>
            <Show when={group()}>
              {(g) => (
                <Section title="States">
                  <label class="design-check" title="Its layers are states, such as mouth shapes: one shows at a time, and animations and parameters switch between them">
                    <input type="checkbox" checked={g().props.states} disabled={!ed.canEdit()} onChange={(e) => setStates(ed, g().id, e.currentTarget.checked)} />
                    Show one layer at a time
                  </label>
                  <Show when={g().props.states}>
                    <div class="design-select-row" title="The state shown when no animation or parameter switches it">
                      <span class="design-field-label">Shows</span>
                      <StatePicker ed={ed} group={g().id} title="State shown" disabled={!ed.canEdit()} onPick={(s) => showState(ed, g().id, s)} />
                    </div>
                  </Show>
                </Section>
              )}
            </Show>
            <Section title="Bone">
              <Show when={image()?.props.mesh} fallback={<>
              <div class="design-select-row" title="The bone these layers move with">
                <span class="design-field-label">Follows</span>
                <Select<string> class="design-grow" label="Bone it follows" placeholder="Mixed" value={common()}
                  options={boneOptions(p().rig)} onChange={(bone) => attachToBone(ed, p().ids, bone || null)} />
                <button class="icon-button" title="Put on the nearest bone" aria-label="Put on the nearest bone"
                  disabled={!p().rig.bones.length} onClick={() => attachToNearest(ed, p().ids)}>
                  <Icon name="design-bone" />
                </button>
              </div>
              </>}>
                {(mesh) => <p class="design-hint">Bends with {mesh().bones.map((b) => p().rig.bones.find((x) => x.id === b)?.name ?? "a bone").join(", ")}: {mesh().points.length / 2} points, {mesh().triangles.length / 3} triangles.</p>}
              </Show>
              <Show when={image()}>
                {(n) => (
                  <>
                    <div class="design-paint">
                      <NumberField label="Cells" title="Mesh cells across the picture's longer side: more bend more smoothly" min={2} max={48} decimals={0}
                        value={cells()} onCommit={(v) => setCells(Math.round(v))} />
                      <button class="mw-button mw-box design-grow" disabled={busy() !== null}
                        title="Split the picture into triangles that bend with the bones near it (its bone and the ones next to it)"
                        onClick={() => void run(() => meshLayer(ed, n().id, cells()))}>
                        {n().props.mesh ? "Remake mesh" : "Make mesh"}
                      </button>
                      <Show when={n().props.mesh}>
                        <button class="icon-button" title="Remove mesh" aria-label="Remove mesh" onClick={() => unmeshLayer(ed, n().id)}><Icon name="remove" /></button>
                      </Show>
                    </div>
                    <Show when={n().props.mesh}>
                      {(mesh) => {
                        const edit = () => (props.view.meshEdit()?.id === n().id ? props.view.meshEdit() : null);
                        const start = (mode: "points" | "weights") => props.view.setMeshEdit(edit()?.mode === mode ? null
                          : { id: n().id, mode, bone: edit()?.bone ?? mesh().bones[0] ?? null, radius: edit()?.radius ?? 40, amount: edit()?.amount ?? 0.2 });
                        return (
                          <>
                            <div class="design-button-row">
                              <button class="mw-button mw-box" classList={{ on: edit()?.mode === "points" }} aria-pressed={edit()?.mode === "points"}
                                title="Drag the mesh's corners over the picture; Ctrl-click adds one, Alt-click removes one" onClick={() => start("points")}>Move corners</button>
                              <button class="mw-button mw-box" classList={{ on: edit()?.mode === "weights" }} aria-pressed={edit()?.mode === "weights"}
                                title="Paint how much the corners follow a bone; Alt takes away" onClick={() => start("weights")}>Paint weights</button>
                            </div>
                            <Show when={edit()?.mode === "points"}>
                              <p class="design-hint">Drag corners to move them. Ctrl-click in the mesh adds a corner; Alt-click a corner removes it.</p>
                            </Show>
                            <Show when={edit()?.mode === "weights" && edit()}>
                              {(e) => (
                                <>
                                  <div class="design-select-row">
                                    <span class="design-field-label">Bone</span>
                                    <Select<string> class="design-grow" label="Bone to paint" value={e().bone ?? noBone}
                                      options={boneOptions(p().rig).filter((o) => o.value !== noBone)}
                                      onChange={(bone) => props.view.setMeshEdit({ ...e(), bone: bone || null })} />
                                  </div>
                                  <div class="design-paint">
                                    <NumberField label="Size" title="Brush size in screen pixels" min={4} max={400} decimals={0}
                                      value={e().radius} onCommit={(v) => props.view.setMeshEdit({ ...e(), radius: v })} />
                                    <NumberField label="Strength" title="How much each dab adds" min={0.01} max={1} decimals={2}
                                      value={e().amount} onCommit={(v) => props.view.setMeshEdit({ ...e(), amount: v })} />
                                  </div>
                                  <p class="design-hint">Click a bone to paint it. Brighter corners follow it more; Alt-drag takes away.</p>
                                </>
                              )}
                            </Show>
                          </>
                        );
                      }}
                    </Show>
                    <div class="design-button-row">
                      <button class="mw-button mw-box" disabled={busy() !== null}
                        title="Cut the picture into one layer for each bone over it (by Segment Anything, or else by following its colors), and put each on its bone"
                        onClick={() => void run(() => cutIntoParts(ed, n().id, setBusy, fill() === "ai" ? { prompt: fillPrompt().trim() || n().name } : fill() === "colors" ? "colors" : null, { outlines: outlines() }))}>
                        {busy() ?? "Cut into parts by bone"}
                      </button>
                    </div>
                    <label class="design-check" title="Dark outlines go with the smaller part they ring (an arm's outline with the arm)">
                      <input type="checkbox" checked={outlines()} onChange={(e) => setOutlines(e.currentTarget.checked)} />
                      Keep outlines with their parts
                    </label>
                    <div class="design-select-row" title="What goes where a part was behind others, so no gap shows when they turn">
                      <span class="design-field-label">Hidden</span>
                      <Select<"none" | "colors" | "ai"> class="design-grow" label="Hidden areas" value={fill()} onChange={setFill} options={[
                        { value: "none", label: "Leave empty" },
                        { value: "colors", label: "Spread the part's colors" },
                        ...(ed.ai?.on("image") ? [{ value: "ai" as const, label: "Paint what is behind", detail: "AI" }] : []),
                      ]} />
                    </div>
                    <Show when={fill() === "ai"}>
                      <input class="mw-input mw-box" placeholder={`What it shows (${n().name})`} aria-label="What the picture shows"
                        value={fillPrompt()} onInput={(e) => setFillPrompt(e.currentTarget.value)} />
                    </Show>
                  </>
                )}
              </Show>
            </Section>
            </>
          );
        }}
      </Show>
      <Show when={splittable()}>
        {(n) => {
          const d = () => (props.view.split()?.id === n().id ? props.view.split() : null);
          return (
            <Section title="Split">
              <div class="design-button-row">
                <button class="mw-button mw-box" disabled={busy() !== null || !ed.canEdit()}
                  title="Make a layer of each separate opaque area of the picture" onClick={() => void run(() => splitImage(ed, n().id, null))}>
                  Split into islands
                </button>
                <button class="mw-button mw-box" classList={{ on: !!d() }} aria-pressed={!!d()} disabled={!ed.canEdit()}
                  title="Draw shapes over the picture to cut it along" onClick={() => props.view.setSplit(d() ? null : { id: n().id, shapes: [], drawing: [] })}>
                  Draw shapes
                </button>
              </div>
              <Show when={d()}>
                {(draw) => (
                  <>
                    <p class="design-hint">Click around a part to draw it; click the first corner to close. {draw().shapes.length} shape{draw().shapes.length === 1 ? "" : "s"} drawn.</p>
                    <div class="design-button-row">
                      <button class="mw-button mw-box" disabled={draw().drawing.length < 3} onClick={() => props.view.finishShape()}>Close shape</button>
                      <button class="mw-button mw-box" disabled={!draw().shapes.length && !draw().drawing.length}
                        onClick={() => props.view.setSplit({ ...draw(), shapes: [], drawing: [] })}>Clear</button>
                      <button class="mw-button mw-box" disabled={busy() !== null || (!draw().shapes.length && draw().drawing.length < 3)}
                        title="Make a layer of each shape, and one of what they leave"
                        onClick={() => {
                          const shapes = draw().drawing.length >= 3 ? [...draw().shapes, draw().drawing] : draw().shapes;
                          props.view.setSplit(null);
                          void run(() => splitImage(ed, n().id, shapes));
                        }}>Split</button>
                    </div>
                  </>
                )}
              </Show>
            </Section>
          );
        }}
      </Show>
    </>
  );
}

// The picked bone's place, turn and length, edited like the canvas does: with the Move tool its layers follow.
function BoneFields(props: { editor: Editor; frame: number; rig: Rig; bone: Bone }) {
  const ed = props.editor;
  const follow = () => ed.tool() !== "bone";
  const changed = (part: Partial<Bone>) =>
    rigChanges(ed, props.frame, props.rig, withBone(props.rig, props.bone.id, part), follow() ? followers(ed, props.frame) : null);
  const field = (key: "x" | "y" | "rotation" | "length", label: string) => ({
    onPreview: (v: number) => ed.preview(changed({ [key]: v })),
    onCommit: (v: number) => ed.update(changed({ [key]: v }), `${label} ${props.bone.name}`, "design-bone"),
  });
  const rename = (name: string) => {
    if (name.trim() && name !== props.bone.name) setRig(ed, props.frame, withBone(props.rig, props.bone.id, { name: name.trim() }), "Rename bone", false);
  };
  let name!: HTMLInputElement;
  createEffect(on(ed.boneRename, () => {
    name.focus();
    name.select();
  }, { defer: true }));
  return (
    <Section title="Bone" actions={
      <button class="icon-button" title="Delete bone" aria-label="Delete bone" onClick={() => deleteBone(ed, props.frame, props.bone.id)}>
        <Icon name="delete" />
      </button>
    }>
      <input ref={name} class="design-field-input design-wide" aria-label="Bone name" value={props.bone.name} spellcheck={false}
        onChange={(e) => rename(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
      <div class="design-grid">
        <NumberField label="X" title="Head X, from its parent bone's head along it (or the frame's left)" value={props.bone.x} {...field("x", "Move")} />
        <NumberField label="Y" title="Head Y, across its parent bone (or from the frame's top)" value={props.bone.y} {...field("y", "Move")} />
        <NumberField label={<Icon name="rotate" size={12} />} title="Turn, from its parent bone (degrees)" suffix="°" value={props.bone.rotation} {...field("rotation", "Turn")} />
        <NumberField label="L" title="Length" min={0} value={props.bone.length} {...field("length", "Lengthen")} />
      </div>
      <div class="design-select-row" title="The bone this one hangs from and turns with">
        <span class="design-field-label">Parent</span>
        <Select<string> class="design-grow" label="Parent bone" value={props.bone.parent ?? noBone}
          options={boneOptions(props.rig, [props.bone.id, ...boneDescendants(props.rig, props.bone.id)])}
          onChange={(parent) => {
            const rig = reparentBone(props.rig, props.bone.id, parent || null);
            if (rig) setRig(ed, props.frame, rig, "Change parent bone", false);
          }} />
      </div>
      <p class="design-hint">Right-click the bone to subdivide, extend, connect, merge or mirror it.</p>
    </Section>
  );
}
