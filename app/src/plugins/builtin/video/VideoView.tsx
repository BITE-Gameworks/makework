// A video channel: timelines and clips on the left, and the open timeline to edit.
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { userMessage } from "../../../api/client";
import { historyKeymap } from "../../../core/keymap";
import { creditLine } from "../../../core/credits";
import { CreditsDialog } from "../../../ui/Credits";
import { Icon } from "../../../theme/icons";
import HistoryControls from "../../../ui/HistoryControls";
import StarterTiles from "../../../ui/StarterTiles";
import { refreshRenders } from "../media/renders";
import { timelineWork } from "./source";
import { filesIn, fromDrop } from "../../../ui/uploadTree";
import { tables } from "./model";
import { PaneButton, createPanes } from "../../../ui/narrowPanes";
import Notice from "../../../ui/Notice";
import SearchField from "../../../ui/SearchField";
import ShortcutsButton from "../../ShortcutsButton";
import type { ChannelContext, MenuEntry, SourceItem } from "../../types";
import { RenameInput, TimelineList, TimelineTabs, createOpenTimelines } from "../media/library";
import { formatTime } from "../media/regions";
import { sourceDrag } from "../media/sources";
import SourceTree, { draggedSource } from "../media/SourceTree";
import { timelineHints } from "../media/timelineKeys";
import { soundOffset } from "../media/video/soundSync";
import { describeFile, fetchClip, lightCopy, needsLightCopy, readClipSound } from "./clipFiles";
import { createVideo } from "./data";
import VideoEditor, { emptyClip } from "./Editor";
import { videoKeymap } from "./keys";
import { clipCredits, clipDrag, clipIcon, kindOfFile, type Clip } from "./model";

