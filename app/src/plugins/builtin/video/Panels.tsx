// The panels beside the preview: the picked region and its look, its track, the timeline, export and generated clips.
import { For, Show, createEffect, createSignal, onCleanup, type JSX } from "solid-js";
import { Icon } from "../../../theme/icons";
import { Checkbox } from "../../../ui/Checkbox";
import Select from "../../../ui/Select";
import type { ChannelContext, ImageEffect } from "../../types";
import FontField from "../canvas/FontField";
import { makeCanvas } from "../canvas/makeCanvas";
import { ColorField, NumberField, Section } from "../design/fields";
import { FileButton } from "../generate/FileButton";
import { GenerateAudioSection, type AudioProject } from "../generate/GenerateAudio";
import { GenerateVideoSection, type VideoProject } from "../generate/GenerateVideo";
import { KeyButton } from "../media/EffectFields";
import EffectStack from "../media/EffectStack";
import { changedAlike, defaultValues, matchingEffect } from "../media/effectSettings";
import { settingKind } from "../media/image/effectStack";
import { eases, keyAt, movedKey, near, sample, valuesAt, withEaseAt } from "../media/keyframes";
import KeyMarks from "../media/KeyMarks";
import SurpriseMe from "../media/SurpriseMe";
import { pictureMixes } from "../media/surprise";
import { MasterPanel, RegionSound, TrackPanel, type MixStore } from "../media/MixPanels";
import { formatTime } from "../media/regions";
import Slider from "../media/Slider";
import { drawScope, type ScopeKind } from "../media/video/scopes";
import { paintBlends } from "../canvas/blends";
import type { VideoData } from "./data";
import { effectKeyState, keyState, toggleEffectKey, toggleKey, valueAt, withEffectValues, withValue } from "./editing";
import ExportPanel, { type ExportProps } from "./ExportPanel";
import type { LookEdit } from "./look";
import {
  keyTimes, localTime, plainLook, plainMask, regionBefore, timeOfLocal, transitions, withKeys,
  type Clip, type Look, type LookEffect, type Region, type Timeline, type Title, type Track, type TransitionType,
} from "./model";

export type PanelTab = "clip" | "look" | "track" | "timeline" | "export" | "generate";
const tabs: { id: PanelTab; label: string }[] = [
  { id: "clip", label: "Clip" }, { id: "look", label: "Look" }, { id: "track", label: "Track" }, { id: "timeline", label: "Mix" }, { id: "export", label: "Export" }, { id: "generate", label: "Generate" },
];

// Longer work on a clip, with its progress and a way to stop it.
export interface Work { label: string; share: number; stop(): void }

export interface PanelProps extends Pick<ExportProps, "sourceTarget" | "addFile"> {
  canEdit(): boolean;
  tab: PanelTab; onTab(tab: PanelTab): void;
  ctx: ChannelContext; video: VideoData; store: MixStore; edit: LookEdit;
  timeline: Timeline; track: Track | null; tracks: Track[]; regions: Region[]; clips: ReadonlyMap<number, Clip>;
  effects: ImageEffect[];
  range: { from: number; to: number } | null; end: number; cursor: number;
  masking: boolean; onMasking(on: boolean): void;
  work: Work | null;
  generating: VideoProject;
  generatingSound: AudioProject;
  onSeek(time: number): void; onError(e: unknown): void; onNotice(text: string): void;
  // Hears every picture the preview shows.
  watchPicture(watch: (canvas: HTMLCanvasElement) => void): () => void;
  split(): void; duplicate(): void; remove(): void;
  detachSound(): void; freeze(): void;
  trackMask(): void; steady(smoothness: number | null): void; followMask(): void;
  cutToCamera(index: number): void;
}

