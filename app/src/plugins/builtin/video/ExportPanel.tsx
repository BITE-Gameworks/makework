// The timeline as a file: a video, its sound, one frame, or its subtitles.
import { Show, createSignal, onCleanup } from "solid-js";
import { mergeCredits, type Credit } from "../../../core/credits";
import { Icon } from "../../../theme/icons";
import { Checkbox } from "../../../ui/Checkbox";
import { flourish } from "../../../ui/flourish";
import { saveBlob } from "../../../ui/saveBlob";
import Select from "../../../ui/Select";
import { ProgressBar } from "../../../ui/UploadList";
import type { ChannelContext, ImageEffect, SourceChannel } from "../../types";
import { Section } from "../design/fields";
import { writeSrt, writeVtt } from "../media/video/captions";
import { TimelineCredits } from "../media/TimelineCredits";
import type { VideoContainer } from "../media/video/write";
import { encodeWav } from "../media/wav";
import type { VideoData } from "./data";
import { clipsIn, type Project } from "./compositor";
import { shapedSize, type Fit, type Shape } from "./exporting";
import { creditsWithLinks, type Timeline } from "./model";
import type { VideoHow } from "./source";

export interface ExportProps {
  ctx: ChannelContext; shown: boolean; video: VideoData; timeline: Timeline; effects: ImageEffect[]; canEdit: boolean;
  range: { from: number; to: number } | null; end: number; cursor: number;
  sourceTarget(): SourceChannel | undefined;
  // Adds a finished file to the channel's clips.
  addFile(file: File, credits: Credit[]): Promise<unknown>;
  onError(e: unknown): void; onNotice(text: string): void;
}

