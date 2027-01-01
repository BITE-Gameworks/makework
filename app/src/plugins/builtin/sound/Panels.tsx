// The panels beside a timeline: the selected region, its track, the master mix, Freesound, export and generated sounds.
import { Checkbox } from "../../../ui/Checkbox";
import { For, Show, createSignal, type JSX } from "solid-js";
import type { SoundResult } from "../../../core/userServer";
import { creditLine, isStated, mergeCredits } from "../../../core/credits";
import { Icon } from "../../../theme/icons";
import { saveBlob } from "../../../ui/saveBlob";
import Collapse from "../../../ui/Collapse";
import Disclosure from "../../../ui/Disclosure";
import Select from "../../../ui/Select";
import type { ChannelContext } from "../../types";
import { NumberField, Section } from "../design/fields";
import { GenerateAudioSection, type AudioProject } from "../generate/GenerateAudio";
import type { Sound } from "./data";
import { exportRates, render, type Mix } from "../media/audioEngine";
import { MasterPanel, RegionSound, TrackPanel } from "../media/MixPanels";
import { formatTime, regionEnd } from "../media/regions";
import { flourish } from "../../../ui/flourish";
import { encodeWav, type WavFormat } from "../media/wav";
import { TimelineCredits } from "../media/TimelineCredits";
import { creditsWithLinks, type Clip, type Region, type Timeline, type Track } from "./model";
import { commercialOnly, findSounds, hiddenAuthors, hideAuthor, isWanted, previewOf, setCommercialOnly, type Search } from "./foundSounds";

export type PanelTab = "clip" | "track" | "mix" | "find" | "generate";
const tabs: { id: PanelTab; label: string }[] = [
  { id: "clip", label: "Clip" }, { id: "track", label: "Track" }, { id: "mix", label: "Mix" }, { id: "find", label: "Find" }, { id: "generate", label: "Generate" },
];

export default function SoundPanels(props: {
  tab: PanelTab;
  onTab(tab: PanelTab): void;
  ctx: ChannelContext;
  sound: Sound;
  timeline: Timeline;
  track: Track | null;
  regions: Region[];
  clips: Map<number, Clip>;
  mix: () => Mix<Region, Track, Timeline>;
  range: { from: number; to: number } | null;
  bufferFor(clipId: number): Promise<AudioBuffer>;
  search?: Search;
  addFound(r: SoundResult): Promise<number | null>;
  addAtCursor(clipId: number): Promise<void>;
  generating: AudioProject;
  canEdit: boolean;
  onError(e: unknown): void;
  onNotice(text: string): void;
  split(): void;
  duplicate(): void;
  remove(): void;
}) {
  const generates = () => !!props.ctx.ai?.audio && props.ctx.ai.on("audio");
  return (
    <div class="design-side-column media-panels">
      <nav class="settings-tabs design-tabs" aria-label="Panels">
        <For each={tabs.filter((t) => t.id !== "generate" || generates())}>{(t) =>
          <button class="settings-tab" classList={{ active: props.tab === t.id }} aria-current={props.tab === t.id} onClick={() => props.onTab(t.id)}>{t.label}</button>
        }</For>
      </nav>
      <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "clip"}><ClipPanel {...props} /></div>
      <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "track"}><SoundTrackPanel {...props} /></div>
      <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "mix"}><MixPanel {...props} /></div>
      <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "find"}><FindPanel {...props} /></div>
      <Show when={generates()}>
        <div class="media-panel-tab mw-scroll-fade" hidden={props.tab !== "generate"}>
          <GenerateAudioSection ctx={props.ctx} project={props.generating} canEdit={props.canEdit} shown={props.tab === "generate"} fail={props.onError} />
        </div>
      </Show>
    </div>
  );
}

type Props = Parameters<typeof SoundPanels>[0];

