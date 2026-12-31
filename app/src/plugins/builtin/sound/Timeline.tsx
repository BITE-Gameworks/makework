// A timeline: tracks of regions over a ruler, like a multitrack editor, with the transport above and panels beside.
import { Show, type JSX, createMemo, createSignal, onCleanup } from "solid-js";
import { Icon } from "../../../theme/icons";
import ResizeHandle from "../../../ui/ResizeHandle";
import { createPanes, PaneButton } from "../../../ui/narrowPanes";
import type { ChannelContext } from "../../types";
import { panelWidth, savePanelWidth, setPanelWidth } from "../canvas/panels";
import { render, type Mix } from "../media/audioEngine";
import { createClipAudio } from "../media/clipAudio";
import { createPlayback } from "../media/createPlayback";
import { keepFocus } from "../../../core/history";
import { createTimeline } from "../media/createTimeline";
import RegionBox from "../media/RegionBox";
import { regionEnd } from "../media/regions";
import { sourceDrag } from "../media/sources";
import { draggedSource } from "../media/SourceTree";
import TimelineBar from "../media/TimelineBar";
import type { ToolGroup } from "../../../ui/ToolPalette";
import { newEffect } from "../media/audioEffects";
import TimelineTools from "../media/TimelineTools";
import { regionEntries, timelineHints, timelineKeyDown } from "../media/timelineKeys";
import TimelineTracks from "../media/TimelineTracks";
import TrackHead from "../media/TrackHead";
import { encodeWav } from "../media/wav";
import { flourish } from "../../../ui/flourish";
import { arrangementPicture } from "../media/arrangementPicture";
import Waveform from "../media/Waveform";
import { pickedSound } from "../media/pickedSound";
import { takeCredit, takeFile, type AudioTake } from "../generate/audioTakes";
import type { Sound } from "./data";
import { saveBlob } from "../../../ui/saveBlob";
import { clipDrag, type Region, type Timeline, type Track } from "./model";
import ShortcutsButton from "../../ShortcutsButton";
import { historyKeymap } from "../../../core/keymap";
import { soundKeymap } from "./keys";
import SoundPanels, { type PanelTab } from "./Panels";
import type { Search } from "./foundSounds";
import type { SoundResult } from "../../../core/userServer";

export interface TimelineProps {
  ctx: ChannelContext;
  sound: Sound;
  timeline: Timeline;
  search?: Search;
  addFound(r: SoundResult): Promise<number | null>;
  importFiles(files: File[]): Promise<void>;
  onError(e: unknown): void;
  onNotice(text: string): void;
  // The open timelines' tabs, under the toolbar.
  tabs?: JSX.Element;
}