export default function VideoPanels(props: PanelProps) {
  const videos = () => !!props.ctx.ai?.video && props.ctx.ai.on("image");
  const sounds = () => !!props.ctx.ai?.audio && props.ctx.ai.on("audio");
  return (
    <div class="design-side-column media-panels">
      <nav class="settings-tabs design-tabs" aria-label="Panels">
        <For each={tabs.filter((t) => t.id !== "generate" || videos() || sounds())}>{(t) =>
          <button class="settings-tab" classList={{ active: props.tab === t.id }} aria-current={props.tab === t.id} onClick={() => props.onTab(t.id)}>{t.label}</button>
        }</For>
      </nav>
      <Show when={props.work}>{(work) =>
        <div class="video-work" role="status"><span class="mw-spinner" /><span>{work().label}, {Math.round(work().share * 100)}%</span>
          <button class="mw-button mw-box" onClick={() => work().stop()}>Stop</button></div>
      }</Show>
      <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "clip"}><ClipPanel {...props} /></div>
      <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "look"}><LookPanel {...props} /></div>
      <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "track"}>
        <TrackPanel store={props.store} track={props.track} tracks={props.tracks} canEdit={props.canEdit()} onError={props.onError} />
      </div>
      <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "timeline"}><TimelinePanel {...props} /></div>
      <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "export"}><ExportPanel {...props} canEdit={props.canEdit()} shown={props.tab === "export"} /></div>
      <Show when={videos() || sounds()}>
        <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "generate"}>
          <Show when={videos()}>
            <GenerateVideoSection ctx={props.ctx} project={props.generating} canEdit={props.canEdit()} shown={props.tab === "generate"} fail={props.onError} />
          </Show>
          <Show when={sounds()}>
            <GenerateAudioSection ctx={props.ctx} project={props.generatingSound} canEdit={props.canEdit()} shown={props.tab === "generate"} fail={props.onError} />
          </Show>
        </div>
      </Show>
    </div>
  );
}

// A setting of the look with a button that lets it change over time.
function Param(props: { edit: LookEdit; name: string; label: string; min: number; max: number; step?: number; scale?: number; suffix?: string; decimals?: number; curved?: boolean }) {
  const first = () => props.edit.regions()[0]!;
  const u = () => props.edit.localOf(first());
  const apply = (value: number) => (look: Look, at: number) => withValue(look, props.name, value, at);
  return (
    <div class="media-keyed">
      <Slider label={props.label} value={valueAt(first().look, props.name, u())} min={props.min} max={props.max} step={props.step} scale={props.scale} suffix={props.suffix} decimals={props.decimals}
        curved={props.curved} disabled={!props.edit.canEdit()} onPreview={(v) => props.edit.show(apply(v))} onCancel={() => props.edit.cancel()} onCommit={(v) => props.edit.set(apply(v), props.label)} />
      <KeyButton label={props.label} state={keyState(first().look, props.name, u())} disabled={!props.edit.canEdit()}
        onToggle={() => props.edit.set((look, at) => toggleKey(look, props.name, at), "Key")} />
    </div>
  );
}