function ClipPanel(props: Props) {
  const one = () => (props.regions.length === 1 ? props.regions[0]! : null);
  const set = (values: Partial<Region>, label: string) =>
    void props.sound.setRegions(props.regions.map((r) => ({ id: r.id, values })), label).catch(props.onError);
  const show = (values: Partial<Region>) => props.sound.previewRegions(props.regions.map((r) => ({ id: r.id, values })));
  const disabled = () => !props.canEdit;
  async function bounce() {
    const r = one()!;
    const clip = props.clips.get(r.clipId);
    const buffer = await props.bufferFor(r.clipId);
    const solo: Mix = {
      timeline: { gain: 1, effects: [] },
      tracks: [{ id: -1, gain: 1, pan: 0, mute: false, solo: false, mono: false, effects: [] }],
      regions: [{ ...r, trackId: -1, start: 0 }], buffers: new Map([[r.clipId, buffer]]),
    };
    const out = await render(solo, 0, r.length);
    const name = `${(clip?.name ?? "Sound").replace(/\.[^.]+$/, "")} edit.wav`;
    await props.sound.addClip(new File([encodeWav(out, 16)], name, { type: "audio/wav" }),
      clip?.link ? creditsWithLinks(clip) : clip?.credits, out.duration);
    props.onNotice(`Saved ${name} to the library`);
  }
  return (
    <Show when={props.regions.length} fallback={<p class="media-hint">Select a region on the timeline. Drag sounds from the library onto a track to add them.</p>}>
      <Section title={one() ? props.clips.get(one()!.clipId)?.name ?? "Region" : `${props.regions.length} regions`}>
        <Show when={one() && props.mix().buffers.get(one()!.clipId)}>{(audio) =>
          <p class="media-hint">Playback {audio().sampleRate / 1000} kHz · {audio().numberOfChannels === 1 ? "Mono" : audio().numberOfChannels + " channels"} · {one()!.effects.some((e) => e.on) ? "Processed region" : "Source audio"}</p>}
        </Show>
        <For each={one() ? props.clips.get(one()!.clipId)?.credits.filter(isStated) : []}>{(credit) => <p class="sound-credit">{creditLine(credit)}</p>}</For>
        <div class="media-buttons">
          <button class="mw-button mw-box" disabled={disabled()} onClick={props.split}><Icon name="flip-h" size={14} />Split</button>
          <button class="mw-button mw-box" disabled={disabled()} onClick={props.duplicate}><Icon name="copy" size={14} />Duplicate</button>
          <button class="mw-button mw-box" disabled={disabled()} onClick={props.remove}><Icon name="delete" size={14} />Delete</button>
        </div>
      </Section>
      <Show when={one()} keyed>{(r) =>
        <Section title="Position">
          <div class="media-fields">
            <NumberField label="Start" title="Start on the timeline (seconds)" value={r.start} min={0} decimals={3} step={0.01} suffix=" s" onPreview={(start) => show({ start })} onCommit={(start) => set({ start }, "Move")} />
            <NumberField label="Length" title="Length on the timeline (seconds)" value={r.length} min={0.01} decimals={3} step={0.01} suffix=" s" onPreview={(length) => show({ length })} onCommit={(length) => set({ length }, "Trim")} />
            <NumberField label="Offset" title="Where in the sound the region starts (seconds)" value={r.offset} min={0} decimals={3} step={0.01} suffix=" s" onPreview={(offset) => show({ offset })} onCommit={(offset) => set({ offset }, "Slip")} />
          </div>
        </Section>
      }</Show>
      <RegionSound store={props.sound} regions={props.regions} canEdit={props.canEdit} pitch onError={props.onError} />
      <Show when={one()}>
        <button class="mw-button mw-box media-wide" disabled={disabled()} title="Render this region with its effects as a new sound in the library"
          onClick={() => void bounce().catch(props.onError)}><Icon name="download" size={14} />Save as new sound</button>
      </Show>
    </Show>
  );
}

