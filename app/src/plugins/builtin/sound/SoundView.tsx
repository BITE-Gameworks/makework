// A sound channel: timelines and the sound library on the left, and the open timeline to edit, with its tabs under the toolbar.
import SearchField from "../../../ui/SearchField";
import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import Notice from "../../../ui/Notice";
import { userMessage } from "../../../api/client";
import type { SoundResult, searchSounds } from "../../../core/userServer";
import { creditLine, isStated } from "../../../core/credits";
import { CreditsDialog } from "../../../ui/Credits";
import { Icon } from "../../../theme/icons";
import HistoryControls from "../../../ui/HistoryControls";
import StarterTiles from "../../../ui/StarterTiles";
import { PaneButton, createPanes } from "../../../ui/narrowPanes";
import type { ChannelContext, MenuEntry, SourceItem } from "../../types";
import { createSound } from "./data";
import { decode } from "../media/audioEngine";
import { formatTime } from "../media/regions";
import { RenameInput, TimelineList, TimelineTabs, createOpenTimelines } from "../media/library";
import { refreshRenders } from "../media/renders";
import { sourceDrag } from "../media/sources";
import SourceTree, { draggedSource } from "../media/SourceTree";
import { clipDrag, formatSize, isAudioFile, isFreesoundPreview, tables, type Clip } from "./model";
import { timelineWork } from "./source";
import TimelineEditor from "./Timeline";
import ShortcutsButton from "../../ShortcutsButton";
import { historyKeymap } from "../../../core/keymap";
import { timelineHints } from "../media/timelineKeys";
import { soundKeymap } from "./keys";

export type Search = (query: string, page: number) => ReturnType<typeof searchSounds>;

