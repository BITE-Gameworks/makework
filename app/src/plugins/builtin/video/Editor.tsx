// A timeline of pictures and sound: the preview above, tracks below, and panels beside.
import { takeCredit, takeFile, type AudioTake } from "../generate/audioTakes";
import { pickedSound } from "../media/pickedSound";
import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack, type JSX } from "solid-js";
import { historyKeymap } from "../../../core/keymap";
import { Icon } from "../../../theme/icons";
import { createPanes, PaneButton } from "../../../ui/narrowPanes";
import ResizeHandle from "../../../ui/ResizeHandle";
import ShortcutsButton from "../../ShortcutsButton";
import type { ChannelContext, MenuEntry } from "../../types";
import { panelWidth, savePanelWidth, setPanelWidth } from "../canvas/panels";
import { makeCanvas } from "../canvas/makeCanvas";
import type { Take } from "../generate/videoTakes";
import { createClipAudio } from "../media/clipAudio";
import { createPlayback } from "../media/createPlayback";
import type { Draft } from "../media/createRows";
import { createTimeline, type Grid } from "../media/createTimeline";
import type { MixStore } from "../media/MixPanels";
import RegionBox from "../media/RegionBox";
import { withKeyAt } from "../media/keyframes";
import { openGap, regionEnd } from "../media/regions";
import type { ToolGroup } from "../../../ui/ToolPalette";
import { sourceDrag } from "../media/sources";
import { draggedSource } from "../media/SourceTree";
import TimelineBar from "../media/TimelineBar";
import TimelineTools from "../media/TimelineTools";
import { timelineHints, timelineKeyDown } from "../media/timelineKeys";
import TimelineTracks from "../media/TimelineTracks";
import TrackHead from "../media/TrackHead";
import { parseCaptions, speechCaptions, splitCaption, type Caption } from "../media/video/captions";
import Waveform from "../media/Waveform";
import { fetchClip, readClipSound } from "./clipFiles";
import { Compositor, Footage, type Project } from "./compositor";
import type { NewRegion, VideoData } from "./data";
import { atRate, clipLength, cutTo, isInside, naturalSize, pastedLook, pointOnTimeline, signature } from "./editing";
import { videoKeymap } from "./keys";
import type { LookEdit } from "./look";
import { mixOf, soundClips, type VideoMix } from "./mix";
import {
  clipDrag, keyTimes, localTime, lookAt, plainLook, plainTitle, regionBefore, sourceTime, timeOfLocal, titleStyles,
  type Clip, type Look, type Region, type Timeline, type Title, type Track,
} from "./model";
import VideoPanels, { type PanelTab, type Work } from "./Panels";
import Preview, { type PreviewControls } from "./Preview";
import { SpeechBar } from "./SpeechBar";
import RegionPicture from "./RegionPicture";
import { createThumbs } from "./thumbs";

export interface EditorProps {
  ctx: ChannelContext; video: VideoData; timeline: Timeline; tabs?: JSX.Element;
  // Makes clips of files, and gives their ids.
  importFiles(files: File[], made?: Partial<Clip>): Promise<number[]>;
  linkSource(channelId: number, itemId: number): Promise<number | null>;
  openTimeline(id: number): void;
  // A clip to put at the cursor.
  insert: number | null; onInserted(): void;
  onError(e: unknown): void; onNotice(text: string): void;
}

const grids: Grid[] = [
  { value: 0, label: "Frames" }, { value: -1, label: "Seconds" }, { value: 4, label: "Bar" }, { value: 1, label: "Beat" }, { value: 0.5, label: "1/8" }, { value: 0.25, label: "1/16" },
];
const stillSeconds = 5;
const holdSeconds = 2;
// How many sounds made for ramped and nested regions are kept after nothing uses them.
const mostMade = 32;
const plainRegion = { offset: 0, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [], steady: null };
const [copied, setCopied] = createSignal<Look | null>(null);

