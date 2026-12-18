// The panels beside a timeline: the selected region, its track, the master mix, Freesound and export.
import { Checkbox } from "../../../ui/Checkbox";
import { For, Show, createEffect, createSignal, on, type JSX } from "solid-js";
import StackList from "../../../ui/StackList";
import type { SoundResult } from "../../../core/userServer";
import { copyText } from "../../../core/clipboard";
import { Icon } from "../../../theme/icons";
import { rangeFill } from "../../../ui/range";
import { saveBlob } from "../../../ui/saveBlob";
import Select from "../../../ui/Select";
import type { ChannelContext } from "../../types";
import { NumberField, Section } from "../design/fields";
import type { Sound } from "./data";
import { effectGroups, effectKinds, encodeWav, isSampleEffect, isSampleEffectType, kindOf, newEffect, type Effect, type Param, type WavFormat } from "./effects";
import { exportRates, render, type Mix } from "./engine";
import { formatTime, isFreesoundPreview, nonCommercial, regionEnd, trackColors, type Clip, type Region, type Timeline, type Track } from "./model";
import type { Search } from "./SoundView";

export type PanelTab = "clip" | "track" | "mix" | "find";
const tabs: { id: PanelTab; label: string }[] = [
  { id: "clip", label: "Clip" }, { id: "track", label: "Track" }, { id: "mix", label: "Mix" }, { id: "find", label: "Find" },
];

const db = (gain: number) => 20 * Math.log10(Math.max(0.0001, gain));
const fromDb = (value: number) => (value <= -60 ? 0 : 10 ** (value / 20));

export default function SoundPanels(props: {
  tab: PanelTab;
  onTab(tab: PanelTab): void;
  ctx: ChannelContext;
  sound: Sound;
  timeline: Timeline;
  track: Track | null;
  regions: Region[];
  clips: Map<number, Clip>;
  mix: () => Mix;
  range: { from: number; to: number } | null;
  bufferFor(clipId: number): Promise<AudioBuffer>;
  search?: Search;
  addFound(r: SoundResult): Promise<number | null>;
  addAtCursor(clipId: number): Promise<void>;
  canEdit: boolean;
  onError(e: unknown): void;
  onNotice(text: string): void;
  split(): void;
  duplicate(): void;
  remove(): void;
}) {
  return (
    <div class="design-side-column sound-panels">
      <nav class="settings-tabs design-tabs" aria-label="Panels">
        <For each={tabs}>{(t) =>
          <button class="settings-tab" classList={{ active: props.tab === t.id }} aria-current={props.tab === t.id} onClick={() => props.onTab(t.id)}>{t.label}</button>
        }</For>
      </nav>
      <div class="sound-panel-tab mw-scroll-fade" hidden={props.tab !== "clip"}><ClipPanel {...props} /></div>
      <div class="sound-panel-tab mw-scroll-fade" hidden={props.tab !== "track"}><TrackPanel {...props} /></div>
      <div class="sound-panel-tab mw-scroll-fade" hidden={props.tab !== "mix"}><MixPanel {...props} /></div>
      <div class="sound-panel-tab mw-scroll-fade" hidden={props.tab !== "find"}><FindPanel {...props} /></div>
    </div>
  );
}

type Props = Parameters<typeof SoundPanels>[0];