const formatSize = (bytes: number) => (bytes < 1024 ** 2 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`);

// Making a whole video is slow, so it waits until the work rests.
const renderDelay = 60_000;

export default function VideoView(props: { context: ChannelContext }) {
  const ctx = props.context;
  if (!ctx.files) return <p class="code-empty">Video needs workspace file storage.</p>;
  if (typeof VideoDecoder === "undefined") return <p class="code-empty">Editing video needs the desktop app: this browser can't read videos frame by frame.</p>;
  // Its size too: live work in another channel has none in the list.
  const describe = async (item: Pick<SourceItem, "url" | "name" | "mime">) => {
    const file = await fetchClip(ctx, item);
    return { ...(await describeFile(file, ctx.convert)), size: file.size };
  };
  const video = createVideo(ctx, describe);
  const canEdit = () => ctx.can("edit_content");
  refreshRenders(ctx, tables.renders, (id) => timelineWork(ctx.api, ctx, ctx.channel.id, id), renderDelay);
  const panes = createPanes<"explorer">();
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const fail = (e: unknown) => setError(userMessage(e));
  const run = (work: Promise<unknown>) => void work.catch(fail);
  const timelines = createOpenTimelines(ctx, { key: "video", timelines: () => video.state.timelines, loaded: video.loaded });
  const openTimeline = (id: number) => { timelines.show(id); panes.close(); };

  const [filter, setFilter] = createSignal("");
  const [renaming, setRenaming] = createSignal<number | null>(null);
  const [renamingTimeline, setRenamingTimeline] = createSignal<number | null>(null);
  const [picked, setPicked] = createSignal<number[]>([]);
  // Clips of timelines show as those timelines, so only the others are listed.
  const listed = createMemo(() => video.state.clips.filter((c) => c.kind !== "timeline"));
  const shown = createMemo(() => listed().filter((c) => c.name.toLowerCase().includes(filter().trim().toLowerCase())));
  let picker!: HTMLInputElement;

  // Small copies are made one after another.
  const [copying, setCopying] = createSignal<{ name: string; share: number } | null>(null);
  const stop = new AbortController();
  onCleanup(() => stop.abort());
  let copies = Promise.resolve();
  const makeCopy = (clipId: number, file?: File) => {
    copies = copies.then(async () => {
      const clip = video.clips().get(clipId);
      if (!clip || stop.signal.aborted) return;
      setCopying({ name: clip.name, share: 0 });
      const source = file ?? await fetchClip(ctx, clip, stop.signal);
      const copy = await lightCopy(ctx, source, stop.signal, (share) => setCopying({ name: clip.name, share }));
      const { url } = await ctx.files!.store(new File([copy], `${clip.name} (small).mp4`, { type: "video/mp4" }));
      // A newer version of the file has come meanwhile.
      if (video.clips().get(clipId)?.url === clip.url) await video.describeClip(clipId, { previewUrl: url });
    }).catch((e) => { if (!stop.signal.aborted) fail(e); }).finally(() => setCopying(null));
  };

  async function importFiles(files: File[], more: Partial<Clip> = {}): Promise<number[]> {
    const ids: number[] = [];
    const usable = files.filter((file) => kindOfFile({ name: file.name, mime: file.type }));
    for (const file of usable) {
      const found = await describeFile(file, ctx.convert);
      const to = video.sources.target();
      const id = to
        ? await ctx.sources!.add(to.id, file).then((item) => item && video.addClip({ ...emptyClip, ...found, ...more, name: item.name, url: item.url, mime: item.mime, size: item.size, link: { channelId: to.id, itemId: item.id, locked: false } }))
        : await ctx.files!.upload(file, ({ url, name, mime, size }) => video.addClip({ ...emptyClip, ...found, ...more, name, url, mime, size }));
      if (id === null) continue;
      ids.push(id);
      if (video.lightCopies() && needsLightCopy({ kind: found.kind, size: file.size, previewUrl: "" })) makeCopy(id, file);
    }
    const skipped = files.length - usable.length;
    if (skipped) setNotice(`Skipped ${skipped} ${skipped === 1 ? "file that isn't" : "files that aren't"} video, pictures or sound.`);
    return ids;
  }
  async function linkSource(channelId: number, itemId: number): Promise<number | null> {
    const item = video.sources.itemsOf(channelId)?.get(itemId);
    if (!item) return null;
    const have = video.linkedClip(channelId, item);
    if (have) return have.id;
    if (!item.url) setNotice(`Making ${item.name} from the work in ${video.sources.nameOf(channelId)}…`);
    const file = await video.sources.ready(channelId, item);
    if (!item.url) setNotice("");
    const { url, name, mime } = file;
    return video.addClip({ ...emptyClip, ...(await describe(file)), name, url, mime, link: { channelId, itemId, locked: false } });
  }
  const addDropped = async (data: DataTransfer | null) => {
    const source = data && draggedSource(data);
    if (source) await linkSource(source.channelId, source.itemId);
    else if (data) await importFiles(filesIn(await fromDrop(data)));
  };
  const newTimeline = async () => {
    const last = video.state.timelines.at(-1);
    const { width, height, fps } = last ?? { width: 1920, height: 1080, fps: 30 };
    openTimeline(await video.addTimeline({ name: `Timeline ${video.state.timelines.length + 1}`, width, height, fps, background: "#000000", bpm: 120, gain: 1, effects: [] }));
  };

  const startClip = async () => {
    const { addTitledClip } = await import("./starter");
    const id = await addTitledClip(video, importFiles);
    if (id !== null) openTimeline(id);
  };

  // Several recordings of the same moment as one clip to cut between, lined up by their sound.
  async function makeCameras(ids: number[]) {
    const clips = ids.map((id) => video.clips().get(id)!).filter((c) => c.kind === "video");
    const silent = clips.find((c) => !c.hasSound);
    if (silent) throw new Error(`${silent.name} has no sound to line it up by.`);
    setNotice("Lining the cameras up by their sound…");
    const rate = 8000;
    const mono = async (clip: Clip) => {
      const sound = await readClipSound(ctx, clip, clip.previewUrl || clip.url);
      const context = new OfflineAudioContext(1, Math.max(1, Math.ceil(sound.duration * rate)), rate);
      const source = Object.assign(context.createBufferSource(), { buffer: sound });
      source.connect(context.destination);
      source.start();
      return (await context.startRendering()).getChannelData(0);
    };
    const first = await mono(clips[0]!);
    const found = [{ clipId: clips[0]!.id, offset: 0, confidence: 1 }];
    for (const clip of clips.slice(1)) {
      const { seconds, confidence } = soundOffset(first, await mono(clip), rate);
      found.push({ clipId: clip.id, offset: seconds, confidence });
    }
    const start = Math.min(...found.map((c) => c.offset));
    const cameras = found.map(({ clipId, offset }) => ({ clipId, offset: offset - start }));
    const { width, height, fps } = clips[0]!;
    await video.addClip({ ...emptyClip, name: `${clips[0]!.name.replace(/\.[^.]+$/, "")} cameras`, kind: "cameras", width, height, fps, hasSound: true, made: { cameras },
      duration: Math.max(...cameras.map((c, i) => c.offset + clips[i]!.duration)) });
    const unsure = found.filter((c) => c.confidence < 0.3).map((c) => video.clips().get(c.clipId)?.name);
    setNotice(unsure.length ? `Made a camera clip. Check ${unsure.join(", ")}: its sound barely matches the others.` : "Made a camera clip. Add it to a timeline and press 1 to 9 to cut between the cameras.");
  }

  const isGone = (clip: Clip) => !!clip.link && video.sources.linkedItem(clip.link) === null;
  const details = (clip: Clip) => [
    clip.duration && formatTime(clip.duration, false), clip.kind === "cameras" ? `${clip.made.cameras?.length} cameras` : formatSize(clip.size),
    clip.previewUrl && "small copy", clip.made.prompt && "generated", clip.link && (isGone(clip) ? "source gone, last version kept" : video.sources.nameOf(clip.link.channelId)),
  ].filter(Boolean).join(" · ");
  const pick = (e: MouseEvent, id: number) => setPicked(e.ctrlKey || e.metaKey ? (picked().includes(id) ? picked().filter((x) => x !== id) : [...picked(), id]) : [id]);

  const [crediting, setCrediting] = createSignal<Clip | null>(null);
  function clipMenu(e: MouseEvent, clip: Clip) {
    e.preventDefault();
    if (!picked().includes(clip.id)) setPicked([clip.id]);
    const ids = picked();
    const locked = !canEdit();
    ctx.openContextMenu(e, [
      ...(clip.url ? [{ label: "Open", icon: "open-external", action: () => ctx.files!.open(clip) }] : []),
      ...(ids.length > 1 ? [{ label: "Make a camera clip of these", icon: "camera", disabled: locked, action: () => run(makeCameras(ids)) }] : []),
      ...(clip.kind === "video" ? [{ label: clip.previewUrl ? "Remove its small copy" : "Make a small copy to edit with", icon: "download", disabled: locked,
        action: () => (clip.previewUrl ? run(video.describeClip(clip.id, { previewUrl: "" })) : makeCopy(clip.id)) }] : []),
      ...(clip.link && !isGone(clip) ? [
        { label: `Show in ${video.sources.nameOf(clip.link.channelId)}`, icon: "forward", action: () => ctx.sources!.open(clip.link!.channelId, clip.link!.itemId) },
        { label: "Follow new versions", icon: clip.link.locked ? "link" : "check", disabled: locked, action: () => run(video.setClip(clip.id, { link: { ...clip.link!, locked: !clip.link!.locked }, url: video.clips().get(clip.id)!.url }, "Follow new versions", "link")) },
      ] : []),
      { label: "Rename", icon: "rename", disabled: locked, action: () => setRenaming(clip.id) },
      ...(clip.kind !== "timeline" && clip.kind !== "cameras" ? [{ label: "Edit credits", icon: "info", disabled: locked, action: () => setCrediting(clip) }] : []),
      { label: ids.length > 1 ? "Delete these" : "Delete", icon: "delete", disabled: locked, action: () => run(video.deleteClips(ids)) },
    ]);
  }
  function timelineMenu(e: MouseEvent, id: number) {
    e.preventDefault();
    const timeline = timelines.find(id);
    if (!timeline) return;
    const asClip = video.state.clips.find((c) => c.made.timelineId === id);
    const entries: MenuEntry[] = [
      { label: "Open", icon: "open-external", action: () => openTimeline(id) },
      ...(timelines.active() !== null && timelines.active() !== id ? [{ label: "Use as a clip in the open timeline", icon: "add", disabled: !canEdit(), action: () => run((async () => {
        const clipId = asClip?.id ?? await video.addClip({ ...emptyClip, name: timeline.name, kind: "timeline", made: { timelineId: id } });
        setInsert(clipId);
      })()) }] : []),
      { label: "Rename", icon: "rename", disabled: !canEdit(), action: () => setRenamingTimeline(id) },
      { label: "Delete", icon: "delete", disabled: !canEdit(), action: () => run(video.deleteTimeline(id)) },
    ];
    ctx.openContextMenu(e, entries);
  }
  // A clip to put at the cursor of the open timeline.
  const [insert, setInsert] = createSignal<number | null>(null);
  createEffect(() => { timelines.active(); setInsert(null); });

  const [dropping, setDropping] = createSignal(false);
  const tabsRow = () => <TimelineTabs timelines={timelines} onMenu={timelineMenu}><PaneButton panes={panes} pane="explorer" icon="folder" label="Library" /></TimelineTabs>;

  return (
    <div class="code-view media-library-view">
      <aside class="code-explorer media-explorer" classList={{ ...panes.classes("explorer", "left"), dropping: dropping() }}
        onDragOver={(e) => { if (["Files", sourceDrag].some((type) => e.dataTransfer?.types.includes(type))) { e.preventDefault(); setDropping(true); } }}
        onDragLeave={() => setDropping(false)}
        onDrop={(e) => { e.preventDefault(); setDropping(false); if (canEdit()) run(addDropped(e.dataTransfer)); }}>
        <TimelineList timelines={video.state.timelines} active={timelines.active()} canEdit={canEdit()} renaming={renamingTimeline()} onRename={setRenamingTimeline}
          onOpen={openTimeline} onNew={() => run(newTimeline())} onMenu={timelineMenu} onRenamed={(id, name) => run(video.setTimeline(id, { name }, "Rename timeline"))} />
        <div class="code-explorer-head">
          <span>Clips <small class="media-count">{listed().length}</small></span>
          <button class="icon-button" classList={{ on: video.lightCopies() }} aria-pressed={video.lightCopies()} disabled={!canEdit()} aria-label="Sync previews"
            title={video.lightCopies() ? "Sync previews: members get small copies of large videos, and the originals only for export. Click to sync originals." : "Large videos are synced whole. Click to give members small copies to edit with."}
            onClick={() => run(video.setLightCopies(!video.lightCopies()))}><Icon name="download" /></button>
          <button class="icon-button" title="Import videos, pictures and sound" aria-label="Import files" disabled={!canEdit()} onClick={() => picker.click()}><Icon name="upload" /></button>
        </div>
        <Show when={copying()}>{(c) => <p class="code-hint" role="status">Making a small copy of {c().name}, {Math.round(c().share * 100)}%</p>}</Show>
        <input ref={picker} type="file" multiple hidden accept="video/*,image/*,audio/*,.mkv"
          onChange={(e) => { const list = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; run(importFiles(list)); }} />
        <div class="media-filter"><SearchField placeholder="Filter clips" label="Filter clips" value={filter()} onInput={setFilter} /></div>
        <div class="code-tree mw-scroll-fade media-clips" role="tree" aria-label="Clips">
          <For each={shown()} fallback={<p class="code-hint">{listed().length ? "No matching clips." : "Import videos, pictures and sound, or drop them here."}</p>}>{(clip) =>
            <div class="code-tree-item media-clip" classList={{ selected: picked().includes(clip.id) }} style={{ "--depth": 0 }} role="treeitem" draggable={canEdit()} title={[clip.made.prompt || clip.name, ...clipCredits(clip).map((c) => creditLine(c))].join("\n")}
              onDragStart={(e) => { e.dataTransfer!.setData(clipDrag, (picked().includes(clip.id) ? picked() : [clip.id]).join(",")); e.dataTransfer!.effectAllowed = "copy"; }}
              onClick={(e) => pick(e, clip.id)} onDblClick={() => clip.url && ctx.files!.open(clip)} onContextMenu={(e) => clipMenu(e, clip)}>
              <Icon name={clipIcon[clip.kind]} size={15} />
              <Show when={renaming() === clip.id} fallback={<span class="code-tree-name media-clip-name">{clip.name}<small>{details(clip)}</small></span>}>
                <RenameInput value={clip.name} onDone={(name) => { setRenaming(null); if (name) run(video.setClip(clip.id, { name }, "Rename clip")); }} />
              </Show>
            </div>
          }</For>
        </div>
        <SourceTree ctx={ctx} sources={video.sources} canEdit={canEdit()} query={filter()} what="videos, pictures or sounds" hint="Connect a channel to use its files here. New clips are then kept there." onError={fail}
          onOpen={(channelId, item) => run(video.sources.ready(channelId, item).then((file) => ctx.files!.open(file)))}
          menu={(channelId, item) => [{ label: "Add to clips", icon: "add", disabled: !canEdit(), action: () => run(linkSource(channelId, item.id)) }]} />
      </aside>
      <main class="code-main">
        <Show when={!timelines.current()}>
          <div class="media-options">
            <div class="view-tools view-history mw-box"><HistoryControls history={ctx.history} onError={fail} /></div>
            <div class="view-tools view-panes mw-box"><ShortcutsButton ctx={ctx} keymaps={[videoKeymap, historyKeymap]} hints={timelineHints} /></div>
          </div>
          {tabsRow()}
        </Show>
        <Notice message={error()} onDismiss={() => setError("")} />
        <Notice tone="info" message={error() ? "" : notice()} onDismiss={() => setNotice("")} />
        <Show when={timelines.current()} keyed fallback={
          <div class="code-empty media-empty">
            <Icon name="channel-video" size={40} />
            <p>{video.state.timelines.length ? "Open a timeline to edit it." : "Make a timeline, then drag clips onto its tracks."}</p>
            <button class="mw-button primary mw-box" disabled={!canEdit()} onClick={() => run(newTimeline())}><Icon name="add" />New timeline</button>
            <StarterTiles disabled={!canEdit()} onError={fail} starters={[
              { label: "A clip with a title", hint: "Six seconds of evening to make your own", icon: "channel-video", run: startClip },
              { label: "Your own files", hint: "Videos, pictures and sound from this computer", icon: "upload", run: async () => picker.click() },
            ]} />
          </div>
        }>{(timeline) =>
          <VideoEditor ctx={ctx} video={video} timeline={timeline} tabs={tabsRow()} importFiles={(files, made) => importFiles(files, made)} linkSource={linkSource}
            openTimeline={openTimeline} insert={insert()} onInserted={() => setInsert(null)} onError={fail} onNotice={setNotice} />
        }</Show>
        <Show when={crediting()} keyed>{(clip) =>
          <CreditsDialog name={clip.name} credits={clipCredits(clip)} onClose={() => setCrediting(null)} onSave={(credits) => run(video.setClip(clip.id, { made: { ...clip.made, credits } }, "Change credits", "rename"))} />
        }</Show>
      </main>
    </div>
  );
}
