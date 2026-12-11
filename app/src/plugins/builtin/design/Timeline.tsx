// The rig's timeline under the canvas: animations with their keys, and parameters with their sliders.
import { For, Index, Show, createMemo, createSignal } from "solid-js";
import { Icon } from "../../../theme/icons";
import type { MenuEntry } from "../../../ui/contextMenu";
import Select from "../../../ui/Select";
import type { Editor } from "./editor";
import { NumberField } from "./fields";
import type { Ease, RigAnimation, Track } from "./rig";
import type { RigView } from "./rigView";
import { playedAnimation, rigLayers } from "./pose";
import StatePicker from "./StatePicker";

const eases: { value: Ease; label: string }[] = [
  { value: "smooth", label: "Smooth" }, { value: "linear", label: "Linear" }, { value: "step", label: "Step" },
];
const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
const seconds = (t: number) => `${t.toFixed(2)} s`;

export default function Timeline(props: { editor: Editor; view: RigView; exportMenu: () => MenuEntry[]; openMenu: (e: MouseEvent, entries: MenuEntry[]) => void }) {
  const ed = props.editor;
  const v = props.view;
  const [tab, setTab] = createSignal<"animation" | "params">("animation");
  const can = () => ed.canEdit();
  const frame = () => v.frame()!;
  const boneName = (id: string) => v.rig()?.bones.find((b) => b.id === id)?.name ?? "Bone";
  const trackLabel = (t: Track) => t.kind === "bone" ? `${boneName(t.id)} ${t.field === "rotation" ? "turn" : t.field}`
    : t.kind === "layer" ? `${ed.baseNode(keyed().get(t.id))?.name ?? "Layer"} ${t.field}` : v.rig()?.params?.find((p) => p.id === t.id)?.name ?? "Parameter";
  const picked = () => (ed.bone()?.frame === v.frame() ? ed.bone()!.id : null);
  // Layers selected inside the animated frame, whose looks can be keyed.
  const layers = createMemo(() => ed.topSelected().filter((id) => id !== v.frame() && ed.ancestors(id).includes(v.frame()!)));
  const keyed = createMemo(() => rigLayers({ node: ed.baseNode, children: ed.children }, frame()));
  const pickedTrack = (t: Track) => (t.kind === "bone" && t.id === picked()) || (t.kind === "layer" && layers().includes(keyed().get(t.id) ?? -1));
  const keysHere = () => (v.animation()?.tracks ?? []).filter((t) => t.keys.some((k) => near(k.t, v.time())));
  const easeHere = () => {
    const list = keysHere().flatMap((t) => t.keys.filter((k) => near(k.t, v.time())).map((k) => k.ease));
    return list.length && list.every((e) => e === list[0]) ? list[0] : null;
  };
  const setEase = (ease: Ease) => v.saveAnimation("Change easing", (a) => ({
    ...a, tracks: a.tracks.map((t) => ({ ...t, keys: t.keys.map((k) => (near(k.t, v.time()) ? { ...k, ease } : k)) })),
  }));
  const editAnimation = (label: string, part: Partial<RigAnimation>) => v.saveAnimation(label, (a) => ({ ...a, ...part }));

  let lanes!: HTMLDivElement;
  const timeAt = (clientX: number) => {
    const r = lanes.getBoundingClientRect();
    const length = v.animation()?.length ?? 1;
    return Math.max(0, Math.min(length, ((clientX - r.left) / Math.max(1, r.width)) * length));
  };
  const snap = (t: number) => {
    const fps = v.animation()?.fps ?? 12;
    return Math.round(t * fps) / fps;
  };
  const scrub = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    v.setPlaying(false);
    v.setTime(snap(timeAt(e.clientX)));
    const move = (m: PointerEvent) => v.setTime(snap(timeAt(m.clientX)));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  // Dragging a key moves it in time; a click goes to it.
  const dragKey = (e: PointerEvent, track: number, from: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    v.setPlaying(false);
    v.setTime(from);
    let to = from;
    const move = (m: PointerEvent) => {
      to = snap(timeAt(m.clientX));
      el.style.left = `${(to / (v.animation()?.length ?? 1)) * 100}%`;
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      if (near(to, from) || !can()) return void (el.style.left = `${(from / (v.animation()?.length ?? 1)) * 100}%`);
      v.saveAnimation("Move key", (a) => ({
        ...a, tracks: a.tracks.map((t, i) => (i !== track ? t : {
          ...t, keys: [...t.keys.filter((k) => !near(k.t, to)).map((k) => (near(k.t, from) ? { ...k, t: to } : k))].sort((x, y) => x.t - y.t),
        })),
      }));
      v.setTime(to);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const shownLook = (id: number) => ed.node(id)?.props;
  const stateGroup = () => (layers().length === 1 && ed.node(layers()[0])?.props.states ? layers()[0] : undefined);

  return (
    <section class="design-timeline mw-fade-in" aria-label="Timeline" onPointerDown={(e) => e.stopPropagation()}>
      <div class="design-timeline-bar">
        <div class="view-tools mw-box" role="tablist">
          <button class="design-timeline-tab" classList={{ on: tab() === "animation" }} role="tab" aria-selected={tab() === "animation"}
            onClick={() => { setTab("animation"); v.setTarget({ kind: "animation" }); }}>Animation</button>
          <button class="design-timeline-tab" classList={{ on: tab() === "params" }} role="tab" aria-selected={tab() === "params"}
            onClick={() => setTab("params")}>Parameters</button>
        </div>
        <Show when={tab() === "animation"}>
          <div class="view-tools mw-box">
            <Select<string> label="Animation" placeholder="No animation yet" value={v.animation()?.id ?? null}
              options={v.animations().map((a) => ({ value: a.id, label: a.name }))} onChange={(id) => { v.setAnimationId(id); v.setTime(0); }} />
            <button class="icon-button" title="New animation" aria-label="New animation" disabled={!can()} onClick={v.addAnimation}><Icon name="add" /></button>
            <Show when={v.animation()}>
              {(a) => <>
                <input class="design-field-input design-timeline-name" aria-label="Animation name" value={a().name} disabled={!can()} spellcheck={false}
                  onChange={(e) => e.currentTarget.value.trim() && editAnimation("Rename animation", { name: e.currentTarget.value.trim() })}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
                <button class="icon-button" title="Delete animation" aria-label="Delete animation" disabled={!can()}
                  onClick={() => v.removeAnimation(a().id)}><Icon name="delete" /></button>
              </>}
            </Show>
          </div>
          <div class="view-tools mw-box">
            <button class="icon-button" classList={{ on: v.playing() }} title={v.playing() ? "Pause" : "Play"} aria-label={v.playing() ? "Pause" : "Play"}
              disabled={!v.animation()} onClick={() => v.setPlaying(!v.playing())}>
              <Icon name={v.playing() ? "pause" : "play"} />
            </button>
            <span class="design-timeline-time">{seconds(v.time())}</span>
            <Show when={v.animation()}>
              {(a) => <>
                <NumberField label="Length" title="Length (seconds)" min={0.05} step={0.1} decimals={2} value={a().length}
                  onCommit={(length) => editAnimation("Change length", { length })} />
                <NumberField label="FPS" title="Frames a second, for exports and snapping" min={1} max={60} decimals={0} value={a().fps}
                  onCommit={(fps) => editAnimation("Change frame rate", { fps: Math.round(fps) })} />
                <button class="icon-button" classList={{ on: a().loop }} title="Loop" aria-label="Loop" aria-pressed={a().loop} disabled={!can()}
                  onClick={() => editAnimation(a().loop ? "Play once" : "Loop", { loop: !a().loop })}><Icon name="refresh" /></button>
                <button class="icon-button" classList={{ on: playedAnimation(v.rig())?.id === a().id }} disabled={!can()}
                  title="Plays in play mode" aria-label="Plays in play mode" aria-pressed={playedAnimation(v.rig())?.id === a().id}
                  onClick={() => {
                    const on = playedAnimation(v.rig())?.id === a().id;
                    v.saveRig(on ? "Play nothing in play mode" : `Play ${a().name} in play mode`, (r) => ({ ...r, autoplay: on ? null : a().id }));
                  }}><Icon name="design-animate" /></button>
              </>}
            </Show>
          </div>
          <div class="view-tools mw-box">
            <Show when={picked()}>
              {(bone) => (
                <button class="icon-button" title="Key the picked bone here" aria-label="Key bone" disabled={!can()} onClick={() => {
                  const b = v.rig()?.bones.find((x) => x.id === bone());
                  const shown = ed.node(v.frame())?.props.rig?.bones.find((x) => x.id === bone());
                  if (b && shown) v.keyBone(shown, shown);
                }}><Icon name="design-bone" /></button>
              )}
            </Show>
            <Show when={layers().length > 0}>
              <button class="icon-button" title="Show the selected layers from here" aria-label="Show from here" disabled={!can()}
                onClick={() => v.keyLayers(layers(), "visible", () => 1)}><Icon name="visible" /></button>
              <button class="icon-button" title="Hide the selected layers from here" aria-label="Hide from here" disabled={!can()}
                onClick={() => v.keyLayers(layers(), "visible", () => 0)}><Icon name="hidden" /></button>
              <NumberField label={<Icon name="design-opacity" size={12} />} title="Opacity of the selected layers here (keyed)" scale={100} decimals={0} min={0} max={1}
                value={shownLook(layers()[0])?.opacity ?? 1} onCommit={(o) => v.keyLayers(layers(), "opacity", () => o)} />
            </Show>
            <Show when={stateGroup()}>
              {(g) => <StatePicker ed={ed} group={g()} title="State from here (keyed)" disabled={!can()} onPick={(s) => v.keyLayers([g()], "state", () => s)} />}
            </Show>
            <Select<Ease> label="Easing of the keys here" placeholder="Easing" value={easeHere()} options={eases}
              disabled={!can() || keysHere().length === 0} onChange={setEase} />
            <button class="icon-button" title="Delete the keys here (the picked bone's or selected layers' only, when any)" aria-label="Delete keys"
              disabled={!can() || keysHere().length === 0}
              onClick={() => v.deleteKeys(picked() || layers().length ? pickedTrack : undefined)}><Icon name="remove" /></button>
          </div>
        </Show>
        <Show when={tab() === "params"}>
          <div class="view-tools mw-box">
            <button class="mw-button mw-box" disabled={!can()} onClick={v.addParam}>Add parameter</button>
            <button class="mw-button mw-box" disabled={!can() || !v.rig()?.params?.length} title="Keys every parameter's slider in the animation, at the moment shown"
              onClick={v.keyParams}>Key sliders in {v.animation()?.name ?? "a new animation"}</button>
          </div>
        </Show>
        <span class="design-spacer" />
        <div class="view-tools mw-box">
          <button class="icon-button" title="Export the animation" aria-label="Export the animation" disabled={!v.rig()}
            onClick={(e) => props.openMenu(e, props.exportMenu())}><Icon name="download" /></button>
          <button class="icon-button" title="Stop animating" aria-label="Stop animating" onClick={() => v.close()}><Icon name="close" /></button>
        </div>
      </div>

      <Show when={tab() === "animation"}>
        <div class="design-timeline-tracks mw-scroll-fade">
          <div class="design-timeline-row ruler">
            <span class="design-timeline-label">{picked() ? `Drag ${boneName(picked()!)} to key it` : "Drag a bone to key it"}</span>
            <div ref={lanes} class="design-timeline-lane" onPointerDown={scrub}>
              <Show when={v.animation()}>
                {(a) => (
                  <Index each={Array.from({ length: Math.floor(a().length * a().fps) + 1 })}>
                    {(_, i) => <span class="design-timeline-tick" classList={{ major: i % a().fps === 0 }} style={{ left: `${(i / a().fps / a().length) * 100}%` }} />}
                  </Index>
                )}
              </Show>
              <span class="design-timeline-head" style={{ left: `${(v.time() / (v.animation()?.length ?? 1)) * 100}%` }} />
            </div>
          </div>
          <For each={v.animation()?.tracks ?? []}>
            {(track, i) => (
              <div class="design-timeline-row" classList={{ picked: pickedTrack(track) }}>
                <span class="design-timeline-label" title={trackLabel(track)}>{trackLabel(track)}</span>
                <div class="design-timeline-lane" onPointerDown={scrub}>
                  <For each={track.keys}>
                    {(k) => (
                      <span class="design-timeline-key" classList={{ here: near(k.t, v.time()), step: k.ease === "step" }}
                        title={`${seconds(k.t)}: ${Math.round(k.v * 100) / 100}`}
                        style={{ left: `${(k.t / (v.animation()?.length ?? 1)) * 100}%` }}
                        onPointerDown={(e) => dragKey(e, i(), k.t)} />
                    )}
                  </For>
                  <span class="design-timeline-head" style={{ left: `${(v.time() / (v.animation()?.length ?? 1)) * 100}%` }} />
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={tab() === "params"}>
        <div class="design-timeline-tracks mw-scroll-fade">
          <Show when={v.rig()?.params?.length} fallback={
            <p class="design-hint">A parameter is a slider that blends poses: add one, set its slider, then drag bones to key them at that value.</p>
          }>
            <For each={v.rig()?.params ?? []}>
              {(p) => {
                const editing = () => v.target().kind === "param" && (v.target() as { id: string }).id === p.id;
                const value = () => v.params()[p.id] ?? p.value;
                return (
                  <div class="design-timeline-row param" classList={{ picked: editing() }}>
                    <label class="design-timeline-label design-check" title="Drag bones to key them in this parameter at its slider's value">
                      <input type="radio" name={`rig-param-${frame()}`} checked={editing()}
                        onChange={() => v.setTarget({ kind: "param", id: p.id })} />
                      <input class="design-field-input" aria-label="Parameter name" value={p.name} disabled={!can()} spellcheck={false}
                        onChange={(e) => e.currentTarget.value.trim() && v.saveParam(p.id, "Rename parameter", (x) => ({ ...x, name: e.currentTarget.value.trim() }))}
                        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
                    </label>
                    <div class="design-timeline-lane slider">
                      <input type="range" aria-label={p.name} min={p.min} max={p.max} step={(p.max - p.min) / 100} value={value()}
                        onInput={(e) => v.setParams({ ...v.params(), [p.id]: Number(e.currentTarget.value) })} />
                      <For each={p.keys}>
                        {(k) => <span class="design-timeline-key" title={`Key at ${k.at}`} style={{ left: `${((k.at - p.min) / (p.max - p.min)) * 100}%` }} />}
                      </For>
                    </div>
                    <NumberField label="=" title="Slider value" min={p.min} max={p.max} step={(p.max - p.min) / 20} value={value()}
                      onPreview={(x) => v.setParams({ ...v.params(), [p.id]: x })} onCommit={(x) => v.setParams({ ...v.params(), [p.id]: x })} />
                    <NumberField label="Min" title="Lowest value" value={p.min} onCommit={(min) => v.saveParam(p.id, "Change range", (x) => ({ ...x, min: Math.min(min, x.max - 1e-3) }))} />
                    <NumberField label="Max" title="Highest value" value={p.max} onCommit={(max) => v.saveParam(p.id, "Change range", (x) => ({ ...x, max: Math.max(max, x.min + 1e-3) }))} />
                    <Show when={editing() && layers().length > 0}>
                      <NumberField label={<Icon name="design-opacity" size={12} />} title="Opacity of the selected layers at this value (keyed)" scale={100} decimals={0}
                        min={0} max={1} value={shownLook(layers()[0])?.opacity ?? 1} onCommit={(o) => v.keyLayers(layers(), "opacity", () => o)} />
                    </Show>
                    <Show when={editing() && stateGroup()}>
                      {(g) => <StatePicker ed={ed} group={g()} title="State at this value (keyed)" disabled={!can()} onPick={(x) => v.keyLayers([g()], "state", () => x)} />}
                    </Show>
                    <button class="icon-button" title="Remove this value's key" aria-label="Remove key" disabled={!can() || !p.keys.some((k) => near(k.at, value()))}
                      onClick={() => v.saveParam(p.id, "Remove parameter key", (x) => ({ ...x, keys: x.keys.filter((k) => !near(k.at, value())) }))}>
                      <Icon name="remove" />
                    </button>
                    <button class="icon-button" title="Delete parameter" aria-label="Delete parameter" disabled={!can()} onClick={() => v.removeParam(p.id)}>
                      <Icon name="delete" />
                    </button>
                  </div>
                );
              }}
            </For>
          </Show>
        </div>
      </Show>
    </section>
  );
}