// `onPreview` shows and plays each value while dragging; `onCommit` saves the final one, or `onCancel` ends an
// unchanged drag.
export function Slider(props: { label: string; value: number; min: number; max: number; step?: number; suffix?: string; decimals?: number;
  curved?: boolean; scale?: number; disabled?: boolean; onCommit(v: number): void; onPreview?(v: number): void; onCancel?(): void; title?: string }) {
  const [live, setLive] = createSignal<number | null>(null);
  let start: number | null = null;
  createEffect(on(() => props.value, () => { if (start === null) setLive(null); }, { defer: true }));
  const value = () => live() ?? props.value;
  const power = () => (props.curved ? 3 : 1);
  const span = () => props.max - props.min;
  const place = () => ((Math.min(props.max, Math.max(props.min, value())) - props.min) / span()) ** (1 / power());
  const at = (p: number) => {
    const v = props.min + p ** power() * span();
    const grain = props.step ?? 0.01;
    return Math.min(props.max, Math.max(props.min, Math.round(v / grain) * grain));
  };
  const input = (v: number) => {
    start ??= props.value;
    setLive(v);
    props.onPreview?.(v);
  };
  const commit = () => {
    const from = start;
    const v = live();
    start = null;
    if (from === null || v === null) return;
    if (v !== from) props.onCommit(v);
    else props.onCancel?.();
  };
  return (
    <label class="sound-slider" title={props.title ?? props.label}>
      <span>{props.label}</span>
      <input type="range" min={0} max={1} step={0.001} value={place()} disabled={props.disabled} style={rangeFill(place(), 0, 1)} aria-label={props.label}
        onInput={(e) => input(at(e.currentTarget.valueAsNumber))} onPointerUp={commit} onKeyUp={commit} onBlur={commit} />
      <NumberField label="" title={props.label} value={value()} min={props.min} max={props.max} step={props.step} scale={props.scale}
        decimals={props.decimals ?? 2} suffix={props.suffix} onPreview={input} onCommit={(v) => { input(v); commit(); }} />
    </label>
  );
}

const paramSlider = (q: Param, value: number, disabled: boolean, commit: (v: number) => void, preview: (v: number) => void, cancel: () => void) =>
  <Slider label={q.label} value={value} min={q.min} max={q.max} step={q.step ?? 1} curved={q.curved} disabled={disabled}
    scale={q.unit === "%" ? 100 : 1} suffix={q.unit === "%" ? "%" : q.unit ? " " + q.unit : ""} decimals={q.unit === "%" ? 0 : (q.step ?? 1) < 0.01 ? 3 : (q.step ?? 1) < 1 ? 2 : 0}
    onCommit={commit} onPreview={preview} onCancel={cancel} />;

// An effect chain, processed top to bottom, listed like layers with the selected effect's settings below.
// Sample effects change a region's decoded sound, so track and master chains (`live`) offer only the others.
export function EffectsChain(props: {
  effects: Effect[]; disabled: boolean; live?: boolean; onChange(effects: Effect[], label: string): void; onPreview(effects: Effect[]): void; onCancel(): void;
}) {
  const [selected, setSelected] = createSignal(0);
  const options = effectGroups.flatMap((g) => effectKinds.filter((k) => k.group === g && !(props.live && isSampleEffect(k)))
    .map((k) => ({ value: k.type, label: k.label, detail: g })));
  const current = () => props.effects[Math.min(selected(), props.effects.length - 1)];
  const index = () => props.effects.indexOf(current()!);
  const change = (i: number, e: Partial<Effect>, label: string) =>
    props.onChange(props.effects.map((x, j) => (j === i ? { ...x, ...e } : x)), label);
  const move = (from: number, to: number) => {
    const list = [...props.effects];
    list.splice(to, 0, ...list.splice(from, 1));
    props.onChange(list, "Reorder effects");
    if (selected() === from) setSelected(to);
  };
  return (
    <div class="sound-effects">
      <Select label="Add effect" placeholder="Add effect" value={null} options={options} search disabled={props.disabled}
        onChange={(type) => { props.onChange([...props.effects, newEffect(type)], "Add effect"); setSelected(props.effects.length); }} />
      <Show when={props.effects.length} fallback={<p class="sound-hint">No effects yet.</p>}>
        <p class="sound-hint">Effects run from top to bottom.</p>
        <StackList items={props.effects} selected={index()} disabled={props.disabled} visible={(e) => e.on}
          label={(e) => kindOf(e.type)!.label + (e.on ? "" : " (bypassed)") + (props.live && isSampleEffectType(e.type) ? " (regions only, off here)" : "")} onSelect={setSelected}
          onToggle={(i) => change(i, { on: !props.effects[i]!.on }, kindOf(props.effects[i]!.type)!.label)}
          onRemove={(i) => props.onChange(props.effects.filter((_, j) => j !== i), "Remove effect")} onMove={move} />
        <Show when={current()}>{(e) => {
          const kind = () => kindOf(e().type)!;
          return (
            <div class="sound-effect-params">
              <For each={kind().params}>{(q) => paramSlider(q, e().values[q.id] ?? q.value, props.disabled,
                (v) => change(index(), { values: { ...e().values, [q.id]: v } }, kind().label),
                (v) => props.onPreview(props.effects.map((x, j) => (j === index() ? { ...x, values: { ...x.values, [q.id]: v } } : x))),
                props.onCancel)}</For>
              <Show when={kind().params.length}>
                <button class="mw-button mw-box" disabled={props.disabled} onClick={() => change(index(), { values: newEffect(e().type).values }, "Reset effect")}><Icon name="undo" size={14} />Defaults</button>
              </Show>
            </div>
          );
        }}</Show>
      </Show>
    </div>
  );
}