export default function SoundView(props: { context: ChannelContext; search?: Search }) {
  const ctx = props.context;
  if (!ctx.files) return <p class="code-empty">Audio needs workspace file storage.</p>;
  const sound = createSound(ctx);
  const canEdit = () => ctx.can("edit_content");
  const panes = createPanes<"explorer">();
  const [error, setError] = createSignal("");
  const [notice, setNotice] = createSignal("");
  const fail = (e: unknown) => setError(userMessage(e));

  const timelines = createOpenTimelines(ctx, { key: "sound", timelines: () => sound.state.timelines, loaded: sound.loaded });
  refreshRenders(ctx, tables.renders, (id) => timelineWork(ctx.api, ctx.files!, ctx.channel.id, id));
  const openTimeline = (id: number) => {
    timelines.show(id);
    panes.close();
  };

  const [filter, setFilter] = createSignal("");
  const [renaming, setRenaming] = createSignal<number | null>(null);
  const [renamingTimeline, setRenamingTimeline] = createSignal<number | null>(null);
  const [selectedClip, setSelectedClip] = createSignal<number | null>(null);
  // What plays in the library: a sound here or a file in another channel.
  const [audition, setAudition] = createSignal<{ key: string; name: string; url: string } | null>(null);
  const isPlaying = (clip: Clip) => audition()?.key === `clip:${clip.id}`;
  const listen = (clip: Clip) => setAudition(isPlaying(clip) ? null : { key: `clip:${clip.id}`, name: clip.name, url: clip.url });
  const clips = createMemo(() => sound.clips().filter((c) => c.name.toLowerCase().includes(filter().trim().toLowerCase())));
  let picker!: HTMLInputElement;
  let player: HTMLAudioElement | undefined;

  async function importFiles(list: File[]) {
    const audio = list.filter((file) => isAudioFile({ name: file.name, mime: file.type }) || /\.webm$/i.test(file.name));
    const silent: string[] = [];
    for (const file of audio) {
      let duration = 0;
      try { duration = (await decode(file)).duration; } catch { silent.push(file.name); }
      await sound.addClip(file, [], duration);
    }
    const skipped = list.length - audio.length;
    const added = audio.length === 1 ? `Added ${audio[0]!.name}` : audio.length ? `Added ${audio.length} sounds` : "No sounds added";
    const notes = [
      skipped ? `Skipped ${skipped} ${skipped === 1 ? "file that isn't" : "files that aren't"} audio.` : "",
      silent.length ? `Can't be played here, damaged or in an unknown format: ${silent.join(", ")}.` : "",
    ].filter(Boolean);
    setNotice(notes.length ? `${added}. ${notes.join(" ")}` : added);
  }

  async function addFound(r: SoundResult) {
    const url = r.previews["preview-hq-mp3"] ?? "";
    if (!isFreesoundPreview(url)) throw new Error("That result has no Freesound preview.");
    const response = await fetch(url);
    if (!response.ok) throw new Error("Could not download the preview.");
    const file = new File([await response.blob()], r.name.replace(/\.[a-z0-9]+$/i, "") + ".mp3", { type: "audio/mpeg" });
    const id = await sound.addClip(file, [{ author: r.username, license: r.license, source: r.url }], r.duration);
    setNotice(`Added ${r.name}`);
    return id;
  }

  async function newTimeline() {
    const name = `Timeline ${sound.state.timelines.length + 1}`;
    openTimeline(await sound.addTimeline(name));
  }

  // Recording from the microphone into the library.
  const [recording, setRecording] = createSignal<{ stop(): void; started: number } | null>(null);
  const [now, setNow] = createSignal(Date.now());
  const ticker = setInterval(() => recording() && setNow(Date.now()), 250);
  onCleanup(() => { clearInterval(ticker); recording()?.stop(); });
  async function record() {
    if (recording()) return recording()!.stop();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const recorder = new MediaRecorder(stream);
    const parts: Blob[] = [];
    recorder.ondataavailable = (e) => parts.push(e.data);
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      setRecording(null);
      const type = recorder.mimeType || "audio/webm";
      const extension = type.includes("ogg") ? "ogg" : type.includes("mp4") ? "m4a" : "webm";
      const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }).replace(/:/g, ".");
      void importFiles([new File(parts, `Recording ${stamp}.${extension}`, { type })]).catch(fail);
    };
    recorder.start();
    setNow(Date.now());
    setRecording({ stop: () => recorder.state !== "inactive" && recorder.stop(), started: Date.now() });
  }

  const startBeat = async () => {
    const { addBeat } = await import("./starter");
    const id = await addBeat(sound);
    if (id !== null) openTimeline(id);
  };

  const isGone = (clip: Clip) => !!clip.link && sound.sources.linkedItem(clip.link) === null;
  const linkText = (clip: Clip) => (!clip.link ? "" : isGone(clip) ? " · source gone, last version kept"
    : ` · ${sound.sources.nameOf(clip.link.channelId)}${clip.link.locked ? ", one version" : ""}`);
  const linkEntries = (clip: Clip): MenuEntry[] => (isGone(clip) ? [] : [
    { label: `Show in ${sound.sources.nameOf(clip.link!.channelId)}`, icon: "forward", action: () => ctx.sources!.open(clip.link!.channelId, clip.link!.itemId) },
    { label: "Follow new versions", icon: clip.link!.locked ? "link" : "check", disabled: !canEdit(), action: () => void sound.lockClip(clip.id, !clip.link!.locked).catch(fail) },
  ]);
  // Plays a file of another channel; a timeline there is mixed first.
  const listenTo = async (channelId: number, picked: SourceItem) => {
    const item = await sound.sources.ready(channelId, picked);
    setAudition({ key: `${channelId}:${item.id}`, name: item.name, url: item.url });
  };
  const addSource = async (channelId: number, item: SourceItem) => {
    await sound.linkClip(channelId, item);
    setNotice(`Added ${item.name}`);
  };
  const addDropped = (data: DataTransfer | null) => {
    const source = data && draggedSource(data);
    const item = source && sound.sources.itemsOf(source.channelId)?.get(source.itemId);
    return item ? addSource(source.channelId, item) : importFiles([...(data?.files ?? [])]);
  };

  const [crediting, setCrediting] = createSignal<Clip | null>(null);
  function clipMenu(e: MouseEvent, clip: Clip) {
    e.preventDefault();
    const entries: MenuEntry[] = [
      { label: "Listen", icon: "play", action: () => listen(clip) },
      { label: "Open original", icon: "open-external", action: () => ctx.files!.open(clip) },
      ...(clip.link ? linkEntries(clip) : []),
      { label: "Rename", icon: "rename", disabled: !canEdit(), action: () => setRenaming(clip.id) },
      { label: "Edit credits", icon: "info", disabled: !canEdit(), action: () => setCrediting(clip) },
      { label: "Delete", icon: "delete", disabled: !canEdit(), action: () => void sound.deleteClip(clip.id).catch(fail) },
    ];
    ctx.openContextMenu(e, entries);
  }
  function timelineMenu(e: MouseEvent, id: number) {
    e.preventDefault();
    ctx.openContextMenu(e, [
      { label: "Open", icon: "open-external", action: () => openTimeline(id) },
      { label: "Rename", icon: "rename", disabled: !canEdit(), action: () => setRenamingTimeline(id) },
      { label: "Delete", icon: "delete", disabled: !canEdit(), action: () => void sound.deleteTimeline(id).catch(fail) },
    ]);
  }

  const [dropping, setDropping] = createSignal(false);

  const renamed = (name: string | null, save: (name: string) => Promise<unknown>) => {
    setRenaming(null);
    if (name) void save(name).catch(fail);
  };

  // The open timelines' tabs: under the editor's toolbar, or alone with none open.
  const tabsRow = () => <TimelineTabs timelines={timelines} onMenu={timelineMenu}><PaneButton panes={panes} pane="explorer" icon="folder" label="Library" /></TimelineTabs>;

  return (
    <div class="code-view media-library-view">
      <aside class="code-explorer media-explorer" classList={{ ...panes.classes("explorer", "left"), dropping: dropping() }}
        onDragOver={(e) => { if (["Files", sourceDrag].some((type) => e.dataTransfer?.types.includes(type))) { e.preventDefault(); setDropping(true); } }}
        onDragLeave={() => setDropping(false)}
        onDrop={(e) => { e.preventDefault(); setDropping(false); if (canEdit()) void addDropped(e.dataTransfer).catch(fail); }}>
        <TimelineList timelines={sound.state.timelines} active={timelines.active()} canEdit={canEdit()} renaming={renamingTimeline()} onRename={setRenamingTimeline}
          onOpen={openTimeline} onNew={() => void newTimeline().catch(fail)} onMenu={timelineMenu}
          onRenamed={(id, name) => void sound.setTimeline(id, { name }, "Rename timeline").catch(fail)} />
        <div class="code-explorer-head">
          <span>Sounds <small class="media-count">{sound.state.clips.length}</small></span>
          <button class="icon-button" classList={{ "sound-recording": !!recording() }} title={recording() ? "Stop recording" : "Record from the microphone"}
            aria-label={recording() ? "Stop recording" : "Record"} disabled={!canEdit()} onClick={() => void record().catch(fail)}>
            <Icon name={recording() ? "stop" : "mic"} />
          </button>
          <button class="icon-button" title="Import audio files" aria-label="Import audio" disabled={!canEdit()} onClick={() => picker.click()}><Icon name="upload" /></button>
        </div>
        <Show when={recording()}>{(r) =>
          <div class="sound-recording-bar" role="status"><span class="sound-rec-dot" />Recording {formatTime((now() - r().started) / 1000, false)}</div>
        }</Show>
        <input ref={picker} type="file" multiple hidden accept="audio/*"
          onChange={(e) => { const list = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ""; void importFiles(list).catch(fail); }} />
        <div class="media-filter">
          <SearchField placeholder="Filter sounds" label="Filter sounds" value={filter()} onInput={setFilter} />
        </div>
        <div class="code-tree mw-scroll-fade media-clips" role="tree" aria-label="Sounds">
          <For each={clips()} fallback={<p class="code-hint">{sound.state.clips.length ? "No matching sounds." : "Import, record or find sounds on Freesound. Drop files here."}</p>}>{(clip) =>
            <div class="code-tree-item media-clip" classList={{ selected: selectedClip() === clip.id }} style={{ "--depth": 0 }} role="treeitem" draggable={canEdit()}
              title={[clip.name, ...clip.credits.map((c) => creditLine(c))].join("\n")}
              onDragStart={(e) => { e.dataTransfer!.setData(clipDrag, String(clip.id)); e.dataTransfer!.effectAllowed = "copy"; }}
              onClick={() => setSelectedClip(clip.id)} onDblClick={() => listen(clip)} onContextMenu={(e) => clipMenu(e, clip)}>
              <button class="icon-button media-listen" aria-label={isPlaying(clip) ? "Stop" : "Listen"} title={isPlaying(clip) ? "Stop" : "Listen"}
                onClick={(e) => { e.stopPropagation(); listen(clip); }}>
                <Icon name={isPlaying(clip) ? "stop" : "play"} size={14} />
              </button>
              <Show when={renaming() === clip.id} fallback={
                <span class="code-tree-name media-clip-name">{clip.name}<small>{clip.duration ? formatTime(clip.duration, false) + " · " : ""}{formatSize(clip.size)}{clip.credits.some(isStated) ? " · credited" : ""}{linkText(clip)}</small></span>
              }>
                <RenameInput value={clip.name} onDone={(name) => renamed(name, (n) => sound.renameClip(clip.id, n))} />
              </Show>
            </div>
          }</For>
        </div>
        <SourceTree ctx={ctx} sources={sound.sources} canEdit={canEdit()} query={filter()} what="sounds" hint="Connect a channel to use its files here. New sounds are then kept there." onError={fail}
          onOpen={(channelId, item) => void listenTo(channelId, item).catch(fail)}
          menu={(channelId, item) => [
            { label: "Listen", icon: "play", action: () => void listenTo(channelId, item).catch(fail) },
            { label: "Add to sounds", icon: "add", disabled: !canEdit(), action: () => void addSource(channelId, item).catch(fail) },
          ]} />
        <Show when={audition()} keyed>{(clip) =>
          <Show when={ctx.files!.src(clip.url)} fallback={<p class="code-hint">Fetching {clip.name}…</p>}>{(src) =>
            <audio ref={player} class="sound-audition" controls autoplay src={src()} onEnded={() => setAudition(null)} />
          }</Show>
        }</Show>
      </aside>
      <main class="code-main">
        {/* A timeline's own toolbar has these; without one they keep the same place and look. */}
        <Show when={!timelines.current()}>
          <div class="media-options">
            <div class="view-tools view-history mw-box">
              <HistoryControls history={ctx.history} onError={fail} />
            </div>
            <div class="view-tools view-panes mw-box">
              <ShortcutsButton ctx={ctx} keymaps={[soundKeymap, historyKeymap]} hints={timelineHints} />
            </div>
          </div>
          {tabsRow()}
        </Show>
        <Notice message={error()} onDismiss={() => setError("")} />
        <Notice tone="info" message={error() ? "" : notice()} onDismiss={() => setNotice("")} />
        <Show when={timelines.current()} keyed fallback={
          <div class="code-empty media-empty">
            <Icon name="volume" size={40} />
            <p>{sound.state.timelines.length ? "Open a timeline to arrange sounds." : "Make a timeline, then drag sounds onto its tracks."}</p>
            <button class="mw-button primary mw-box" disabled={!canEdit()} onClick={() => void newTimeline().catch(fail)}><Icon name="add" />New timeline</button>
            <StarterTiles disabled={!canEdit()} onError={fail} starters={[
              { label: "A beat to remix", hint: "Drums, bass and chords on tracks of their own", icon: "volume", run: startBeat },
              { label: "Record something", hint: "Your voice, a hum, a knock on the table", icon: "mic", run: record },
            ]} />
          </div>
        }>{(timeline) =>
          <TimelineEditor ctx={ctx} sound={sound} timeline={timeline} search={props.search} addFound={addFound}
            importFiles={importFiles} onError={fail} onNotice={setNotice} tabs={tabsRow()} />
        }</Show>
        <Show when={crediting()} keyed>{(clip) =>
          <CreditsDialog name={clip.name} credits={clip.credits} onClose={() => setCrediting(null)} onSave={(credits) => void sound.creditClip(clip.id, credits).catch(fail)} />
        }</Show>
      </main>
    </div>
  );
}