export default function TimelineEditor(props: TimelineProps) {
  const { ctx, sound } = props;
  const canEdit = () => ctx.can("edit_content");
  const fail = props.onError;
  const id = props.timeline.id;
  const tracks = createMemo(() => sound.tracksOf(id));
  const regions = createMemo(() => sound.regionsOf(id));
  const clipById = createMemo(() => new Map(sound.clips().map((c) => [c.id, c])));
  const panes = createPanes<"panels">("sound");
  const [tab, setTab] = createSignal<PanelTab>("clip");

  const audio = createClipAudio({ files: ctx.files!, clip: (clipId) => clipById().get(clipId), used: () => regions().map((r) => r.clipId) });
  const timeline = createTimeline<Region>({
    viewKey: `sound.view.${ctx.workspace.id}.${id}`,
    copies: { from: `sound:${ctx.workspace.id}:${ctx.channel.id}`, into: { timelineId: id } },
    tracks, regions, canEdit, bpm: () => props.timeline.bpm,
    clipLength: (r) => audio.bufferOf(r.clipId)?.duration ?? Infinity,
    edit: sound.editRegions,
    onSeek: (time) => playback.seek(time),
    onPickRegion: () => { if (tab() !== "clip" && tab() !== "track" && tab() !== "generate") setTab("clip"); },
    onError: fail, onNotice: props.onNotice, onSnap: () => { if (!playback.playing()) ctx.playSound("snap"); },
  });
  keepFocus(ctx.history, timeline.editor);

  // A new mix only when something heard changed, so reloads that change nothing don't restart playback.
  const mix = createMemo<Mix<Region, Track, Timeline> & { key: string }>((previous) => {
    const buffers = audio.all();
    const parts = { timeline: { ...props.timeline }, tracks: tracks().map((t) => ({ ...t })), regions: regions().map((r) => ({ ...r })) };
    const key = JSON.stringify([parts, [...buffers.keys()], audio.version()]);
    return previous?.key === key ? previous : { ...parts, buffers, key };
  });
  const playback = createPlayback({ timeline, mix, loading: audio.loading, onNotice: props.onNotice });

  // `trackId` null puts the sound on a new track.
  async function addClipAt(clipId: number, trackId: number | null, time: number) {
    const buffer = await audio.need(clipId);
    const region = { timelineId: id, clipId, start: Math.max(0, timeline.snap(time)), offset: 0, length: buffer.duration, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [] };
    const ids = await sound.act("Add sound", "add", (d) => {
      const track = trackId ?? sound.draftTrack(d, id);
      sound.draftRegion(d, region, track);
    });
    const regionId = ids.at(-1);
    if (regionId) timeline.setSelected([regionId]);
    timeline.setActiveTrack(trackId ?? ids[0] ?? null);
  }
  async function addFilesAt(files: File[], trackId: number | null, time: number) {
    const before = new Set(sound.state.clips.map((c) => c.id));
    await props.importFiles(files);
    for (const c of [...sound.state.clips].reverse().filter((c) => !before.has(c.id))) {
      await addClipAt(c.id, trackId, time);
      time += c.duration;
    }
  }
  async function addSourceAt(file: { channelId: number; itemId: number }, trackId: number | null, time: number) {
    const item = sound.sources.itemsOf(file.channelId)?.get(file.itemId);
    if (item) await addClipAt(await sound.linkClip(file.channelId, item), trackId, time);
  }
  function drop(data: DataTransfer, trackId: number | null, time: number) {
    const clip = data.getData(clipDrag);
    const source = draggedSource(data);
    const files = [...data.files];
    if (clip) void addClipAt(Number(clip), trackId, time).catch(fail);
    else if (source) void addSourceAt(source, trackId, time).catch(fail);
    else if (files.length) void addFilesAt(files, trackId, time).catch(fail);
  }

  // A generated sound in the library, and on the timeline too when `place`: a track for each of its files.
  async function addTake(take: AudioTake, place: boolean) {
    const added: { clipId: number; name: string; length: number }[] = [];
    for (const file of take.files) {
      const clipId = await sound.addClip(takeFile(take, file), [takeCredit(take)], file.seconds);
      if (clipId === null) return;
      added.push({ clipId, name: file.name || take.name, length: file.seconds });
    }
    if (!place) return props.onNotice(`Added ${take.name} to the library`);
    const start = take.from?.at ?? timeline.cursor();
    await sound.act("Add generated sound", "add", (d) => added.forEach(({ clipId, name, length }, i) =>
      sound.draftRegion(d, { timelineId: id, clipId, start, offset: 0, length, gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [] }, sound.draftTrack(d, id, { name }, i))));
  }

  onCleanup(ctx.history.pictured?.(() => arrangementPicture(tracks(), regions(), timeline.end())) ?? (() => {}));

  const run = (work: Promise<unknown>) => void work.catch(fail);
  const switched = (type: string) => (r: Region) => ({ effects: r.effects.some((e) => e.type === type) ? r.effects.filter((e) => e.type !== type) : [...r.effects, newEffect(type)] });
  const soundTool = (type: string, label: string, icon: string, hint: string) =>
    ({ id: type, label, icon, hint: `${hint}. Again to stop that`, disabled: () => !canEdit() || !timeline.selected().length, run: () => run(timeline.adjust(label, "design-effects", switched(type))) });
  const moreTools: ToolGroup[] = [{ label: "Play with it", items: [
    soundTool("reverse", "Backwards", "back", "Plays the selected regions from end to start"),
    soundTool("echo", "Echo", "refresh", "Repeats what is heard, softer each time"),
    soundTool("reverb", "Big room", "layout-grid", "Sounds as if played in a hall"),
    soundTool("telephone", "Telephone", "headset", "Thin and far away, like a call"),
    soundTool("robot", "Robot", "bot", "Turns a voice into a machine's"),
  ] }];
  const downloadMix = async () => {
    saveBlob(encodeWav(await render(mix(), 0, Math.max(0.1, timeline.end()))), `${props.timeline.name.replace(/[\\/:*?"<>|]+/g, "-")}.wav`);
    flourish(ctx.playSound);
  };
  const activeTrack = () => tracks().find((t) => t.id === timeline.activeTrack()) ?? null;

  const region = (regionId: number, track: Track) =>
    <Show when={timeline.shownRegion(regionId)}>{(r) => {
      const peaks = () => audio.peaksOf(r().clipId);
      const failed = () => audio.failed(r().clipId);
      return (
        <RegionBox region={r()} zoom={timeline.zoom()} name={clipById().get(r().clipId)?.name ?? "Missing sound"} selected={timeline.selected().includes(regionId)} muted={track.mute}
          failed={failed()} status={failed() ? "Cannot decode" : peaks() ? undefined : "Loading…"} onPointerDown={(e) => timeline.regionDown(e, regionId)}
          onContextMenu={(e) => { e.preventDefault(); ctx.openContextMenu(e, regionEntries(timeline, regionId)); }}
          onDblClick={() => { timeline.setCursor(r().start); timeline.setRange({ from: r().start, to: regionEnd(r()) }); }}>
          <Waveform region={r()} peaks={peaks()} zoom={timeline.zoom()} height={timeline.trackHeight()} scale={timeline.waveZoom()} mono={track.mono} />
        </RegionBox>
      );
    }}</Show>;

  return (
    <div ref={timeline.setEditor} class="media-editor" tabIndex={-1} onKeyDown={(e) => timelineKeyDown(e, soundKeymap, timeline, playback, ctx.history)}>
      <TimelineBar ctx={ctx} timeline={timeline} playback={playback} bpm={props.timeline.bpm} gapLabel="Insert silence" more={moreTools}
        onTempo={(bpm) => run(sound.setTimeline(id, { bpm }, "Change tempo"))}
        tools={<button class="icon-button" title="Download the mix (WAV). More formats, stems and the timeline file are in Mix > Export." aria-label="Download mix"
          onClick={() => run(downloadMix())}><Icon name="download" /></button>}>
        <div class="view-tools view-panes mw-box">
          <ShortcutsButton ctx={ctx} keymaps={[soundKeymap, historyKeymap]} hints={timelineHints} />
          <PaneButton panes={panes} pane="panels" icon="design-effects" label="Panels" side="right" />
        </div>
      </TimelineBar>
      <div class="media-body">
        <TimelineTools ctx={ctx} timeline={timeline} gapLabel="Insert silence" more={moreTools} at="body" />
        <div class="media-column">
          {props.tabs}
          <TimelineTracks timeline={timeline} playback={playback} tracks={tracks()} region={region}
            head={(track) => <TrackHead track={track} level={playback.levelOf(track.id)} active={timeline.activeTrack() === track.id} canEdit={canEdit()}
              onSelect={() => { timeline.setActiveTrack(track.id); setTab("track"); }}
              onChange={(values, label) => run(sound.setTrack(track.id, values, label))} onPreview={(values) => sound.previewTrack(track.id, values)} />}
            tools={<button class="mw-button" title="Waveform magnification only. Audio gain stays unchanged." onClick={() => timeline.setWaveZoom(timeline.waveZoom() === 8 ? 1 : timeline.waveZoom() * 2)}>{timeline.waveZoom()}×</button>}
            onAddTrack={() => run(sound.addTrack(id).then(timeline.setActiveTrack))}
            accepts={(types) => [clipDrag, sourceDrag, "Files"].some((type) => types.includes(type))} onDrop={drop}
            newTrackText="Drop a sound here for a new track" emptyText="Drop a sound here to start" />
        </div>
        <div class="design-side media-side" ref={panes.ref("panels")} classList={panes.classes("panels", "right")} style={{ width: panelWidth("sound.panels") ? `${panelWidth("sound.panels")}px` : undefined }}>
          <SoundPanels tab={tab()} onTab={setTab} ctx={ctx} sound={sound} timeline={props.timeline} track={activeTrack()} regions={timeline.selectedRegions()}
            clips={clipById()} mix={mix} range={timeline.range()} bufferFor={audio.need} search={props.search} addFound={props.addFound}
            generating={{
              picked: () => pickedSound(mix(), timeline.selectedRegions(), timeline.range(), (r) => clipById().get(r.clipId)?.name ?? "Sound"),
              bpm: () => props.timeline.bpm, add: addTake,
            }}
            addAtCursor={(clipId) => addClipAt(clipId, timeline.activeTrack(), timeline.cursor())} canEdit={canEdit()} onError={fail} onNotice={props.onNotice}
            split={() => run(timeline.split())} duplicate={() => run(timeline.duplicate())} remove={() => run(timeline.remove())} />
          <ResizeHandle edge="left" label="Resize panels" setWidth={(w) => setPanelWidth("sound.panels", w)} save={() => savePanelWidth("sound.panels")} />
        </div>
      </div>
    </div>
  );
}