function ClipPanel(props: Props) {
  const cancel = () => void props.sound.endPreview();
  const one = () => (props.regions.length === 1 ? props.regions[0]! : null);
  const set = (values: Partial<Region>, label: string) =>
    void props.sound.setRegions(props.regions.map((r) => ({ id: r.id, values })), label).catch(props.onError);
  const show = (values: Partial<Region>) => props.sound.previewRegions(props.regions.map((r) => ({ id: r.id, values })));
  // Speed keeps each region's source part, so its length changes with it.
  const speed = (rate: number) => props.regions.map((r) => ({ id: r.id, values: { rate, length: r.length * r.rate / rate } }));
  let speedFrom: { id: number; rate: number; length: number }[] = [];
  const disabled = () => !props.canEdit;
  async function bounce() {
    const r = one()!;
    const clip = props.clips.get(r.clipId);
    const buffer = await props.bufferFor(r.clipId);
    const solo: Mix = {
      timeline: { ...props.timeline, gain: 1, effects: [] },
      tracks: [{ id: -1, timelineId: r.timelineId, name: "", position: 0, gain: 1, pan: 0, mute: false, solo: false, mono: false, color: "", effects: [] }],
      regions: [{ ...r, trackId: -1, start: 0 }], buffers: new Map([[r.clipId, buffer]]),
    };
    const out = await render(solo, 0, r.length);
    const name = `${(clip?.name ?? "Sound").replace(/\.[^.]+$/, "")} edit.wav`;
    await props.sound.addClip(new File([encodeWav(out, 16)], name, { type: "audio/wav" }),
      { text: clip?.credit, author: clip?.author, license: clip?.license, source: clip?.source }, out.duration);
    props.onNotice(`Saved ${name} to the library`);
  }
  return (
    <Show when={props.regions.length} fallback={<p class="sound-hint">Select a region on the timeline. Drag sounds from the library onto a track to add them.</p>}>
      <Section title={one() ? props.clips.get(one()!.clipId)?.name ?? "Region" : `${props.regions.length} regions`}>
        <Show when={one() && props.mix().buffers.get(one()!.clipId)}>{(audio) =>
          <p class="sound-hint">Playback {audio().sampleRate / 1000} kHz · {audio().numberOfChannels === 1 ? "Mono" : audio().numberOfChannels + " channels"} · {one()!.effects.some((e) => e.on) ? "Processed region" : "Source audio"}</p>}
        </Show>
        <Show when={one() && props.clips.get(one()!.clipId)?.credit}><p class="sound-credit">{props.clips.get(one()!.clipId)!.credit}</p></Show>
        <div class="sound-buttons">
          <button class="mw-button mw-box" disabled={disabled()} onClick={props.split}><Icon name="flip-h" size={14} />Split</button>
          <button class="mw-button mw-box" disabled={disabled()} onClick={props.duplicate}><Icon name="copy" size={14} />Duplicate</button>
          <button class="mw-button mw-box" disabled={disabled()} onClick={props.remove}><Icon name="delete" size={14} />Delete</button>
        </div>
      </Section>
      <Show when={one()} keyed>{(r) =>
        <Section title="Position">
          <div class="sound-fields">
            <NumberField label="Start" title="Start on the timeline (seconds)" value={r.start} min={0} decimals={3} step={0.01} suffix=" s" onPreview={(start) => show({ start })} onCommit={(start) => set({ start }, "Move")} />
            <NumberField label="Length" title="Length on the timeline (seconds)" value={r.length} min={0.01} decimals={3} step={0.01} suffix=" s" onPreview={(length) => show({ length })} onCommit={(length) => set({ length }, "Trim")} />
            <NumberField label="Offset" title="Where in the sound the region starts (seconds)" value={r.offset} min={0} decimals={3} step={0.01} suffix=" s" onPreview={(offset) => show({ offset })} onCommit={(offset) => set({ offset }, "Slip")} />
          </div>
        </Section>
      }</Show>
      <Section title="Shape">
        <Slider label="Volume" value={db(props.regions[0]!.gain)} min={-60} max={12} step={0.5} suffix=" dB" decimals={1} disabled={disabled()}
          onPreview={(v) => show({ gain: fromDb(v) })} onCancel={cancel} onCommit={(v) => set({ gain: fromDb(v) }, "Region volume")} />
        <Slider label="Fade in" value={props.regions[0]!.fadeIn} min={0} max={Math.max(0.1, Math.min(...props.regions.map((r) => r.length)))} step={0.01} suffix=" s" disabled={disabled()}
          onPreview={(fadeIn) => show({ fadeIn })} onCancel={cancel} onCommit={(fadeIn) => set({ fadeIn }, "Fade in")} />
        <Slider label="Fade out" value={props.regions[0]!.fadeOut} min={0} max={Math.max(0.1, Math.min(...props.regions.map((r) => r.length)))} step={0.01} suffix=" s" disabled={disabled()}
          onPreview={(fadeOut) => show({ fadeOut })} onCancel={cancel} onCommit={(fadeOut) => set({ fadeOut }, "Fade out")} />
        <Slider label="Speed" title="Playback speed; pitch follows" value={props.regions[0]!.rate} min={0.25} max={4} step={0.01} curved suffix="x" disabled={disabled()}
          onPreview={(rate) => {
            if (!speedFrom.length) speedFrom = props.regions.map((r) => ({ id: r.id, rate: r.rate, length: r.length }));
            props.sound.previewRegions(speedFrom.map((r) => ({ id: r.id, values: { rate, length: r.length * r.rate / rate } })));
          }}
          onCancel={() => { speedFrom = []; cancel(); }}
          onCommit={(rate) => {
            const changes = speedFrom.length ? speedFrom.map((r) => ({ id: r.id, values: { rate, length: r.length * r.rate / rate } })) : speed(rate);
            speedFrom = [];
            void props.sound.setRegions(changes, "Speed").catch(props.onError);
          }} />
        <div class="sound-buttons">
          <For each={[-12, -5, -1, 1, 7, 12]}>{(semi) =>
            <button class="mw-button mw-box" disabled={disabled()} title={`Shift pitch ${semi > 0 ? "up" : "down"} ${Math.abs(semi)} semitones (changes speed)`}
              onClick={() => void props.sound.setRegions(props.regions.map((r) => { const rate = Math.min(4, Math.max(0.25, r.rate * 2 ** (semi / 12))); return { id: r.id, values: { rate, length: r.length * r.rate / rate } }; }), "Pitch").catch(props.onError)}>
              {semi > 0 ? "+" : ""}{semi}
            </button>
          }</For>
        </div>
      </Section>
      <Section title="Effects">
        <EffectsChain effects={props.regions[0]!.effects} disabled={disabled()} onChange={(effects, label) => set({ effects }, label)}
          onPreview={(effects) => show({ effects })} onCancel={cancel} />
      </Section>
      <Show when={one()}>
        <button class="mw-button mw-box sound-wide" disabled={disabled()} title="Render this region with its effects as a new sound in the library"
          onClick={() => void bounce().catch(props.onError)}><Icon name="download" size={14} />Save as new sound</button>
      </Show>
    </Show>
  );
}