function SoundTrackPanel(props: Props) {
  const download = async (t: Track) => {
    const end = Math.max(0.1, ...props.mix().regions.filter((r) => r.trackId === t.id).map(regionEnd));
    saveBlob(encodeWav(await render(props.mix(), 0, end, { only: t.id })), `${props.timeline.name} - ${t.name}.wav`.replace(/[\\/:*?"<>|]+/g, "-"));
  };
  return (
    <TrackPanel store={props.sound} track={props.track} tracks={props.mix().tracks} canEdit={props.canEdit} onError={props.onError}>
      <button class="mw-button mw-box media-wide" title="This track alone as a stereo WAV, with its effects. More options are in Mix > Export."
        onClick={() => void download(props.track!).catch(props.onError)}><Icon name="download" size={14} />Download track</button>
    </TrackPanel>
  );
}

function MixPanel(props: Props) {
  return <>
    <MasterPanel store={props.sound} timeline={props.timeline} canEdit={props.canEdit} onError={props.onError} />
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
  async function search(text: string, next = 1) {
    if (!props.search) throw new Error("Update MakeWork to search Freesound.");
    setBusy(true);
    try {
      const found = await findSounds(props.search, text, next);
      setResults(next === 1 ? found.results : [...results(), ...found.results]);
      setTerm(text);
      setPage(found.page);
      setMore(found.more);
      if (!found.results.length) props.onNotice(found.more ? "Nothing here passes your filters. Look further with More results." : "No results. Try another search.");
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
  const [showHidden, setShowHidden] = createSignal(false);
  const hide = (author: string) => {
    if (results().some((r) => r.username === author && previewOf(r) === audition())) setAudition("");
    hideAuthor(author, true);
  };
  return <>
    <form class="sound-search" onSubmit={(e) => { e.preventDefault(); if (query.value.trim()) run(search(query.value.trim())); }}>
      <input /* lint-allow: a form with its own Search button */ ref={query} type="search" class="mw-input mw-box" required maxLength={150} placeholder="Search Freesound" aria-label="Search Freesound" />
      <button class="icon-button" title="Search" aria-label="Search" disabled={busy()}><Icon name="search" /></button>
    </form>
    <Checkbox class="media-check" checked={commercialOnly()} label="Only for commercial use" title="Leaves out sounds with a non-commercial license"
      onChange={(on) => { setCommercialOnly(on); if (term()) run(search(term())); }} />
    <Show when={hiddenAuthors().length}>
      <Disclosure class="sound-hidden" open={showHidden()} onToggle={() => setShowHidden(!showHidden())}>Hidden authors ({hiddenAuthors().length})</Disclosure>
    </Show>
    <Collapse open={showHidden() && hiddenAuthors().length > 0}>
      <div class="media-buttons">
        <For each={hiddenAuthors()}>{(author) =>
          <button class="mw-button mw-box" title={`Show sounds by ${author} again`} onClick={() => hideAuthor(author, false)}><Icon name="visible" size={14} />{author}</button>
        }</For>
      </div>
    </Collapse>
    <Show when={!page()}>
      <div class="media-buttons">
        <For each={["Footsteps", "Ambience", "Impact", "UI click", "Whoosh", "Explosion"]}>{(text) =>
          <button class="mw-button mw-box" disabled={busy()} onClick={() => { query.value = text; run(search(text)); }}>{text}</button>
        }</For>
      </div>
      <p class="media-hint">Adds the MP3 preview to the library with its creator and license. Check the license before shipping it.</p>
    </Show>
    <div class="sound-results">
      <For each={results().filter((r) => isWanted(r))}>{(r) =>
        <div class="sound-result mw-box">
          <div class="sound-result-head">
            <button class="icon-button" aria-label={audition() === previewOf(r) ? "Stop" : "Listen"} title={audition() === previewOf(r) ? "Stop" : "Listen"}
              onClick={() => setAudition(audition() === previewOf(r) ? "" : previewOf(r))}><Icon name={audition() === previewOf(r) ? "stop" : "play"} size={14} /></button>
            <span><strong>{r.name}</strong><small>{r.username} · {formatTime(r.duration, false)} · <a href={r.license.startsWith("https://") ? r.license : undefined} target="_blank" rel="noreferrer">
              {r.license.replace(/^https?:\/\/creativecommons.org\/(licenses\/|publicdomain\/)?/, "").replace(/\/$/, "")}</a></small></span>
          </div>
          <Show when={audition() === previewOf(r)}><audio class="sound-preview" controls autoplay src={previewOf(r)} onEnded={() => setAudition("")} onError={() => props.onNotice("Preview unavailable.")} /></Show>
          <div class="media-buttons">
            <button class="mw-button mw-box" disabled={busy() || !props.canEdit} onClick={() => run(add(r, false))}><Icon name="add" size={14} />Library</button>
            <button class="mw-button mw-box" disabled={busy() || !props.canEdit} title="Add to the library and place at the cursor" onClick={() => run(add(r, true))}><Icon name="columns" size={14} />Timeline</button>
            <button class="icon-button" title={`Hide all sounds by ${r.username}`} aria-label={`Hide all sounds by ${r.username}`} onClick={() => hide(r.username)}><Icon name="hidden" size={14} /></button>
          </div>
        </div>
      }</For>
    </div>
    <Show when={more()}><button class="mw-button mw-box media-wide" disabled={busy()} onClick={() => run(search(term(), page() + 1))}>More results</button></Show>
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
  const credits = () => mergeCredits(...usedClips().map(creditsWithLinks));
  const timelineFile = () => {
    const m = props.mix();
    const data = {
      format: "makework-sound-timeline", version: 1, name: props.timeline.name, bpm: props.timeline.bpm, gain: props.timeline.gain, effects: props.timeline.effects,
      tracks: m.tracks.map((t) => ({
        name: t.name, gain: t.gain, pan: t.pan, mute: t.mute, solo: t.solo, mono: t.mono, color: t.color, effects: t.effects,
        regions: m.regions.filter((r) => r.trackId === t.id).map((r) => {
          const c = props.clips.get(r.clipId);
          return { sound: c?.name, credits: c?.credits.length ? c.credits : undefined, start: r.start, offset: r.offset, length: r.length, gain: r.gain, fadeIn: r.fadeIn, fadeOut: r.fadeOut, rate: r.rate, effects: r.effects };
        }),
      })),
    };
    return new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  };
  const missing = () => props.mix().regions.some((r) => !props.mix().buffers.has(r.clipId));
  const formats = [{ value: 16 as WavFormat, label: "WAV 16-bit" }, { value: 24 as WavFormat, label: "WAV 24-bit" }, { value: 32 as WavFormat, label: "WAV 32-bit float" }];
  const Button = (p: { label: string; icon: string; title: string; run: () => Promise<void>; children?: JSX.Element }) =>
    <button class="mw-button mw-box media-wide" disabled={!!busy()} title={p.title} onClick={() => void job(p.label, p.run)}>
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
      <Checkbox class="media-check" checked={normalize()} onChange={(on) => setNormalize(on)} label="Normalize each export to 99% peak" />
      <Checkbox class="media-check" checked={tail()} onChange={(on) => setTail(on)} label="Let echoes and reverb ring out" />
      <p class="media-hint">{formatTime(span().from)} to {formatTime(span().to)}, {mono() ? "mono" : "stereo"} {rate() / 1000} kHz.</p>
      <Show when={missing()}><p class="media-warning">Some sounds haven't loaded on this device yet and would be silent.</p></Show>
    </Section>
    <Section title="Export">
      <Button label="Download" icon="download" title="WAV files as chosen above" run={async () => {
        const choice = tracks();
        if (choice === "mix") saveBlob(encodeWav(await renderMix(), format()), `${base()}.wav`);
        else for (const t of choice === "stems" ? used() : used().filter((t) => String(t.id) === choice))
          saveBlob(encodeWav(await renderMix(t.id), format()), `${base()} - ${trackName(t.id)}.wav`);
        flourish(props.ctx.playSound);
      }} />
      <Button label="Save mix to library" icon="add" title="Add the mix as a sound in this channel" run={async () => {
        const out = await renderMix();
        await props.sound.addClip(new File([encodeWav(out, 16)], base() + (which() === "range" && props.range ? " range mix.wav" : " mix.wav"), { type: "audio/wav" }), credits(), out.duration);
        props.onNotice("Saved the mix to the library");
      }} />
      <Button label="Download timeline file" icon="columns" title="Tracks, regions, effects and credits as JSON, for tools and game engines" run={async () => saveBlob(timelineFile(), `${base()}.timeline.json`)} />
    </Section>
    <TimelineCredits ctx={props.ctx} timeline={props.timeline} changes={JSON.stringify(credits())} shown={props.tab === "mix"} fail={props.onError} />
  </>;
}