function ClipPanel(props: PanelProps) {
  const one = () => (props.regions.length === 1 ? props.regions[0]! : null);
  const first = () => props.regions[0]!;
  const clip = () => props.clips.get(first().clipId);
  const isClip = () => first().kind === "clip";
  const hasPicture = () => first().kind !== "clip" || (!!clip() && clip()!.kind !== "audio");
  const hasSound = () => isClip() && !!clip()?.hasSound;
  const locked = () => !props.canEdit();
  const setLook = (values: Partial<Look>, label: string) => props.edit.set((look) => ({ ...look, ...values }), label);
  const setRegion = (values: Partial<Region>, label: string) => void props.video.setRegions([{ id: first().id, values }], label).catch(props.onError);
  const name = () => (first().kind === "title" ? "Title" : first().kind === "adjust" ? "Adjustment" : clip()?.name ?? "Missing clip");
  const [smoothness, setSmoothness] = createSignal(1);
  return (
    <Show when={props.regions.length} fallback={<p class="media-hint">Select a region on the timeline. Drag clips from the library onto a track to add them.</p>}>
      <Section title={one() ? name() : `${props.regions.length} regions`}>
        <Show when={one() && isClip() && clip()}>{(c) => <p class="media-hint">{[c().width && `${c().width}x${c().height}`, c().fps && `${Math.round(c().fps * 100) / 100} fps`, c().duration && formatTime(c().duration, false), c().hasSound && "sound"].filter(Boolean).join(" · ")}</p>}</Show>
        <div class="media-buttons">
          <button class="mw-button mw-box" disabled={locked()} onClick={props.split}><Icon name="flip-h" size={14} />Split</button>
          <button class="mw-button mw-box" disabled={locked()} onClick={props.duplicate}><Icon name="copy" size={14} />Duplicate</button>
          <button class="mw-button mw-box" disabled={locked()} onClick={props.remove}><Icon name="delete" size={14} />Delete</button>
          <Show when={hasSound() && hasPicture()}><button class="mw-button mw-box" disabled={locked()} title="Put its sound on a track of its own" onClick={props.detachSound}>Detach sound</button></Show>
          <Show when={isClip() && hasPicture()}><button class="mw-button mw-box" disabled={locked()} title="Hold the frame at the cursor for two seconds (Shift+F)" onClick={props.freeze}>Hold frame</button></Show>
        </div>
      </Section>
      <Show when={one()?.kind === "title" && one()!.look.title}>{(title) => <TitleSection {...props} title={title()} />}</Show>
      <Show when={one() && clip()?.kind === "cameras" && clip()}>{(c) =>
        <Section title="Cameras">
          <div class="media-buttons">
            <For each={c().made.cameras}>{(camera, i) =>
              <button class="mw-button mw-box" classList={{ on: first().look.camera === i() }} disabled={locked()} title={`Cut to ${props.clips.get(camera.clipId)?.name ?? "this camera"} at the cursor (${i() + 1})`}
                onClick={() => props.cutToCamera(i())}>{i() + 1}. {props.clips.get(camera.clipId)?.name ?? "Missing"}</button>
            }</For>
          </div>
          <p class="media-hint">Play and press 1 to 9 to cut between them. The sound is the first camera's.</p>
        </Section>
      }</Show>
      <Show when={one()} keyed>{(r) =>
        <Section title="Position">
          <div class="media-fields">
            <NumberField label="Start" title="Start on the timeline (seconds)" value={r.start} min={0} decimals={3} step={0.01} suffix=" s" onCommit={(start) => setRegion({ start }, "Move")} />
            <NumberField label="Length" title="Length on the timeline (seconds)" value={r.length} min={0.01} decimals={3} step={0.01} suffix=" s" onCommit={(length) => setRegion({ length }, "Trim")} />
            <Show when={r.kind === "clip" && clip()?.kind !== "image"}>
              <NumberField label="Offset" title="Where in the clip the region starts (seconds)" value={r.offset} min={0} decimals={3} step={0.01} suffix=" s" onCommit={(offset) => setRegion({ offset }, "Slip")} />
            </Show>
          </div>
        </Section>
      }</Show>
      <Show when={hasPicture() && first().kind !== "adjust"}>
        <Section title="Placement">
          <Param edit={props.edit} name="x" label="X" min={-props.timeline.width} max={props.timeline.width} step={1} decimals={0} />
          <Param edit={props.edit} name="y" label="Y" min={-props.timeline.height} max={props.timeline.height} step={1} decimals={0} />
          <Param edit={props.edit} name="scale" label="Scale" min={0.01} max={4} step={0.01} scale={100} decimals={0} suffix="%" curved />
          <Param edit={props.edit} name="angle" label="Rotation" min={-180} max={180} step={1} decimals={1} suffix="°" />
          <Show when={first().kind === "clip"}>
            <Select label="Fit" value={first().look.fit} disabled={locked()} onChange={(fit: Look["fit"]) => setLook({ fit }, "Fit")}
              options={[{ value: "fit", label: "Fit inside" }, { value: "fill", label: "Fill" }, { value: "none", label: "Own size" }]} />
          </Show>
          <div class="media-buttons">
            <button class="mw-button mw-box" classList={{ on: first().look.flipX }} disabled={locked()} onClick={() => setLook({ flipX: !first().look.flipX }, "Flip")}><Icon name="flip-h" size={14} />Flip</button>
            <button class="mw-button mw-box" classList={{ on: first().look.flipY }} disabled={locked()} onClick={() => setLook({ flipY: !first().look.flipY }, "Flip")}><Icon name="flip-v" size={14} />Flip</button>
            <button class="mw-button mw-box" disabled={locked()} onClick={() => {
              const { x, y, scale, angle, flipX, flipY, fit } = plainLook;
              props.edit.set((look) => ({ ...look, x, y, scale, angle, flipX, flipY, fit, keys: Object.fromEntries(Object.entries(look.keys).filter(([key]) => !["x", "y", "scale", "angle"].includes(key))) }), "Reset placement");
            }}><Icon name="undo" size={14} />Reset</button>
          </div>
        </Section>
        <Show when={first().kind === "clip"}>
          <Section title="Crop">
            <For each={[["cropLeft", "Left"], ["cropRight", "Right"], ["cropTop", "Top"], ["cropBottom", "Bottom"]] as const}>{([key, label]) =>
              <Param edit={props.edit} name={key} label={label} min={0} max={0.95} step={0.005} scale={100} decimals={1} suffix="%" />
            }</For>
          </Section>
        </Show>
      </Show>
      <Show when={hasPicture()}>
        <Section title="Blending">
          <Param edit={props.edit} name="opacity" label="Opacity" min={0} max={1} step={0.01} scale={100} decimals={0} suffix="%" />
          <Select label="Blend" value={first().look.blend} disabled={locked()} options={paintBlends.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1).replace("-", " ") }))} onChange={(blend) => setLook({ blend }, "Blend")}
            onTry={(blend) => (blend === null ? props.edit.cancel() : props.edit.show((look) => ({ ...look, blend })))} />
        </Section>
        <Show when={first().kind !== "adjust"}><TransitionSection {...props} /></Show>
      </Show>
      <RegionSound store={props.store} regions={props.regions} canEdit={props.canEdit()} silent={!hasSound()} fixedSpeed={!isClip() || clip()?.kind === "image"} onError={props.onError} />
      <Show when={isClip() && clip()?.kind !== "image"}>
        <Section title="Speed over time">
          <Param edit={props.edit} name="speed" label="Speed" min={0} max={8} step={0.01} curved suffix="x" />
          <Checkbox class="media-check" label="Backwards" checked={first().look.reverse} disabled={locked()} onChange={(reverse) => setLook({ reverse }, "Backwards")} />
          <p class="media-hint">Set keys to speed up and slow down along the clip. The region keeps its length.</p>
        </Section>
      </Show>
      <Show when={isClip() && clip()?.kind === "video"}>
        <Section title="Steady camera">
          <NumberField label="Smoothness" title="How long a movement has to last to be kept (seconds)" value={smoothness()} min={0.1} max={5} step={0.1} decimals={1} suffix=" s" onCommit={setSmoothness} />
          <div class="media-buttons">
            <button class="mw-button mw-box" disabled={locked() || !!props.work} onClick={() => props.steady(smoothness())}>{first().steady ? "Steady again" : "Steady"}</button>
            <Show when={first().steady}><button class="mw-button mw-box" disabled={locked()} onClick={() => props.steady(null)}>Remove</button></Show>
          </div>
        </Section>
      </Show>
      <Show when={one()}>{(r) => <KeysSection {...props} region={r()} />}</Show>
    </Show>
  );
}