const formats: { value: VideoContainer; label: string }[] = [{ value: "mp4", label: "MP4 (H.264)" }, { value: "webm", label: "WebM (VP9)" }];
const sizes = [{ value: 1, label: "Full size" }, { value: 2 / 3, label: "Two thirds" }, { value: 0.5, label: "Half size" }, { value: 2, label: "Twice as large" }];
const shapes: { value: Shape; label: string }[] = [
  { value: "timeline", label: "As the timeline" }, { value: "tall", label: "Tall (Shorts, TikTok, Reels)" }, { value: "square", label: "Square" }, { value: "wide", label: "Wide" },
];
const fits: { value: Fit; label: string }[] = [{ value: "blur", label: "All of it, blurred around" }, { value: "fill", label: "Filled, sides cut off" }];
type SavePicker = (options: { suggestedName: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<FileSystemFileHandle>;
const picker = () => (globalThis as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;

export default function ExportPanel(props: ExportProps) {
  const [format, setFormat] = createSignal<VideoContainer>("mp4");
  const [size, setSize] = createSignal(1);
  const [shape, setShape] = createSignal<Shape>("timeline");
  const [fit, setFit] = createSignal<Fit>("blur");
  const [part, setPart] = createSignal(false);
  const [busy, setBusy] = createSignal<{ share: number; stop: AbortController } | null>(null);
  onCleanup(() => busy()?.stop.abort());
  const finished = () => flourish(props.ctx.playSound, root);
  let root!: HTMLDivElement;
  const base = () => props.timeline.name.replace(/[\\/:*?"<>|]+/g, "-");
  const span = () => (part() && props.range ? props.range : { from: 0, to: props.end });
  const project: Project = {
    clip: (id) => props.video.clips().get(id), timeline: (id) => props.video.state.timelines.find((t) => t.id === id), tracksOf: props.video.tracksOf, regionsOf: props.video.regionsOf,
  };

  async function work<T>(make: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    if (props.end <= 0) return void props.onNotice("The timeline is empty.");
    const stop = new AbortController();
    setBusy({ share: 0, stop });
    try {
      return await make(stop.signal);
    } catch (e) {
      if (!stop.signal.aborted) throw e;
    } finally {
      setBusy(null);
    }
  }
  const saved = (blob: Blob, name: string) => {
    saveBlob(blob, name);
    finished();
  };
  const job = (signal: AbortSignal) => ({ ctx: props.ctx, project: props.video.copy(), effects: () => props.effects, timelineId: props.timeline.id, ...span(), signal });
  const options = (file?: FileSystemWritableFileStream) => ({
    container: format(), ...shapedSize(props.timeline, shape(), size()), fit: shape() === "timeline" ? undefined : fit(), fps: props.timeline.fps, file,
    onProgress: (share: number) => setBusy((b) => b && { ...b, share }),
  });
  const makeFile = async () => {
    const { renderVideo } = await import("./exporting");
    const blob = await work((signal) => renderVideo(job(signal), options()));
    return blob && new File([blob], `${base()}.${format()}`, { type: `video/${format()}` });
  };

  // Written to disk as it is made where that can be, so its length isn't held by memory.
  async function save() {
    const name = `${base()}.${format()}`;
    const pick = picker();
    if (!pick) {
      const file = await makeFile();
      if (file) saved(file, name);
      return;
    }
    let handle: FileSystemFileHandle;
    try {
      handle = await pick({ suggestedName: name, types: [{ description: "Video", accept: { [`video/${format()}`]: [`.${format()}`] } }] });
    } catch (e) {
      if ((e as Error).name === "AbortError") return;
      throw e;
    }
    const { renderVideo } = await import("./exporting");
    const stream = await handle.createWritable().catch(() => null);
    if (!stream) {
      const file = await makeFile();
      if (file) saved(file, name);
      return;
    }
    let done = false;
    try {
      done = (await work(async (signal) => { await renderVideo(job(signal), options(stream)); return true; })) ?? false;
    } finally {
      if (!done) await stream.abort().catch(() => {});
    }
    if (!done) return;
    finished();
    props.onNotice(`Saved ${handle.name}`);
  }
  const keep = async () => {
    const file = await makeFile();
    if (!file) return;
    await props.addFile(file, credits());
    finished();
    props.onNotice(`Added ${file.name} to the clips`);
  };
  const send = async (to: SourceChannel) => {
    const file = await makeFile();
    if (file && (await props.ctx.sources!.add(to.id, file))) {
      finished();
      props.onNotice(`Saved ${file.name} to ${to.name}`);
    }
  };
  // To a channel the user picks, such as a post in Socials.
  const share = async () => {
    const how: VideoHow = { container: format(), shape: shape(), fit: fit(), scale: size(), range: part() ? props.range : null };
    const file = await makeFile();
    if (!file) return;
    finished();
    props.ctx.share({ kind: "files", files: [{ file, from: { channelId: props.ctx.channel.id, itemId: props.timeline.id, how: JSON.stringify(how) } }], title: props.timeline.name });
  };
  const sound = async () => {
    const { renderSound } = await import("./exporting");
    const made = await work(async (signal) => (await renderSound(job(signal))) ?? props.onNotice("The timeline has no sound."));
    if (made) saved(encodeWav(made), `${base()}.wav`);
  };
  const frame = async () => {
    const { renderFrame } = await import("./exporting");
    const canvas = await work((signal) => renderFrame({ ...job(signal), from: Math.min(props.cursor, Math.max(0, props.end - 1 / props.timeline.fps)) }));
    canvas?.toBlob((blob) => blob && saved(blob, `${base()} ${props.cursor.toFixed(2)}.png`), "image/png");
  };
  const credits = () => mergeCredits(...clipsIn(project, props.timeline.id).map(creditsWithLinks));
  const captions = () => props.video.regionsOf(props.timeline.id).filter((r) => r.look.title?.caption)
    .map((r) => ({ start: r.start, end: r.start + r.length, text: r.look.title!.text })).sort((a, b) => a.start - b.start);
  const run = (make: () => Promise<unknown>) => () => void make().catch(props.onError);
  const off = () => !!busy();
  return <>
    <Section title="Video">
      <Show when={typeof VideoEncoder === "undefined"}><p class="media-warning">This browser can't make videos. Use the desktop app.</p></Show>
      <Select label="Format" value={format()} options={formats} onChange={setFormat} disabled={off()} />
      <Select label="Shape" value={shape()} options={shapes} onChange={setShape} disabled={off()} />
      <Show when={shape() !== "timeline"}><Select label="What doesn't fit" value={fit()} options={fits} onChange={setFit} disabled={off()} /></Show>
      <Select label="Size" value={size()} options={sizes.map((s) => ({ ...s, detail: Object.values(shapedSize(props.timeline, shape(), s.value)).join("x") }))} onChange={setSize} disabled={off()} />
      <Checkbox class="media-check" label="Only the selected time" checked={part() && !!props.range} disabled={off() || !props.range} onChange={setPart} />
      <div ref={root} />
      <Show when={busy()} fallback={<button class="mw-button primary mw-box media-wide" onClick={run(save)}><Icon name="download" size={14} />Save video</button>}>{(b) => <>
        <ProgressBar value={b().share} label="Exporting" />
        <button class="mw-button mw-box media-wide" onClick={() => b().stop.abort()}>Stop, {Math.round(b().share * 100)}%</button>
      </>}</Show>
      <div class="media-buttons">
        <button class="mw-button mw-box" disabled={off() || !props.canEdit} title="Make it and add it to this channel's clips" onClick={run(keep)}>Add to clips</button>
        <Show when={props.sourceTarget()}>{(to) => <button class="mw-button mw-box" disabled={off()} onClick={run(() => send(to()))}>Save to {to().name}</button>}</Show>
        <button class="mw-button mw-box" disabled={off()} title="Make it and send it to another channel, such as a post in Socials" onClick={run(share)}><Icon name="share-to" size={14} />Send to...</button>
      </div>
      <p class="media-hint">Made from the original files, which are fetched first when they aren't on this device.</p>
    </Section>
    <Section title="Parts">
      <div class="media-buttons">
        <button class="mw-button mw-box" disabled={off()} onClick={run(frame)}>Frame (PNG)</button>
        <button class="mw-button mw-box" disabled={off()} onClick={run(sound)}>Sound (WAV)</button>
        <Show when={captions().length}>
          <button class="mw-button mw-box" onClick={() => saveBlob(new Blob([writeSrt(captions())], { type: "text/plain" }), `${base()}.srt`)}>Subtitles (SRT)</button>
          <button class="mw-button mw-box" onClick={() => saveBlob(new Blob([writeVtt(captions())], { type: "text/vtt" }), `${base()}.vtt`)}>Subtitles (VTT)</button>
        </Show>
      </div>
    </Section>
    <TimelineCredits ctx={props.ctx} timeline={props.timeline} changes={props.shown ? JSON.stringify(credits()) : ""} shown={props.shown} fail={props.onError} />
  </>;
}