function TrackPanel(props: Props) {
  return (
    <Show when={props.track} keyed fallback={<p class="sound-hint">Select a track by clicking its header or lane.</p>}>{(t) => {
      const set = (values: Partial<Track>, label: string) => void props.sound.setTrack(t.id, values, label).catch(props.onError);
      const show = (values: Partial<Track>) => props.sound.previewTrack(t.id, values);
      const cancel = () => void props.sound.endPreview();
      const tracks = () => props.mix().tracks;
      const index = () => tracks().findIndex((x) => x.id === t.id);
      const swap = (by: number) => {
        const other = tracks()[index() + by];
        if (!other) return;
        void props.sound.setTracks([{ id: t.id, values: { position: other.position } }, { id: other.id, values: { position: t.position } }], "Move track").catch(props.onError);
      };
      return <>
        <Section title="Track">
          <input class="mw-input mw-box sound-wide" value={t.name} aria-label="Track name" disabled={!props.canEdit}
            onChange={(e) => e.currentTarget.value.trim() && set({ name: e.currentTarget.value.trim() }, "Rename track")} />
          <div class="sound-colors">
            <For each={trackColors}>{(c) =>
              <button class="sound-color mw-box" classList={{ on: t.color === c }} style={{ background: c }} aria-label={c} disabled={!props.canEdit} onClick={() => set({ color: c }, "Track color")} />
            }</For>
          </div>
          <Slider label="Volume" value={db(t.gain)} min={-60} max={6} step={0.5} suffix=" dB" decimals={1} disabled={!props.canEdit}
            onPreview={(v) => show({ gain: fromDb(v) })} onCancel={cancel} onCommit={(v) => set({ gain: fromDb(v) }, "Track volume")} />
          <Slider label="Pan" value={t.pan} min={-1} max={1} step={0.01} scale={100} decimals={0} disabled={!props.canEdit}
            onPreview={(pan) => show({ pan })} onCancel={cancel} onCommit={(pan) => set({ pan }, "Pan")} />
          <div class="sound-buttons">
            <button class="mw-button mw-box" aria-pressed={t.mute} classList={{ on: t.mute }} disabled={!props.canEdit} onClick={() => set({ mute: !t.mute }, "Mute")}>Mute</button>
            <button class="mw-button mw-box" aria-pressed={t.solo} classList={{ on: t.solo }} disabled={!props.canEdit} onClick={() => set({ solo: !t.solo }, "Solo")}>Solo</button>
            <button class="mw-button mw-box" aria-pressed={t.mono} classList={{ on: t.mono }} disabled={!props.canEdit} title="Mix the track's channels down to one, then pan it"
              onClick={() => set({ mono: !t.mono }, t.mono ? "Stereo track" : "Mono track")}>Mono</button>
            <button class="icon-button" title="Move up" aria-label="Move track up" disabled={!props.canEdit || index() <= 0} onClick={() => swap(-1)}><Icon name="sort-up" /></button>
            <button class="icon-button" title="Move down" aria-label="Move track down" disabled={!props.canEdit || index() >= tracks().length - 1} onClick={() => swap(1)}><Icon name="sort-down" /></button>
          </div>
        </Section>
        <Section title="Track effects">
          <EffectsChain effects={t.effects} disabled={!props.canEdit} live onChange={(effects, label) => set({ effects }, label)}
            onPreview={(effects) => show({ effects })} onCancel={cancel} />
        </Section>
        <button class="mw-button mw-box sound-wide" title="This track alone as a stereo WAV, with its effects. More options are in Mix > Export."
          onClick={() => void render(props.mix(), 0, Math.max(0.1, ...props.mix().regions.filter((r) => r.trackId === t.id).map(regionEnd)), { only: t.id })
            .then((out) => saveBlob(encodeWav(out), `${props.timeline.name} - ${t.name}.wav`.replace(/[\\/:*?"<>|]+/g, "-"))).catch(props.onError)}>
          <Icon name="download" size={14} />Download track
        </button>
        <button class="mw-button mw-box sound-wide danger" disabled={!props.canEdit} onClick={() => void props.sound.deleteTrack(t.id).catch(props.onError)}><Icon name="delete" size={14} />Delete track</button>
      </>;
    }}</Show>
  );
}

function MixPanel(props: Props) {
  const set = (values: Partial<Timeline>, label: string) => void props.sound.setTimeline(props.timeline.id, values, label).catch(props.onError);
  const show = (values: Partial<Timeline>) => props.sound.previewTimeline(props.timeline.id, values);
  const cancel = () => void props.sound.endPreview();
  return <>
    <Section title="Master">
      <Slider label="Volume" value={db(props.timeline.gain)} min={-60} max={12} step={0.5} suffix=" dB" decimals={1} disabled={!props.canEdit}
        onPreview={(v) => show({ gain: fromDb(v) })} onCancel={cancel} onCommit={(v) => set({ gain: fromDb(v) }, "Master volume")} />
      <Slider label="Tempo" value={props.timeline.bpm} min={20} max={300} step={1} decimals={0} suffix=" bpm" disabled={!props.canEdit}
        onPreview={(bpm) => show({ bpm })} onCancel={cancel} onCommit={(bpm) => set({ bpm }, "Tempo")} />
    </Section>
    <Section title="Master effects">
      <EffectsChain effects={props.timeline.effects} disabled={!props.canEdit} live onChange={(effects, label) => set({ effects }, label)}
        onPreview={(effects) => show({ effects })} onCancel={cancel} />
    </Section>
    <ExportSections {...props} />
  </>;
}

function FindPanel(props: Props) {
  const [results, setResults] = createSignal<SoundResult[]>([]);
  const [term, setTerm] = createSignal("");
  const [page, setPage] = createSignal(0);
  const [more, setMore] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [audition, setAudition] = createSignal("");
  let query!: HTMLInputElement;
  const preview = (r: SoundResult) => r.previews["preview-hq-mp3"] ?? "";
  async function search(text: string, next = 1) {
    if (!props.search) throw new Error("Update MakeWork to search Freesound.");
    setBusy(true);
    try {
      const data = await props.search(text, next);
      const found = data.results.filter((r) => isFreesoundPreview(preview(r)));
      setResults(next === 1 ? found : [...results(), ...found]);
      setTerm(text);
      setPage(next);
      setMore(data.more);
      if (!found.length && next === 1) props.onNotice("No results with previews. Try another search.");
    } finally { setBusy(false); }
  }
  const add = async (r: SoundResult, place: boolean) => {
    setBusy(true);
    try {
      const id = await props.addFound(r);
      if (id !== null && place) await props.addAtCursor(id);
    } finally { setBusy(false); }
  };
  const run = (work: Promise<unknown>) => void work.catch(props.onError);
  return <>
    <form class="sound-search" onSubmit={(e) => { e.preventDefault(); if (query.value.trim()) run(search(query.value.trim())); }}>
      <input /* lint-allow: a form with its own Search button */ ref={query} type="search" class="mw-input mw-box" required maxLength={150} placeholder="Search Freesound" aria-label="Search Freesound" />
      <button class="icon-button" title="Search" aria-label="Search" disabled={busy()}><Icon name="search" /></button>
    </form>
    <Show when={!page()}>
      <div class="sound-buttons">
        <For each={["Footsteps", "Ambience", "Impact", "UI click", "Whoosh", "Explosion"]}>{(text) =>
          <button class="mw-button mw-box" disabled={busy()} onClick={() => { query.value = text; run(search(text)); }}>{text}</button>
        }</For>
      </div>
      <p class="sound-hint">Adds the MP3 preview to the library with its creator and license. Check the license before shipping it.</p>
    </Show>
    <div class="sound-results">
      <For each={results()}>{(r) =>
        <div class="sound-result mw-box">
          <div class="sound-result-head">
            <button class="icon-button" aria-label={audition() === preview(r) ? "Stop" : "Listen"} title={audition() === preview(r) ? "Stop" : "Listen"}
              onClick={() => setAudition(audition() === preview(r) ? "" : preview(r))}><Icon name={audition() === preview(r) ? "stop" : "play"} size={14} /></button>
            <span><strong>{r.name}</strong><small>{r.username} · {formatTime(r.duration, false)} · <a href={r.license.startsWith("https://") ? r.license : undefined} target="_blank" rel="noreferrer">
              {r.license.replace(/^https?:\/\/creativecommons.org\/(licenses\/|publicdomain\/)?/, "").replace(/\/$/, "")}</a></small></span>
          </div>
          <Show when={audition() === preview(r)}><audio class="sound-preview" controls autoplay src={preview(r)} onEnded={() => setAudition("")} onError={() => props.onNotice("Preview unavailable.")} /></Show>
          <div class="sound-buttons">
            <button class="mw-button mw-box" disabled={busy() || !props.canEdit} onClick={() => run(add(r, false))}><Icon name="add" size={14} />Library</button>
            <button class="mw-button mw-box" disabled={busy() || !props.canEdit} title="Add to the library and place at the cursor" onClick={() => run(add(r, true))}><Icon name="columns" size={14} />Timeline</button>
          </div>
        </div>
      }</For>
    </div>
    <Show when={more()}><button class="mw-button mw-box sound-wide" disabled={busy()} onClick={() => run(search(term(), page() + 1))}>More results</button></Show>
  </>;
}

function ExportSections(props: Props) {
  const [format, setFormat] = createSignal<WavFormat>(16);
  const [which, setWhich] = createSignal<"all" | "range">("all");
  const [tail, setTail] = createSignal(true);
  const [mono, setMono] = createSignal(false);
  const [rate, setRate] = createSignal<number>(exportRates[0]);
  // "mix", "stems", or one track's id.
  const [tracks, setTracks] = createSignal<string>("mix");
  const [busy, setBusy] = createSignal("");
  const span = () => {
    const r = props.range;
    if (which() === "range" && r) return r;
    return { from: 0, to: Math.max(0.1, ...props.mix().regions.map(regionEnd)) };
  };
  const base = () => props.timeline.name.replace(/[\\/:*?"<>|]+/g, "-");
  async function job(label: string, work: () => Promise<void>) {
    setBusy(label);
    try { await work(); } catch (e) { props.onError(e); } finally { setBusy(""); }
  }
  const [normalize, setNormalize] = createSignal(false);
  const renderMix = async (only?: number) => {
    const output = await render(props.mix(), span().from, span().to, { only, tail: tail(), mono: mono(), rate: rate() });
    if (normalize()) {
      const channels = Array.from({ length: output.numberOfChannels }, (_, i) => output.getChannelData(i));
      let peak = 0;
      for (const data of channels) for (const v of data) peak = Math.max(peak, Math.abs(v));
      if (peak) for (const data of channels) for (let i = 0; i < data.length; i++) data[i] = data[i]! * 0.99 / peak;
    }
    return output;
  };
  const trackName = (id: number) => props.mix().tracks.find((t) => t.id === id)?.name ?? "Track";
  const used = () => props.mix().tracks.filter((t) => props.mix().regions.some((r) => r.trackId === t.id));
  const usedClips = () => [...new Set(props.mix().regions.map((r) => r.clipId))].map((id) => props.clips.get(id)).filter((c): c is Clip => !!c);
  const credits = () => usedClips().filter((c) => c.credit).map((c) => `${c.name}: ${c.credit}`);
  const restricted = () => usedClips().filter((c) => nonCommercial(c.license));
  const timelineFile = () => {
    const m = props.mix();
    const data = {
      format: "makework-sound-timeline", version: 1, name: props.timeline.name, bpm: props.timeline.bpm, gain: props.timeline.gain, effects: props.timeline.effects,
      tracks: m.tracks.map((t) => ({
        name: t.name, gain: t.gain, pan: t.pan, mute: t.mute, solo: t.solo, mono: t.mono, color: t.color, effects: t.effects,
        regions: m.regions.filter((r) => r.trackId === t.id).map((r) => {
          const c = props.clips.get(r.clipId);
          return { sound: c?.name, credit: c?.credit || undefined, author: c?.author || undefined, license: c?.license || undefined, source: c?.source || undefined, start: r.start, offset: r.offset, length: r.length, gain: r.gain, fadeIn: r.fadeIn, fadeOut: r.fadeOut, rate: r.rate, effects: r.effects };
        }),
      })),
    };
    return new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  };
  const missing = () => props.mix().regions.some((r) => !props.mix().buffers.has(r.clipId));
  const formats = [{ value: 16 as WavFormat, label: "WAV 16-bit" }, { value: 24 as WavFormat, label: "WAV 24-bit" }, { value: 32 as WavFormat, label: "WAV 32-bit float" }];
  const Button = (p: { label: string; icon: string; title: string; run: () => Promise<void>; children?: JSX.Element }) =>
    <button class="mw-button mw-box sound-wide" disabled={!!busy()} title={p.title} onClick={() => void job(p.label, p.run)}>
      <Icon name={p.icon} size={14} />{busy() === p.label ? "Rendering…" : p.label}
    </button>;
  return <>
    <Section title="Range and format">
      <Select label="Range" value={which()} onChange={setWhich}
        options={[{ value: "all", label: "Whole timeline" }, { value: "range", label: "Selected range", disabled: !props.range }]} />
      <Select label="Tracks" value={tracks()} onChange={setTracks} options={[
        { value: "mix", label: "Mix of all tracks" }, { value: "stems", label: "Each track as its own file" },
        ...used().map((t) => ({ value: String(t.id), label: `Only ${t.name}` })),
      ]} />
      <Select label="Format" value={format()} onChange={setFormat} options={formats} />
      <Select label="Channels" value={mono() ? "mono" : "stereo"} onChange={(v) => setMono(v === "mono")}
        options={[{ value: "stereo", label: "Stereo" }, { value: "mono", label: "Mono (mixed down)" }]} />
      <Select label="Sample rate" value={rate()} onChange={setRate} options={exportRates.map((r) => ({ value: r, label: `${r / 1000} kHz` }))} />
      <Checkbox class="sound-check" checked={normalize()} onChange={(on) => setNormalize(on)} label="Normalize each export to 99% peak" />
      <Checkbox class="sound-check" checked={tail()} onChange={(on) => setTail(on)} label="Let echoes and reverb ring out" />
      <p class="sound-hint">{formatTime(span().from)} to {formatTime(span().to)}, {mono() ? "mono" : "stereo"} {rate() / 1000} kHz.</p>
      <Show when={missing()}><p class="sound-warning">Some sounds haven't loaded on this device yet and would be silent.</p></Show>
    </Section>
    <Section title="Export">
      <Button label="Download" icon="download" title="WAV files as chosen above" run={async () => {
        const choice = tracks();
        if (choice === "mix") return saveBlob(encodeWav(await renderMix(), format()), `${base()}.wav`);
        for (const t of choice === "stems" ? used() : used().filter((t) => String(t.id) === choice))
          saveBlob(encodeWav(await renderMix(t.id), format()), `${base()} - ${trackName(t.id)}.wav`);
      }} />
      <Button label="Save mix to library" icon="add" title="Add the mix as a sound in this channel" run={async () => {
        const out = await renderMix();
        await props.sound.addClip(new File([encodeWav(out, 16)], base() + (which() === "range" && props.range ? " range mix.wav" : " mix.wav"), { type: "audio/wav" }), { text: credits().join("; ") }, out.duration);
        props.onNotice("Saved the mix to the library");
      }} />
      <Button label="Download timeline file" icon="columns" title="Tracks, regions, effects and credits as JSON, for tools and game engines" run={async () => saveBlob(timelineFile(), `${base()}.timeline.json`)} />
    </Section>
    <Section title="Credits">
      <Show when={restricted().length}>
        <p class="sound-warning">Not for commercial use: {restricted().map((c) => c.name).join(", ")}. Their licenses allow only non-commercial projects.</p>
      </Show>
      <Show when={credits().length} fallback={<p class="sound-hint">No credited sounds in this timeline.</p>}>
        <ul class="sound-credits"><For each={credits()}>{(c) => <li>{c}</li>}</For></ul>
        <button class="mw-button mw-box sound-wide" onClick={() => void copyText(credits().join("\n"), "Copied credits")}><Icon name="copy" size={14} />Copy credits</button>
      </Show>
    </Section>
  </>;
}