function TransitionSection(props: PanelProps) {
  const first = () => props.regions[0]!;
  const locked = () => !props.canEdit();
  const now = () => first().look.transition;
  const changed = (type: string) => (look: Look): Look => ({ ...look, transition: type === "none" ? null : { type: type as TransitionType, length: look.transition?.length ?? 0.5 } });
  // A transition only shows in its middle, so the cursor goes there while one is tried.
  let cameFrom: number | null = null;
  const tryOne = (type: string | null) => {
    if (type === null) {
      props.edit.cancel();
      if (cameFrom !== null) props.onSeek(cameFrom);
      cameFrom = null;
      return;
    }
    cameFrom = props.cursor;
    props.onSeek(first().start + (now()?.length ?? 0.5) / 2);
    props.edit.show(changed(type));
  };
  const alone = () => !regionBefore(props.video.regionsOf(props.timeline.id), first());
  return (
    <Section title="Transition in">
      <Select label="Transition" value={now()?.type ?? "none"} disabled={locked()}
        options={[{ value: "none", label: "Cut" }, ...Object.entries(transitions).map(([value, label]) => ({ value, label }))]}
        onChange={(type) => props.edit.set(changed(type), "Transition")} onTry={tryOne} />
      <Show when={now()}>{(t) => <>
        <Slider label="Length" value={t().length} min={0.05} max={Math.max(0.1, Math.min(5, first().length))} step={0.01} suffix=" s" disabled={locked()}
          onPreview={(length) => props.edit.show((look) => ({ ...look, transition: look.transition && { ...look.transition, length } }))} onCancel={() => props.edit.cancel()}
          onCommit={(length) => props.edit.set((look) => ({ ...look, transition: look.transition && { ...look.transition, length } }), "Transition length")} />
        <Show when={alone()}><p class="media-hint">Nothing ends where this starts on its track, so it comes in from what is below.</p></Show>
      </>}</Show>
    </Section>
  );
}