export default function VideoEditor(props: EditorProps) {
  const { ctx, video } = props;
  const id = props.timeline.id;
  const fail = props.onError;
  const run = (work: Promise<unknown>) => void work.catch(fail);
  const canEdit = () => ctx.can("edit_content");
  const tracks = createMemo(() => video.tracksOf(id));
  const regions = createMemo(() => video.regionsOf(id));
  const project: Project = {
    clip: (clipId) => video.clips().get(clipId), timeline: (t) => video.state.timelines.find((x) => x.id === t), tracksOf: video.tracksOf, regionsOf: video.regionsOf,
  };
  const effects = () => ctx.imageEffects?.() ?? [];
  const panes = createPanes<"panels">("video");
  const [tab, setTab] = createSignal<PanelTab>("clip");
  const [masking, setMasking] = createSignal(false);

  const footage = new Footage(ctx);
  // Each problem is told once, not for every frame.
  const told = new Set<string>();
  const problem = (e: unknown) => { const text = String((e as Error)?.message ?? e); if (!told.has(text)) { told.add(text); fail(e); } };
  const compositor = new Compositor(project, footage, effects, problem);
  onCleanup(() => { compositor.close(); footage.close(); });
  const thumbs = createThumbs(footage);

  // Sound, read from the small copies where there are some.
  const heard = (clipId: number) => { const clip = project.clip(clipId); return clip && { id: clipId, url: footage.urlOf(clip) }; };
  const audio = createClipAudio({
    files: ctx.files!, clip: heard, used: () => soundClips(project, id), read: ({ id: clipId, url }) => readClipSound(ctx, project.clip(clipId)!, url),
  });
  const timeline = createTimeline<Region>({
    viewKey: `video.view.${ctx.workspace.id}.${id}`,
    tracks, regions, canEdit, bpm: () => props.timeline.bpm, frame: () => 1 / props.timeline.fps, grid: -1,
    clipLength: (r) => clipLength(r, project.clip(r.clipId)),
    edit: (label, icon, change) => video.editRegions(label, icon, { ...change, changes: change.changes && withLooks(change.changes) }),
    onSeek: (time) => player.seek(time),
    onPickRegion: () => { if (tab() !== "clip" && tab() !== "look") setTab("clip"); },
    onError: fail, onNotice: props.onNotice, onSnap: () => { if (!player.playing()) ctx.playSound("snap"); },
  });

  const [made, setMade] = createSignal<ReadonlyMap<string, AudioBuffer>>(new Map());
  // A new mix only when something heard changed, so other edits don't restart playback.
  const mixed = createMemo<{ mix: VideoMix; key: string } & Pick<ReturnType<typeof mixOf>, "jobs" | "keys">>((previous) => {
    const { mix, jobs, keys } = mixOf(project, id, audio.bufferOf, made());
    const key = JSON.stringify([mix.timeline.gain, mix.timeline.effects, mix.tracks.map(({ hidden: _hidden, name: _name, color: _color, ...t }) => t), mix.regions.map(({ look: _look, steady: _steady, ...r }) => r), [...mix.buffers.keys()], audio.version(), jobs.map((j) => j.key)]);
    return previous?.key === key ? previous : { mix, key, jobs, keys };
  });
  let making = false;
  createEffect(() => {
    const [job] = mixed().jobs;
    if (!job || making) return;
    making = true;
    void job.make().then((buffer) => {
      making = false;
      const needed = new Set(mixed().keys);
      setMade((old) => {
        const unused = [...old.keys()].filter((k) => !needed.has(k));
        const dropped = new Set(unused.slice(0, Math.max(0, unused.length - mostMade)));
        return new Map([...[...old].filter(([k]) => !dropped.has(k)), [job.key, buffer]]);
      });
    }, (e) => {
      making = false;
      problem(e);
    });
  });
  const mix = createMemo(() => mixed().mix);
  const player = createPlayback({ timeline, mix, loading: () => audio.loading() || mixed().jobs.length > 0, onNotice: props.onNotice });

  // The picked regions' looks.
  const localOf = (r: Region) => localTime(r, Math.min(Math.max(timeline.cursor(), r.start), r.start + r.length));
  const changed = (change: (look: Look, u: number) => Look, list = timeline.selectedRegions()) => list.map((r) => ({ id: r.id, values: { look: change(r.look, localOf(r)) } }));
  const edit: LookEdit = {
    regions: timeline.selectedRegions, localOf, canEdit,
    set: (change, label) => run(video.setRegions(changed(change), label)),
    show: (change) => video.previewRegions(changed(change)),
    cancel: () => run(video.endPreview()),
  };
  // Speed changes take the keys along.
  const withLooks = (changes: Parameters<MixStore["previewRegions"]>[0]): { id: number; values: Partial<Region> }[] => changes.map((c) => {
    const r = regions().find((x) => x.id === c.id);
    return r && c.values.rate !== undefined && keyTimes(r.look).length ? { ...c, values: { ...c.values, look: atRate(r, c.values.rate) } } : c;
  });
  const store: MixStore = {
    setRegions: (changes, label) => video.setRegions(withLooks(changes), label), previewRegions: (changes) => video.previewRegions(withLooks(changes)),
    setTrack: video.setTrack, previewTrack: video.previewTrack, setTracks: video.setTracks, deleteTrack: video.deleteTrack,
    setTimeline: video.setTimeline, previewTimeline: video.previewTimeline, endPreview: video.endPreview,
  };

  // The top track when nothing is on it then, else null for a new one.
  function freeTrack(start: number, length: number): number | null {
    const top = tracks()[0];
    return top && !regions().some((r) => r.trackId === top.id && r.start < start + length && regionEnd(r) > start) ? top.id : null;
  }
  async function place(label: string, region: Omit<NewRegion, "trackId" | "timelineId">, trackId: number | null, before?: (d: Draft) => void, track: Partial<Track> = {}) {
    const ids = await video.act(label, "add", (d) => {
      before?.(d);
      video.draftRegion(d, { ...region, timelineId: id }, trackId ?? video.draftTrack(d, id, true, track));
    });
    timeline.setSelected([ids.at(-1)!]);
    timeline.setActiveTrack(trackId ?? ids.at(-2) ?? null);
    return ids.at(-1)!;
  }

  async function addClipAt(clipId: number, trackId: number | null, time: number) {
    const clip = project.clip(clipId);
    if (!clip) throw new Error("That clip is no longer here.");
    if (clip.made.timelineId && isInside(project, id, clip.made.timelineId)) throw new Error("A timeline can't be put inside itself.");
    const length = clip.kind === "image" ? stillSeconds : clip.duration;
    if (!length) throw new Error(clip.kind === "timeline" ? "That timeline is empty." : "How long that clip is isn't known yet. Try again once it has synced.");
    await place("Add clip", { ...plainRegion, clipId, kind: "clip", start: Math.max(0, timeline.snap(time)), length, look: { ...plainLook } }, trackId);
    return length;
  }
  async function addAll(ids: number[], trackId: number | null, time: number) {
    for (const clipId of ids) {
      time += await addClipAt(clipId, trackId, time);
      trackId ??= timeline.activeTrack();
    }
  }
  function drop(data: DataTransfer, trackId: number | null, time: number) {
    const dragged = data.getData(clipDrag);
    const source = draggedSource(data);
    const files = [...data.files];
    if (dragged) run(addAll(dragged.split(",").map(Number), trackId, time));
    else if (source) run(props.linkSource(source.channelId, source.itemId).then(async (clipId) => { if (clipId !== null) await addClipAt(clipId, trackId, time); }));
    else if (files.length) run(props.importFiles(files).then((ids) => addAll(ids, trackId, time)));
  }

  createEffect(() => {
    const clipId = props.insert;
    if (clipId === null) return;
    untrack(() => { props.onInserted(); run(addClipAt(clipId, null, timeline.cursor())); });
  });

  const titleRegion = (title: Partial<Title>, start: number, length: number, look: Partial<Look> = {}): Omit<NewRegion, "trackId" | "timelineId"> =>
    ({ ...plainRegion, kind: "title", clipId: 0, start, length, look: { ...plainLook, ...look, title: { ...plainTitle, ...title } } });
  const addTitle = (style = titleStyles[0]!) => {
    const { title, ...look } = style.look(props.timeline.height);
    const start = timeline.cursor();
    return place("Add title", titleRegion(title, start, stillSeconds, look), freeTrack(start, stillSeconds)).then(() => setTab("clip"));
  };
  const addAdjustment = () => {
    const range = timeline.range();
    const [start, length] = range ? [range.from, range.to - range.from] : [timeline.cursor(), stillSeconds];
    return place("Add adjustment", { ...plainRegion, kind: "adjust", clipId: 0, start, length, look: { ...plainLook } }, freeTrack(start, length)).then(() => setTab("look"));
  };
  async function addCaptions(captions: Caption[]) {
    if (!captions.length) throw new Error("No subtitles were found in it.");
    const { title, ...look } = titleStyles.find((s) => s.label === "Subtitle")!.look(props.timeline.height);
    await video.act("Add subtitles", "add", (d) => {
      const track = video.draftTrack(d, id, true, { name: "Subtitles" });
      for (const c of captions) video.draftRegion(d, { ...titleRegion({ ...title, text: c.text }, c.start, c.end - c.start, look), timelineId: id }, track);
    });
    props.onNotice(`Added ${captions.length} subtitles`);
  }
  let captionPicker!: HTMLInputElement;
  const [writing, setWriting] = createSignal<string | null>(null);
  const writeCaptions = () => {
    const range = timeline.range();
    if (!range) return props.onNotice("Select the time the text is spoken in on the ruler first.");
    run(addCaptions(splitCaption(writing() ?? "", range.from, range.to)).then(() => setWriting(null)));
  };

  // The regions a command works on: the picked ones, or the one under the cursor on the active track.
  const under = () => {
    const at = timeline.cursor();
    const inside = (r: Region) => at >= r.start && at < regionEnd(r);
    const picked = timeline.selectedRegions().filter(inside);
    return picked.length ? picked : regions().filter((r) => r.trackId === timeline.activeTrack() && inside(r));
  };

  async function freeze() {
    const r = under().find((x) => x.kind === "clip");
    const clip = r && shownClip(r);
    if (!r || !clip) return props.onNotice("Put the cursor on a video first.");
    const at = timeline.cursor();
    const u = localTime(r, at);
    const original = new Footage(ctx, true);
    try {
      const source = await original.video(clip.clip);
      const canvas = makeCanvas(source.width, source.height);
      const frame = await source.frameAt(sourceTime(r, u, clip.clip.duration) - clip.from);
      frame.draw(canvas.getContext("2d")!, 0, 0, canvas.width, canvas.height);
      frame.close();
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
      const [still] = await props.importFiles([new File([blob!], `${clip.clip.name.replace(/\.[^.]+$/, "")} frame.png`, { type: "image/png" })]);
      if (still === undefined) return;
      const gap = openGap(regions().filter((x) => x.trackId === r.trackId).map((x) => ({ ...x })), at, holdSeconds);
      const look = { ...lookAt(r.look, u), keys: {}, transition: null, reverse: false, speed: 1, camera: 0 };
      await place("Hold frame", { ...plainRegion, kind: "clip", clipId: still, start: at, length: holdSeconds, look }, r.trackId, (d) => video.draftEdit(d, gap));
    } finally {
      original.close();
    }
  }
  // The video a region shows, which for a camera clip is one of several, and when it starts in the clip.
  function shownClip(r: Region): { clip: Clip; from: number } | null {
    const clip = project.clip(r.clipId);
    const camera = clip?.made.cameras?.[r.look.camera];
    const found = camera ? project.clip(camera.clipId) : clip;
    return found?.kind === "video" ? { clip: found, from: camera?.offset ?? 0 } : null;
  }

  // A slow push in over the whole region, or none when its size changes already.
  const slowZoom = (r: Region): Partial<Region> => {
    const { scale, ...keys } = r.look.keys;
    const from = r.offset / r.rate;
    return { look: { ...r.look, keys: scale ? keys : { ...keys, scale: withKeyAt(withKeyAt([], from, r.look.scale), from + r.length, r.look.scale * 1.15) } } };
  };
  const dissolve = () => {
    const list = regions().map((r) => ({ ...r }));
    if (!timeline.selectedRegions().some((r) => regionBefore(list, r))) return props.onNotice("Select a region that starts right where another one ends.");
    run(timeline.adjust("Dissolve", "design-opacity", (r) => ({ look: { ...r.look, transition: r.look.transition || !regionBefore(list, r) ? null : { type: "dissolve", length: Math.min(1, r.length / 2) } } })));
  };
  const locked = () => !canEdit();
  const unpicked = () => locked() || !timeline.selected().length;
  const moreTools: ToolGroup[] = [{ label: "Add", items: [
    { id: "title", label: "Title", icon: "design-text", hint: "Text at the cursor", disabled: locked, run: () => run(addTitle()) },
    { id: "adjustment", label: "Adjustment", icon: "design-effects", hint: "Its effects change everything below it", disabled: locked, run: () => run(addAdjustment()) },
    { id: "hold", label: "Hold frame", icon: "camera", hint: "Stops the picture at the cursor for a moment", disabled: locked, run: () => run(freeze()) },
  ] }, { label: "Play with it", items: [
    { id: "slow-zoom", label: "Slow zoom", icon: "zoom-in", hint: "Moves closer while the selected regions play. Again to stop that", disabled: unpicked, run: () => run(timeline.adjust("Slow zoom", "zoom-in", slowZoom)) },
    { id: "dissolve", label: "Dissolve", icon: "design-opacity", hint: "Blends from the region before. Again to cut", disabled: unpicked, run: dissolve },
    { id: "backwards", label: "Backwards", icon: "back", hint: "Plays the selected regions from end to start. Again to stop that", disabled: unpicked, run: () => run(timeline.adjust("Backwards", "back", (r) => ({ look: { ...r.look, reverse: !r.look.reverse } }))) },
  ] }];

  const detachSound = () => run(video.act("Detach sound", "volume", (d) => {
    const track = video.draftTrack(d, id, false, { name: "Sound" });
    for (const r of timeline.selectedRegions()) {
      if (!project.clip(r.clipId)?.hasSound) continue;
      const { id: regionId, trackId: _, ...rest } = { ...r };
      video.draftRegion(d, { ...rest, look: { ...plainLook, opacity: 0, speed: r.look.speed, reverse: r.look.reverse, keys: r.look.keys.speed ? { speed: r.look.keys.speed } : {} } }, track);
      video.draftEdit(d, { changes: [{ id: regionId, values: { gain: 0 } }] });
    }
  }));

  const cutToCamera = (index: number) => {
    const list = under().filter((r) => (project.clip(r.clipId)?.made.cameras?.length ?? 0) > index && r.look.camera !== index);
    if (list.length) run(video.editRegions("Cut to camera", "camera", cutTo(list.map((r) => ({ ...r })), timeline.cursor(), (look) => ({ ...look, camera: index }))).then((ids) => { if (ids.length) timeline.setSelected(ids); }));
  };

  // One piece of longer work at a time.
  const [work, setWork] = createSignal<Work | null>(null);
  let stopWork = new AbortController();
  onCleanup(() => stopWork.abort());
  async function working<T>(label: string, make: (w: { signal: AbortSignal; onProgress(share: number): void }) => Promise<T>): Promise<T | undefined> {
    if (work()) return void props.onNotice("Wait for the work going on, or stop it.");
    const stop = stopWork = new AbortController();
    setWork({ label, share: 0, stop: () => stop.abort() });
    try {
      return await make({ signal: stop.signal, onProgress: (share) => setWork((w) => w && { ...w, share }) });
    } catch (e) {
      if (!stop.signal.aborted) throw e;
    } finally {
      setWork(null);
    }
  }
  const [listening, setListening] = createSignal(false);
  async function writeSpeech(language: string | undefined) {
    const { from, to } = timeline.range() ?? { from: 0, to: timeline.end() };
    if (to <= from) return props.onNotice("The timeline is empty.");
    const { renderSound } = await import("./exporting");
    const rate = 16000;
    const captions = await working("Listening", async ({ signal, onProgress }) => {
      const made = await renderSound({ ctx, project, timelineId: id, from, to, signal }, rate);
      if (!made) throw new Error("The timeline has no sound.");
      const sound = new Float32Array(made.length);
      for (let c = 0; c < made.numberOfChannels; c++) made.getChannelData(c).forEach((v, i) => { sound[i]! += v / made.numberOfChannels; });
      const { parts } = await ctx.ai!.speech!.transcribe(sound, { language, signal, onProgress });
      return speechCaptions(parts, sound, rate).map((c) => ({ ...c, start: c.start + from, end: c.end + from }));
    });
    if (!captions) return;
    if (!captions.length) return props.onNotice("No speech was heard.");
    await addCaptions(captions);
    setListening(false);
  }
  async function trackMask() {
    const r = { ...timeline.selectedRegions()[0]! };
    const clip = project.clip(r.clipId)!;
    const { trackMask: track } = await import("./analysis");
    const found = await working("Tracking", (w) => track(footage, r, clip, timeline.cursor(), props.timeline.fps, w));
    if (!found) return;
    const now = regions().find((x) => x.id === r.id);
    if (!now || !found.x.length) return props.onNotice("Nothing to follow was found there.");
    const from = found.x[0]!.t;
    const joined = (name: "mask.x" | "mask.y", keys: typeof found.x) => [...(now.look.keys[name] ?? []).filter((k) => k.t < from - 1e-3), ...keys];
    await video.setRegions([{ id: r.id, values: { look: { ...now.look, keys: { ...now.look.keys, "mask.x": joined("mask.x", found.x), "mask.y": joined("mask.y", found.y) } } } }], "Track mask");
    if (!found.found) props.onNotice(`It was lost at ${found.until.toFixed(2)} s. Move the mask there and track again.`);
  }
  async function steady(smoothness: number | null) {
    const list = timeline.selectedRegions().map((r) => ({ ...r }));
    if (smoothness === null) return void (await video.setRegions(list.map((r) => ({ id: r.id, values: { steady: null } })), "Remove steadying"));
    const { steadyRegion } = await import("./analysis");
    for (const r of list) {
      const clip = project.clip(r.clipId);
      if (clip?.kind !== "video") continue;
      const found = await working(`Steadying ${clip.name}`, (w) => steadyRegion(footage, r, clip, smoothness, w));
      if (!found) return;
      await video.setRegions([{ id: r.id, values: { steady: found } }], "Steady camera");
    }
  }
  // Gives the picked title the movement of a tracked mask on a clip below the cursor.
  async function followMask() {
    const title = timeline.selectedRegions()[0]!;
    const at = timeline.cursor();
    const below = regions().find((r) => r.look.keys["mask.x"]?.length && at >= r.start && at < regionEnd(r));
    const natural = below && naturalSize(project, below, props.timeline);
    if (!below || !natural) return props.onNotice("Put the cursor on a clip with a tracked mask first.");
    const pointAt = (u: number) => { const look = lookAt(below.look, u); return pointOnTimeline(look, natural, props.timeline, look.mask ?? { x: 0.5, y: 0.5 }); };
    const start = pointAt(localTime(below, at));
    const look = lookAt(title.look, localOf(title));
    const keys = below.look.keys["mask.x"]!.map((k) => ({ t: localTime(title, timeOfLocal(below, k.t)), p: pointAt(k.t) }));
    const along = (axis: "x" | "y") => keys.map(({ t, p }) => ({ t, v: Math.round((look[axis] + p[axis] - start[axis]) * 100) / 100, ease: "linear" as const }));
    await video.setRegions([{ id: title.id, values: { look: { ...title.look, keys: { ...title.look.keys, x: along("x"), y: along("y") } } } }], "Follow mask");
  }

  // Regions moved into a timeline of their own, with that one as a clip in their place.
  async function nest() {
    const list = timeline.selectedRegions().map((r) => ({ ...r }));
    const start = Math.min(...list.map((r) => r.start));
    const { id: _, ...settings } = { ...props.timeline };
    const own = tracks().filter((t) => list.some((r) => r.trackId === t.id));
    const name = `${props.timeline.name} part`;
    const ids = await video.act("Make a timeline", "add", (d) => video.draftTimeline(d, { ...settings, name, gain: 1, effects: [], background: "transparent" }, own, list.map((r) => ({ ...r, start: r.start - start }))));
    const clip = await video.addClip({ ...emptyClip, name, kind: "timeline", made: { timelineId: ids[0]! } });
    await place("Use it as a clip", { ...plainRegion, kind: "clip", clipId: clip, start, length: Math.max(...list.map(regionEnd)) - start, look: { ...plainLook } }, list[0]!.trackId, (d) => video.draftEdit(d, { removed: list.map((r) => r.id) }));
  }

  // A generated video as a clip. One that carries on another goes right after it, from where the new part starts.
  async function addTake(take: Take) {
    const extension = take.blob.type === "video/webm" ? "webm" : "mp4";
    const words = take.prompt.replace(/[\\/:*?"<>|\n]+/g, " ").trim().slice(0, 48) || "Generated video";
    const [clipId] = await props.importFiles([new File([take.blob], `${words}.${extension}`, { type: take.blob.type || "video/mp4" })], { made: { prompt: take.prompt, model: take.model, take: take.id } });
    if (clipId === undefined) return;
    const before = take.continues;
    const earlier = before && video.state.clips.find((c) => c.made.take === before.id || `clip:${c.id}` === before.id);
    const last = earlier && regions().filter((r) => r.kind === "clip" && r.clipId === earlier.id).sort((a, b) => regionEnd(b) - regionEnd(a))[0];
    if (!before || !last) return props.onNotice("Added to the clips");
    const start = regionEnd(last);
    const length = Math.max(1 / props.timeline.fps, take.seconds - before.seconds);
    const onTrack = regions().filter((r) => r.trackId === last.trackId).map((r) => ({ ...r }));
    const crowded = onTrack.some((r) => r.start >= start - 0.005 && r.start < start + length);
    await place("Add clip", { ...plainRegion, kind: "clip", clipId, start, offset: before.seconds, length, look: { ...plainLook } }, last.trackId,
      (d) => { if (crowded) video.draftEdit(d, openGap(onTrack, start, length)); });
  }

  // Generated sound in the clips, and on the timeline too when `onTimeline`: a track for each of its files.
  async function addSound(take: AudioTake, onTimeline: boolean) {
    const start = take.from?.at ?? timeline.cursor();
    const ids = await props.importFiles(take.files.map((file) => takeFile(take, file)), { made: { prompt: take.prompt, model: take.model, credits: [takeCredit(take)] } });
    if (!onTimeline || !ids.length) return props.onNotice(`Added ${take.name} to the clips`);
    await video.act("Add generated sound", "add", (d) => ids.forEach((clipId, i) => {
      const file = take.files[i]!;
      const track = video.draftTrack(d, id, false, { name: file.name || take.name });
      video.draftRegion(d, { ...plainRegion, timelineId: id, kind: "clip", clipId, start, length: file.seconds, look: { ...plainLook } }, track);
    }));
  }

  let controls!: PreviewControls;
  // The last picture the preview drew, for the history.
  let drawn: HTMLCanvasElement | null = null;
  onCleanup(ctx.history.pictured?.(() => drawn) ?? (() => {}));
  const watchers = new Set<(canvas: HTMLCanvasElement) => void>();
  const rendered = async () => {
    const { from, to } = timeline.range() ?? { from: 0, to: timeline.end() };
    if (to <= from) return props.onNotice("The timeline is empty.");
    const { exportVideo } = await import("../media/video/write");
    const { width, height, fps } = props.timeline;
    const scale = Math.min(1, 960 / Math.max(width, height));
    const canvas = makeCanvas(Math.round((width * scale) / 2) * 2, Math.round((height * scale) / 2) * 2);
    const own = new Compositor(project, footage, effects, problem);
    const blob = await working("Rendering the preview", (w) => exportVideo("webm", canvas, { fps, count: Math.max(1, Math.round((to - from) * fps)), ...w }, (i) => own.draw(canvas, id, from + i / fps))).finally(() => own.close());
    if (blob) await controls.useRendered(blob, from, to);
  };

  const signatureNow = createMemo(() => signature(project, id));
  // Whether the files the timeline shows are here, so a clip that arrives is drawn.
  const ready = createMemo(() => regions().map((r) => { const clip = r.kind === "clip" ? project.clip(r.clipId) : undefined; return !clip?.url || clip.kind === "audio" || footage.here(clip) ? "1" : "0"; }).join(""));

  function pickAt(time: number, point: { x: number; y: number }) {
    const order = tracks().filter((t) => !t.hidden).map((t) => t.id);
    const hit = regions().filter((r) => order.includes(r.trackId) && r.kind !== "adjust" && time >= r.start && time < regionEnd(r))
      .sort((a, b) => order.indexOf(a.trackId) - order.indexOf(b.trackId)).find((r) => {
        const look = lookAt(r.look, localTime(r, time));
        const natural = naturalSize(project, r, props.timeline);
        if (!natural || look.opacity <= 0) return false;
        const [a, b] = [pointOnTimeline(look, natural, props.timeline, { x: 0, y: 0 }), pointOnTimeline(look, natural, props.timeline, { x: 1, y: 1 })];
        const turned = (p: { x: number; y: number }) => { const t = (-look.angle * Math.PI) / 180; const [x, y] = [p.x - look.x, p.y - look.y]; return { x: Math.abs(x * Math.cos(t) - y * Math.sin(t)), y: Math.abs(x * Math.sin(t) + y * Math.cos(t)) }; };
        const [corner, p] = [turned(a), turned(point)];
        return p.x <= Math.max(corner.x, turned(b).x) && p.y <= Math.max(corner.y, turned(b).y);
      });
    timeline.setSelected(hit ? [hit.id] : []);
    if (hit) timeline.setActiveTrack(hit.trackId);
  }

  function addMenu(e: MouseEvent) {
    ctx.openContextMenu(e, [
      ...titleStyles.map((style): MenuEntry => ({ label: style.label, icon: "design-text", action: () => run(addTitle(style)) })),
      { label: "Adjustment for the tracks below", icon: "design-effects", action: () => run(addAdjustment()) },
      { label: "Subtitles from a file", icon: "upload", action: () => captionPicker.click() },
      ...(ctx.ai?.speech && ctx.ai.on("speech") ? [{ label: "Subtitles from speech", icon: "mic" as const, action: () => setListening(true) }] : []),
      { label: "Subtitles from text", icon: "rename", action: () => setWriting("") },
    ]);
  }
  function regionMenu(e: MouseEvent, r: Region) {
    e.preventDefault();
    if (!timeline.selected().includes(r.id)) timeline.setSelected([r.id]);
    const clip = r.kind === "clip" ? project.clip(r.clipId) : undefined;
    const locked = !canEdit();
    ctx.openContextMenu(e, [
      { label: "Split at the cursor", icon: "flip-h", disabled: locked, action: () => run(timeline.split()) },
      { label: "Copy look", icon: "copy", action: () => setCopied(JSON.parse(JSON.stringify(r.look)) as Look) },
      { label: "Paste look", icon: "add", disabled: locked || !copied(), action: () => edit.set((look) => pastedLook(copied()!, look), "Paste look") },
      ...(clip?.hasSound && clip.kind !== "audio" ? [{ label: "Detach sound", icon: "volume", disabled: locked, action: detachSound }] : []),
      ...(clip?.made.timelineId ? [{ label: "Open its timeline", icon: "columns", action: () => props.openTimeline(clip.made.timelineId!) }] : []),
      { label: "Make a timeline of these", icon: "columns", disabled: locked, action: () => run(nest()) },
      { label: "Delete", icon: "delete", disabled: locked, action: () => run(timeline.remove()) },
      { label: "Delete and close the gap", icon: "remove", disabled: locked, action: () => run(timeline.removeAndClose()) },
    ]);
  }

  const extraKeys: Record<string, (e: KeyboardEvent) => void> = {
    title: () => { if (canEdit()) run(addTitle()); },
    transition: () => { if (canEdit() && timeline.selected().length) edit.set((look) => ({ ...look, transition: look.transition ?? { type: "dissolve", length: 0.5 } }), "Transition"); },
    freeze: () => { if (canEdit()) run(freeze()); },
    fullscreen: () => controls.fullscreen(),
    camera: (e) => { if (canEdit()) cutToCamera(Number(e.key) - 1); },
  };
  function keyDown(e: KeyboardEvent) {
    if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
    const extra = extraKeys[videoKeymap.find(e) ?? ""];
    if (!extra) return timelineKeyDown(e, videoKeymap, timeline, player, ctx.history);
    e.preventDefault();
    extra(e);
  }

  const region = (regionId: number, track: Track) =>
    <Show when={timeline.shownRegion(regionId) as Region | undefined}>{(r) => {
      const clip = () => (r().kind === "clip" ? project.clip(r().clipId) : undefined);
      const name = () => (r().kind === "title" ? "Title" : r().kind === "adjust" ? "Adjustment" : clip()?.name ?? "Missing clip");
      const heardClip = () => (clip()?.hasSound && r().gain > 0 ? clip() : undefined);
      const seen = () => (r().look.opacity > 0 || r().look.keys.opacity ? clip() : undefined);
      const strip = () => thumbs(shownClip(r())?.clip ?? seen());
      const pictureHeight = () => Math.max(20, (timeline.trackHeight() - 26) * (heardClip() && seen()?.kind !== "audio" ? 0.65 : 1));
      const status = () => { const c = clip(); return !c || !c.url ? undefined : audio.failed(c.id) && c.kind === "audio" ? "Cannot decode" : !footage.here(c) ? "Loading…" : undefined; };
      return (
        <RegionBox region={r()} zoom={timeline.zoom()} name={name()} selected={timeline.selected().includes(regionId)} muted={track.mute && track.hidden}
          status={status()} onPointerDown={(e) => timeline.regionDown(e, regionId)} onContextMenu={(e) => regionMenu(e, r())}
          onDblClick={() => { const inner = clip()?.made.timelineId; if (inner) props.openTimeline(inner); else timeline.setRange({ from: r().start, to: regionEnd(r()) }); }}>
          <Show when={seen()?.kind !== "audio" && (seen() || r().kind !== "clip")}>
            <div class="video-region-picture" style={{ height: `${pictureHeight()}px` }}><RegionPicture region={r()} clip={seen()} strip={seen() && strip()} zoom={timeline.zoom()} height={pictureHeight()} /></div>
          </Show>
          <Show when={heardClip() && audio.peaksOf(r().clipId)}>{(peaks) =>
            <Waveform region={r()} peaks={peaks()} zoom={timeline.zoom()} height={timeline.trackHeight()} scale={timeline.waveZoom()} mono={track.mono} />
          }</Show>
          <Show when={r().look.transition}>{(t) => <span class="video-transition" classList={{ alone: !regionBefore(regions(), r()) }} style={{ width: `${t().length * timeline.zoom()}px` }} />}</Show>
          <For each={keyTimes(r().look)}>{(u) => <span class="video-region-key" style={{ left: `${(timeOfLocal(r(), u) - r().start) * timeline.zoom()}px` }} />}</For>
        </RegionBox>
      );
    }}</Show>;

  const picked = () => {
    const r = timeline.selectedRegions()[0];
    const clip = r?.kind === "clip" ? project.clip(r.clipId) : undefined;
    return clip?.kind === "video" ? { id: `clip:${clip.id}`, name: clip.name, file: () => fetchClip(ctx, clip) } : null;
  };
  const activeTrack = () => tracks().find((t) => t.id === timeline.activeTrack()) ?? null;
  // The cursor stays on this timeline's frames, and a mask is only edited on the region that has it.
  createEffect(() => { if (!timeline.selectedRegions()[0]?.look.mask) untrack(() => setMasking(false)); });

  return (
    <div ref={timeline.setEditor} class="media-editor" tabIndex={-1} onKeyDown={keyDown}>
      <TimelineBar ctx={ctx} timeline={timeline} playback={player} bpm={props.timeline.bpm} gapLabel="Insert a gap" more={moreTools} grids={grids}
        onTempo={(bpm) => run(video.setTimeline(id, { bpm }, "Change tempo"))}
        tools={<>
          <button class="mw-button mw-box" title="Titles, subtitles and adjustments" disabled={!canEdit()} onClick={addMenu}><Icon name="add" size={15} />Add</button>
          <button class="icon-button" title="Render the selected time, or all of it, so slow effects play smoothly" aria-label="Render preview" disabled={!!work()} onClick={() => run(rendered())}><Icon name="activity" /></button>
        </>}>
        <div class="view-tools view-panes mw-box">
          <ShortcutsButton ctx={ctx} keymaps={[videoKeymap, historyKeymap]} hints={timelineHints} />
          <PaneButton panes={panes} pane="panels" icon="design-effects" label="Panels" side="right" />
        </div>
      </TimelineBar>
      <input ref={captionPicker} type="file" hidden accept=".srt,.vtt" onChange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (file) run(file.text().then((text) => addCaptions(parseCaptions(text)))); }} />
      <div class="media-body">
        <TimelineTools ctx={ctx} timeline={timeline} gapLabel="Insert a gap" more={moreTools} at="body" />
        <div class="media-column">
          {props.tabs}
          <Show when={writing() !== null}>
            <div class="video-captions">
              <textarea class="mw-input mw-box" rows={3} aria-label="Subtitle text" placeholder="What is said in the selected time. It is split into subtitles by length." value={writing()!} onInput={(e) => setWriting(e.currentTarget.value)} />
              <button class="mw-button primary mw-box" disabled={!writing()!.trim()} onClick={writeCaptions}>Add subtitles</button>
              <button class="mw-button mw-box" onClick={() => setWriting(null)}>Cancel</button>
            </div>
          </Show>
          <Show when={listening() && ctx.ai?.speech}>{(speech) =>
            <SpeechBar speech={speech()} busy={!!work()} ranged={!!timeline.range()} onWrite={(language) => run(writeSpeech(language))} onClose={() => setListening(false)} onError={fail} />}</Show>
          <Preview project={project} compositor={compositor} timeline={props.timeline} cursor={timeline.cursor()} end={timeline.end()} playing={player.playing()}
            signature={signatureNow()} ready={ready()} edit={edit} masking={masking()} controls={(c) => { controls = c; }} onDrawn={(canvas) => { drawn = canvas; watchers.forEach((watch) => watch(canvas)); }}
            onPick={pickAt} onError={problem} />
          <div class="video-tracks" style={{ height: `${panelWidth("video.timeline") ?? 320}px` }}>
            <ResizeHandle edge="top" label="Resize the timeline" setWidth={(h) => setPanelWidth("video.timeline", h)} save={() => savePanelWidth("video.timeline")} />
            <TimelineTracks timeline={timeline} playback={player} tracks={tracks()} region={region}
              head={(track) => <TrackHead track={track} level={player.levelOf(track.id)} active={timeline.activeTrack() === track.id} canEdit={canEdit()}
                onSelect={() => { timeline.setActiveTrack(track.id); setTab("track"); }}
                onChange={(values, label) => run(video.setTrack(track.id, values, label))} onPreview={(values) => video.previewTrack(track.id, values)}>
                <button class="media-toggle" classList={{ on: track.hidden }} aria-pressed={track.hidden} title={track.hidden ? "Show its pictures" : "Hide its pictures"} aria-label={track.hidden ? "Show" : "Hide"} disabled={!canEdit()}
                  onClick={() => run(video.setTrack(track.id, { hidden: !track.hidden }, "Hide track"))}><Icon name={track.hidden ? "hidden" : "visible"} size={13} /></button>
              </TrackHead>}
              onAddTrack={() => run(video.addTrack(id).then(timeline.setActiveTrack))}
              accepts={(types) => [clipDrag, sourceDrag, "Files"].some((type) => types.includes(type))} onDrop={drop}
              newTrackText="Drop a clip here for a new track" emptyText="Drop a clip here to start" />
          </div>
        </div>
        <div class="design-side media-side" ref={panes.ref("panels")} classList={panes.classes("panels", "right")} style={{ width: panelWidth("video.panels") ? `${panelWidth("video.panels")}px` : undefined }}>
          <VideoPanels tab={tab()} onTab={setTab} ctx={ctx} video={video} store={store} edit={edit} timeline={props.timeline} track={activeTrack()} tracks={tracks()} regions={timeline.selectedRegions()}
            clips={video.clips()} effects={effects()} range={timeline.range()} end={timeline.end()} cursor={timeline.cursor()} masking={masking()} onMasking={setMasking} work={work()} canEdit={canEdit}
            generating={{ size: () => ({ w: props.timeline.width, h: props.timeline.height }), frame: () => controls.frame(), add: addTake, picked }}
            generatingSound={{
              picked: () => pickedSound(mix(), timeline.selectedRegions(), timeline.range(), (r) => project.clip(r.clipId)?.name ?? "Sound"),
              bpm: () => props.timeline.bpm, add: addSound,
            }}
            onSeek={timeline.seek} onError={fail} onNotice={props.onNotice} watchPicture={(watch) => { watchers.add(watch); return () => watchers.delete(watch); }}
            split={() => run(timeline.split())} duplicate={() => run(timeline.duplicate())} remove={() => run(timeline.remove())} detachSound={detachSound} freeze={() => run(freeze())}
            trackMask={() => run(trackMask())} steady={(s) => run(steady(s))} followMask={() => run(followMask())} cutToCamera={cutToCamera}
            sourceTarget={video.sources.target} addFile={(file, credits) => props.importFiles([file], { made: { credits } })} />
          <ResizeHandle edge="left" label="Resize panels" setWidth={(w) => setPanelWidth("video.panels", w)} save={() => savePanelWidth("video.panels")} />
        </div>
      </div>
    </div>
  );
}

export const emptyClip: Omit<Clip, "id"> = { name: "", kind: "video", url: "", previewUrl: "", mime: "", size: 0, duration: 0, width: 0, height: 0, fps: 0, hasSound: false, link: null, made: {} };