function TitleSection(props: PanelProps & { title: Title }) {
  const locked = () => !props.canEdit();
  const change = (values: Partial<Title>) => (look: Look) => ({ ...look, title: look.title && { ...look.title, ...values } });
  const set = (values: Partial<Title>, label = "Title") => props.edit.set(change(values), label);
  const slide = (key: "outline" | "shadow" | "box" | "width" | "lineHeight", label: string, max: number, percent = true) =>
    <Slider label={label} value={props.title[key]} min={key === "width" ? 0.1 : key === "lineHeight" ? 0.6 : 0} max={max} step={0.01} scale={percent ? 100 : 1} decimals={percent ? 0 : 2} suffix={percent ? "%" : ""} disabled={locked()}
      onPreview={(v) => props.edit.show(change({ [key]: v }))} onCancel={() => props.edit.cancel()} onCommit={(v) => set({ [key]: v })} />;
  const color = (key: "color" | "outlineColor" | "boxColor") => <ColorField color={props.title[key]} onPreview={(v) => props.edit.show(change({ [key]: v }))} onCommit={(v) => set({ [key]: v })} />;
  return (
    <Section title="Text">
      <textarea class="mw-input mw-box media-wide" rows={3} aria-label="Text" value={props.title.text} disabled={locked()}
        onInput={(e) => props.edit.show(change({ text: e.currentTarget.value }))} onChange={(e) => set({ text: e.currentTarget.value })} />
      <FontField value={props.title.font} onCommit={(font) => set({ font })} />
      <div class="media-fields">
        <NumberField label="Size" title="Text size in the timeline's pixels" value={props.title.size} min={4} max={2000} decimals={0} onPreview={(size) => props.edit.show(change({ size }))} onCommit={(size) => set({ size })} />
        <NumberField label="Weight" title="100 (thin) to 900 (heavy)" value={props.title.weight} min={100} max={900} step={100} decimals={0} onCommit={(weight) => set({ weight })} />
      </div>
      {color("color")}
      <div class="media-buttons">
        <For each={["left", "center", "right"] as const}>{(align) =>
          <button class="mw-button mw-box" classList={{ on: props.title.align === align }} aria-pressed={props.title.align === align} disabled={locked()} onClick={() => set({ align })}>{align[0]!.toUpperCase() + align.slice(1)}</button>
        }</For>
        <button class="mw-button mw-box" classList={{ on: props.title.italic }} aria-pressed={props.title.italic} disabled={locked()} onClick={() => set({ italic: !props.title.italic })}>Italic</button>
      </div>
      {slide("width", "Wrap at", 1)}
      {slide("lineHeight", "Line height", 3, false)}
      {slide("outline", "Outline", 0.5)}
      <Show when={props.title.outline > 0}>{color("outlineColor")}</Show>
      {slide("shadow", "Shadow", 1)}
      {slide("box", "Box", 1)}
      <Show when={props.title.box > 0}>{color("boxColor")}</Show>
      <Checkbox class="media-check" label="Subtitle" title="Goes into subtitle files" checked={props.title.caption} disabled={locked()} onChange={(caption) => set({ caption })} />
      <button class="mw-button mw-box media-wide" disabled={locked()} title="Move with a tracked mask on a clip under the cursor" onClick={props.followMask}>Follow a tracked mask</button>
    </Section>
  );
}

// Every key of a region on one lane: drag one to move all that are there, and set how it goes on.
function KeysSection(props: PanelProps & { region: Region }) {
  let lane!: HTMLDivElement;
  const r = () => props.region;
  const from = () => localTime(r(), r().start);
  const times = () => keyTimes(r().look);
  const u = () => props.edit.localOf(r());
  const here = () => times().some((t) => near(t, u()));
  const marks = () => times().map((t) => ({ t: t - from(), v: 0, ease: "smooth" as const }));
  const seek = (t: number) => props.onSeek(Math.max(0, timeOfLocal(r(), t + from())));
  const easing = () => [...Object.values(r().look.keys), ...r().look.effects.flatMap((e) => Object.values(e.keys ?? {}))].map((keys) => keyAt(keys, u())).find(Boolean)?.ease;
  const step = (by: number) => {
    const next = by > 0 ? times().find((t) => t > u() + 1e-3) : times().findLast((t) => t < u() - 1e-3);
    if (next !== undefined) seek(next - from());
  };
  return (
    <Show when={times().length}>
      <Section title="Keys">
        <div class="video-keys" ref={lane}>
          <KeyMarks keys={marks()} length={r().length} time={u() - from()} canEdit={props.canEdit()} title={(k) => `Keys at ${formatTime(timeOfLocal(r(), k.t + from()))}`}
            timeAt={(x) => { const box = lane.getBoundingClientRect(); const frame = 1 / props.timeline.fps; return Math.round(Math.min(1, Math.max(0, (x - box.left) / box.width)) * r().length / frame) * frame; }}
            onSeek={seek} onMove={(a, b) => props.edit.set((look) => withKeys(look, (keys) => movedKey(keys, a + from(), b + from())), "Move keys")} />
        </div>
        <div class="media-buttons">
          <button class="icon-button" title="Key before" aria-label="Key before" onClick={() => step(-1)}><Icon name="back" /></button>
          <button class="icon-button" title="Next key" aria-label="Next key" onClick={() => step(1)}><Icon name="forward" /></button>
          <Show when={here()}>
            <Select label="How it goes on to the next key" value={easing()} options={eases} disabled={!props.canEdit()} onChange={(ease) => props.edit.set((look, at) => withKeys(look, (keys) => withEaseAt(keys, at, ease)), "Easing")} />
            <button class="mw-button mw-box" disabled={!props.canEdit()} onClick={() => props.edit.set((look, at) => withKeys(look, (keys) => keys.filter((k) => !near(k.t, at))), "Remove keys")}>Remove</button>
          </Show>
        </div>
      </Section>
    </Show>
  );
}

const scopes: { value: ScopeKind; label: string }[] = [
  { value: "waveform", label: "Waveform" }, { value: "parade", label: "Red, green, blue" }, { value: "vectorscope", label: "Vectorscope" }, { value: "histogram", label: "Histogram" },
];
const scopeSize = { w: 300, h: 150 };

function Scope(props: PanelProps) {
  const [kind, setKind] = createSignal<ScopeKind>("waveform");
  let canvas!: HTMLCanvasElement;
  let latest: HTMLCanvasElement | null = null;
  const small = makeCanvas(240, 135);
  const show = () => {
    if (!latest || props.tab !== "look") return;
    const c = small.getContext("2d", { willReadFrequently: true })!;
    c.drawImage(latest, 0, 0, small.width, small.height);
    const out = canvas.getContext("2d")!;
    const picture = out.createImageData(scopeSize.w, scopeSize.h);
    drawScope(kind(), c.getImageData(0, 0, small.width, small.height), picture);
    out.putImageData(picture, 0, 0);
  };
  onCleanup(props.watchPicture((picture) => { latest = picture; show(); }));
  createEffect(() => { kind(); if (props.tab === "look") show(); });
  return (
    <Section title="Scope">
      <Select label="Scope" value={kind()} options={scopes} onChange={setKind} />
      <canvas ref={canvas} class="video-scope" width={scopeSize.w} height={scopeSize.h} />
    </Section>
  );
}

function LookPanel(props: PanelProps) {
  const first = () => props.regions[0]!;
  const picks = () => props.regions.length > 0 && (first().kind !== "clip" || props.clips.get(first().clipId)?.kind !== "audio");
  const locked = () => !props.canEdit();
  const u = () => props.edit.localOf(first());
  const kindOf = (type: string) => { const effect = props.effects.find((e) => e.label === type); return effect && settingKind(effect); };
  const effects = () => first().look.effects;
  // What the stack hands back holds the settings shown now: the ones that change over time go into their keys.
  const merged = (after: LookEffect[]) => {
    const [before, now] = [effects(), u()];
    return (look: Look, at: number): Look => ({ ...look, effects: withKeyed(look, changedAlike(look.effects, before, after, (e) => valuesAt(e.values, e.keys, now), (e) => valuesAt(e.values, e.keys, at)), at) });
  };
  const withKeyed = (look: Look, list: LookEffect[], at: number) => list.map((e) => { const old = look.effects.find((x) => x === e || (x.type === e.type && x.keys === e.keys)); return old && old.values !== e.values ? withEffectValues(e, e.values, at) : e; });
  const adding = (effects: LookEffect[]) => (look: Look): Look => ({ ...look, effects: [...look.effects, ...structuredClone(effects)] });
  const fresh = (type: string): LookEffect[] => [{ type, on: true, values: defaultValues(kindOf(type)!.parameters) }];
  const loadLut = async (file: File) => {
    const { parseCube } = await import("../media/image/lut");
    parseCube(await file.text());
    await props.ctx.files!.upload(file, async ({ url, name }) => props.edit.set((look) => ({ ...look, lut: { url, name: name.replace(/\.cube$/i, ""), amount: 1 } }), "Color table"));
  };
  const amount = (v: number) => (look: Look) => ({ ...look, lut: look.lut && { ...look.lut, amount: v } });
  return <>
    <Show when={picks()} fallback={<p class="media-hint">Select a region with a picture to change its look. An adjustment changes everything on the tracks below it.</p>}>
      <Section title="Effects and color">
        <Select label="Add effect" placeholder="Add effect" value={null} search disabled={locked()} onChange={(type: string) => props.edit.set(adding(fresh(type)), "Add effect")}
          onTry={(type) => (type === null ? props.edit.cancel() : props.edit.show(adding(fresh(type))))}
          options={props.effects.map((e) => ({ value: e.label, label: e.label, detail: e.category }))} />
        <SurpriseMe effects={effects()} mixes={pictureMixes} kindOf={kindOf} disabled={locked()} onKeep={(mix) => props.edit.set(adding(mix.effects), `Surprise: ${mix.name}`)}
          onTry={(mix) => (mix ? props.edit.show(adding(mix.effects)) : props.edit.cancel())} />
        <Show when={!effects().length}><p class="media-hint">Start with Color grade for exposure, contrast and color, or Color to alpha to key out a green screen.</p></Show>
        <EffectStack effects={effects()} kindOf={kindOf} disabled={locked()} valuesOf={(e) => valuesAt(e.values, e.keys, u())}
          onChange={(list, label) => props.edit.set(merged(list), label)} onPreview={(list) => props.edit.show(merged(list))} onCancel={() => props.edit.cancel()}
          keyed={(i) => ({
            state: (key) => (effects()[i] ? effectKeyState(effects()[i]!, key, u()) : "none"),
            toggle: (key) => { const shown = effects(); props.edit.set((look, at) => ({ ...look, effects: look.effects.map((e, j) => {
              if (j !== matchingEffect(look.effects, shown, i)) return e;
              const now = sample(e.keys?.[key] ?? [], at) ?? e.values[key] ?? kindOf(e.type)?.parameters?.find((p) => p.key === key)?.default ?? 0;
              return toggleEffectKey(e, key, at, now);
            }) }), "Key"); },
          })} />
      </Section>
      <Section title="Color table (LUT)">
        <div class="media-buttons">
          <Show when={props.canEdit()}><FileButton accept=".cube" label="Pick a .cube color table" onFile={(file) => void loadLut(file).catch(props.onError)} /></Show>
          <Show when={first().look.lut}>{(lut) => <><span class="media-hint">{lut().name}</span>
            <button class="icon-button" title="Remove the color table" aria-label="Remove the color table" disabled={locked()} onClick={() => props.edit.set((look) => ({ ...look, lut: null }), "Remove color table")}><Icon name="close" size={14} /></button></>}</Show>
        </div>
        <Show when={first().look.lut}>{(lut) => <Slider label="Amount" value={lut().amount} min={0} max={1} step={0.01} scale={100} decimals={0} suffix="%" disabled={locked()}
          onPreview={(v) => props.edit.show(amount(v))} onCancel={() => props.edit.cancel()} onCommit={(v) => props.edit.set(amount(v), "Color table")} />}</Show>
      </Section>
      <MaskSection {...props} />
    </Show>
    <Scope {...props} />
  </>;
}

function MaskSection(props: PanelProps) {
  const first = () => props.regions[0]!;
  const locked = () => !props.canEdit();
  const mask = () => first().look.mask;
  const set = (values: Partial<NonNullable<Look["mask"]>>) => props.edit.set((look) => ({ ...look, mask: look.mask && { ...look.mask, ...values } }), "Mask");
  const remove = () => {
    props.onMasking(false);
    props.edit.set((look) => ({ ...look, mask: null, keys: Object.fromEntries(Object.entries(look.keys).filter(([key]) => !key.startsWith("mask."))) }), "Remove mask");
  };
  const trackable = () => props.regions.length === 1 && first().kind === "clip" && props.clips.get(first().clipId)?.kind === "video";
  return (
    <Section title="Mask">
      <Show when={mask()} fallback={
        <button class="mw-button mw-box media-wide" disabled={locked()} title="Show only a part of the picture" onClick={() => { props.edit.set((look) => ({ ...look, mask: { ...plainMask } }), "Add mask"); props.onMasking(true); }}>
          <Icon name="add" size={14} />Add a mask</button>
      }>{(m) => <>
        <div class="media-buttons">
          <button class="mw-button mw-box" classList={{ on: props.masking }} aria-pressed={props.masking} title="Move and size it on the picture" onClick={() => props.onMasking(!props.masking)}>Edit on the picture</button>
          <button class="mw-button mw-box" classList={{ on: m().shape === "ellipse" }} disabled={locked()} onClick={() => set({ shape: m().shape === "ellipse" ? "rect" : "ellipse" })}>{m().shape === "ellipse" ? "Round" : "Square"}</button>
          <button class="mw-button mw-box" classList={{ on: m().invert }} aria-pressed={m().invert} disabled={locked()} onClick={() => set({ invert: !m().invert })}>Invert</button>
          <button class="mw-button mw-box" disabled={locked()} onClick={remove}>Remove</button>
        </div>
        <Param edit={props.edit} name="mask.x" label="X" min={0} max={1} step={0.001} scale={100} decimals={1} suffix="%" />
        <Param edit={props.edit} name="mask.y" label="Y" min={0} max={1} step={0.001} scale={100} decimals={1} suffix="%" />
        <Param edit={props.edit} name="mask.w" label="Width" min={0.01} max={2} step={0.001} scale={100} decimals={1} suffix="%" />
        <Param edit={props.edit} name="mask.h" label="Height" min={0.01} max={2} step={0.001} scale={100} decimals={1} suffix="%" />
        <Param edit={props.edit} name="mask.angle" label="Rotation" min={-180} max={180} step={1} decimals={0} suffix="°" />
        <Param edit={props.edit} name="mask.feather" label="Feather" min={0} max={1} step={0.01} scale={100} decimals={0} suffix="%" />
        <Show when={trackable()}>
          <button class="mw-button mw-box media-wide" disabled={locked() || !!props.work} title="Keep the mask on what it covers, from the cursor to the region's end" onClick={props.trackMask}>Track from the cursor</button>
        </Show>
      </>}</Show>
    </Section>
  );
}

const shapes = [
  { label: "Wide, 1080p", w: 1920, h: 1080 }, { label: "Wide, 4K", w: 3840, h: 2160 }, { label: "Wide, 720p", w: 1280, h: 720 },
  { label: "Tall, 1080p", w: 1080, h: 1920 }, { label: "Square", w: 1080, h: 1080 }, { label: "Cinema", w: 2560, h: 1080 }, { label: "Classic (4:3)", w: 1440, h: 1080 },
];
const rates = [24, 25, 30, 50, 60];

function TimelinePanel(props: PanelProps): JSX.Element {
  const locked = () => !props.canEdit();
  const set = (values: Partial<Timeline>, label: string) => void props.video.setTimeline(props.timeline.id, values, label).catch(props.onError);
  return <>
    <Section title="Picture">
      <Select label="Shape" placeholder={`${props.timeline.width}x${props.timeline.height}`} disabled={locked()} value={shapes.findIndex((s) => s.w === props.timeline.width && s.h === props.timeline.height)}
        options={shapes.map((s, value) => ({ value, label: s.label, detail: `${s.w}x${s.h}` }))} onChange={(i) => set({ width: shapes[i]!.w, height: shapes[i]!.h }, "Picture size")} />
      <div class="media-fields">
        <NumberField label="Width" title="Width in pixels" value={props.timeline.width} min={16} max={7680} decimals={0} onCommit={(width) => set({ width: Math.round(width / 2) * 2 }, "Picture size")} />
        <NumberField label="Height" title="Height in pixels" value={props.timeline.height} min={16} max={7680} decimals={0} onCommit={(height) => set({ height: Math.round(height / 2) * 2 }, "Picture size")} />
      </div>
      <Select label="Frames a second" placeholder={`${props.timeline.fps} fps`} disabled={locked()} value={props.timeline.fps} options={rates.map((value) => ({ value, label: `${value} fps` }))} onChange={(fps) => set({ fps }, "Frame rate")} />
      <ColorField color={props.timeline.background} onPreview={(background) => props.video.previewTimeline(props.timeline.id, { background })} onCommit={(background) => set({ background }, "Background")} />
    </Section>
    <MasterPanel store={props.store} timeline={props.timeline} canEdit={props.canEdit()} onError={props.onError} />
  </>;
}
