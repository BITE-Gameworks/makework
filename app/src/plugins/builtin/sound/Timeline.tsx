// A timeline: tracks of regions over a ruler, like a multitrack editor, with the transport above and panels beside.
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount, untrack } from "solid-js";
import { createStore } from "solid-js/store";
import { Icon } from "../../../theme/icons";
import ResizeHandle from "../../../ui/ResizeHandle";
import Select from "../../../ui/Select";
import { createPanes, PaneButton } from "../../../ui/narrowPanes";
import type { ChannelContext } from "../../types";
import { panelWidth, savePanelWidth, setPanelWidth } from "../canvas/panels";
import { NumberField } from "../design/fields";
import type { Sound } from "./data";
import { encodeWav } from "./effects";
import { saveBlob } from "../../../ui/saveBlob";
import { Player, decode, render, drawPeaks, peaksOf, type Mix, type Peaks } from "./engine";
import { formatTime, regionEnd, timelineEnd, type Region, type Timeline, type Track } from "./model";
import ShortcutsButton from "../../ShortcutsButton";
import { historyKeymap } from "../../../core/keymap";
import { soundHints, soundKeymap } from "./keys";
import SoundPanels, { type PanelTab } from "./Panels";
import { clipDrag, type Search } from "./SoundView";
import type { SoundResult } from "../../../core/userServer";

const headerWidth = 188;
const trackHeight = 84;
const minZoom = 4;
const maxZoom = 2000;
// Grid steps in beats; 0 snaps to nothing.
const grids = [
  { value: 0, label: "No snap" }, { value: 4, label: "Bar" }, { value: 1, label: "Beat" },
  { value: 0.5, label: "1/8" }, { value: 0.25, label: "1/16" }, { value: -1, label: "Seconds" },
];

type DragMode = "move" | "trim-start" | "trim-end" | "fade-in" | "fade-out" | "gain";
interface Drag { mode: DragMode; ids: number[]; dt: number; tracks: number; copy: boolean; value: number }

export interface TimelineProps {
  ctx: ChannelContext;
  sound: Sound;
  timeline: Timeline;
  search?: Search;
  addFound(r: SoundResult): Promise<number | null>;
  importFiles(files: File[]): Promise<void>;
  onError(e: unknown): void;
  onNotice(text: string): void;
}

export default function TimelineEditor(props: TimelineProps) {
  const { ctx, sound } = props;
  const files = ctx.files!;
  const canEdit = () => ctx.can("edit_content");
  const fail = props.onError;
  const id = props.timeline.id;
  const tracks = createMemo(() => sound.tracksOf(id));
  const regions = createMemo(() => sound.regionsOf(id));
  const clipById = createMemo(() => new Map(sound.state.clips.map((c) => [c.id, c])));
  const panes = createPanes<"panels">("sound");

  const viewKey = `sound.view.${ctx.workspace.id}.${id}`;
  const saved = JSON.parse(localStorage.getItem(viewKey) ?? "{}") as { zoom?: number; grid?: number };
  const [zoom, setZoom] = createSignal(saved.zoom ?? 60);
  const [grid, setGrid] = createSignal(saved.grid ?? 1);
  createEffect(() => localStorage.setItem(viewKey, JSON.stringify({ zoom: zoom(), grid: grid() })));
  const [cursor, setCursor] = createSignal(0);
  const [range, setRange] = createSignal<{ from: number; to: number } | null>(null);
  const [loop, setLoop] = createSignal(false);
  const [selected, setSelected] = createSignal<number[]>([]);
  const [activeTrack, setActiveTrack] = createSignal<number | null>(null);
  const [playing, setPlaying] = createSignal(false);
  const [level, setLevel] = createSignal(0);
  const [drag, setDrag] = createSignal<Drag | null>(null);
  const [tab, setTab] = createSignal<PanelTab>("clip");
  const [dropAt, setDropAt] = createSignal<{ track: number | null; time: number } | null>(null);
  const [viewWidth, setViewWidth] = createSignal(800);

  const end = createMemo(() => timelineEnd(regions()));
  const length = createMemo(() => Math.max(end() + 20, (viewWidth() - headerWidth) / zoom(), 30));
  const beat = () => 60 / (props.timeline.bpm || 120);
  const step = () => (grid() === -1 ? 1 : grid() * beat());
  const x = (t: number) => t * zoom();

  // Audio for the clips this timeline uses, decoded once a file is on this device.
  const [buffers, setBuffers] = createStore<Record<number, AudioBuffer | "error">>({});
  const peaks = new Map<number, Peaks>();
  const [peakVersion, setPeakVersion] = createSignal(0);
  const loading = new Set<number>();
  createEffect(() => {
    for (const r of regions()) {
      const clip = clipById().get(r.clipId);
      if (!clip || buffers[clip.id] || loading.has(clip.id) || !files.src(clip.url)) continue;
      loading.add(clip.id);
      void files.blob(clip.url).then(async (blob) => {
        if (!blob) throw new Error("missing");
        const buffer = await decode(blob);
        peaks.set(clip.id, peaksOf(buffer));
        setBuffers(clip.id, buffer);
        setPeakVersion((v) => v + 1);
      }).catch(() => setBuffers(clip.id, "error")).finally(() => loading.delete(clip.id));
    }
  });
  async function bufferFor(clipId: number) {
    const have = buffers[clipId];
    if (have && have !== "error") return have;
    const clip = clipById().get(clipId);
    const blob = clip && await files.blob(clip.url);
    if (!blob) throw new Error("That sound hasn't synced to this device yet.");
    const buffer = await decode(blob);
    peaks.set(clipId, peaksOf(buffer));
    setBuffers(clipId, buffer);
    setPeakVersion((v) => v + 1);
    return buffer;
  }

  const mix = createMemo<Mix>(() => {
    const map = new Map<number, AudioBuffer>();
    for (const [k, v] of Object.entries(buffers)) if (v !== "error") map.set(Number(k), v);
    return { timeline: props.timeline, tracks: tracks(), regions: regions(), buffers: map };
  });

  // The regions as shown, with a drag in progress applied.
  const shown = createMemo(() => {
    const d = drag();
    const list = regions();
    if (!d) return list;
    const order = tracks().map((t) => t.id);
    const moved = list.map((r) => d.ids.includes(r.id) ? dragged(r, d, order) : r);
    return d.copy ? [...list, ...moved.filter((r) => d.ids.includes(r.id)).map((r) => ({ ...r, id: -r.id }))] : moved;
  });

  function dragged(r: Region, d: Drag, order: number[]): Region {
    const buffer = buffers[r.clipId];
    const source = buffer && buffer !== "error" ? buffer.duration : Infinity;
    switch (d.mode) {
      case "move": {
        const index = Math.max(0, Math.min(order.length - 1, order.indexOf(r.trackId) + d.tracks));
        return { ...r, start: Math.max(0, r.start + d.dt), trackId: order[index] ?? r.trackId };
      }
      case "trim-start": {
        const dt = Math.max(-r.offset / r.rate, -r.start, Math.min(r.length - 0.01, d.dt));
        return { ...r, start: r.start + dt, offset: r.offset + dt * r.rate, length: r.length - dt };
      }
      case "trim-end":
        return { ...r, length: Math.max(0.01, Math.min((source - r.offset) / r.rate, r.length + d.dt)) };
      case "fade-in": return { ...r, fadeIn: Math.max(0, Math.min(r.length - r.fadeOut, r.fadeIn + d.dt)) };
      case "fade-out": return { ...r, fadeOut: Math.max(0, Math.min(r.length - r.fadeIn, r.fadeOut - d.dt)) };
      case "gain": return { ...r, gain: Math.max(0, Math.min(4, r.gain * 10 ** (d.value / 20))) };
    }
  }

  // Snap targets: the grid, the cursor and other regions' edges, within 8 pixels.
  function snap(t: number, ignore: number[] = []) {
    if (!grid()) return t;
    const reach = 8 / zoom();
    let best = Math.round(t / step()) * step();
    let distance = Math.abs(best - t);
    for (const edge of [cursor(), ...regions().filter((r) => !ignore.includes(r.id)).flatMap((r) => [r.start, regionEnd(r)])]) {
      const d = Math.abs(edge - t);
      if (d < reach && d < distance) { best = edge; distance = d; }
    }
    return distance <= Math.max(reach, step() / 2) ? best : t;
  }

  // Playback.
  const player = new Player();
  let frame = 0;
  let follow = true;
  const playRange = () => {
    const r = range();
    return loop() && r ? r : { from: cursor(), to: end() };
  };
  async function play(from = untrack(() => range() && loop() ? range()!.from : cursor())) {
    const missing = regions().find((r) => !buffers[r.clipId]);
    if (missing) props.onNotice("Some sounds are still loading and will be silent.");
    await player.play(mix(), from, Math.max(from + 0.1, loop() && range() ? range()!.to : end() + 0.5));
    setPlaying(true);
    follow = true;
    cancelAnimationFrame(frame);
    const tick = () => {
      const t = player.position();
      const r = playRange();
      setLevel(player.level());
      if (loop() && range() && t >= r.to) { void play(r.from); return; }
      if (!loop() && t >= Math.max(end(), 0.1) + 0.5) { stop(); setCursor(0); return; }
      setCursor(t);
      if (follow && scroller) {
        const px = headerWidth + x(t);
        const view = scroller.scrollLeft + scroller.clientWidth;
        if (px > view - 40 || px < scroller.scrollLeft + headerWidth) scroller.scrollLeft = px - headerWidth - 40;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }
  function stop() {
    cancelAnimationFrame(frame);
    player.stop();
    setPlaying(false);
    setLevel(0);
  }
  const toggle = () => (playing() ? stop() : void play().catch(fail));
  // Changes made while playing are heard right away.
  let restart = 0;
  createEffect(on(mix, () => {
    if (!untrack(playing)) return;
    clearTimeout(restart);
    restart = window.setTimeout(() => void play(player.position()).catch(fail), 120);
  }, { defer: true }));
  onCleanup(() => { stop(); clearTimeout(restart); });

  // Editing.
  const selectedRegions = () => regions().filter((r) => selected().includes(r.id));
  async function addClipAt(clipId: number, trackId: number | null, time: number) {
    const buffer = await bufferFor(clipId);
    let track = trackId ?? tracks().at(-1)?.id ?? null;
    if (track === null || trackId === null) track = await sound.addTrack(id);
    const [regionId] = await sound.addRegions([{
      timelineId: id, trackId: track, clipId, start: Math.max(0, snap(time)), offset: 0, length: buffer.duration,
      gain: 1, fadeIn: 0, fadeOut: 0, rate: 1, effects: [],
    }]);
    if (regionId) setSelected([regionId]);
    setActiveTrack(track);
  }
  async function split(at = cursor()) {
    // Copies: the store's rows change under us once the first half is saved.
    const targets = (selected().length ? selectedRegions() : regions().filter((r) => r.trackId === activeTrack()))
      .filter((r) => at > r.start + 0.005 && at < regionEnd(r) - 0.005).map((r) => ({ ...r }));
    if (!targets.length) return props.onNotice("Put the cursor inside a selected region to split it.");
    await sound.setRegions(targets.map((r) => ({ id: r.id, values: { length: at - r.start, fadeOut: 0 } })), "Split", "flip-h");
    const ids = await sound.addRegions(targets.map((r) => ({
      ...r, start: at, offset: r.offset + (at - r.start) * r.rate, length: regionEnd(r) - at, fadeIn: 0,
    })), "Split");
    setSelected(ids);
  }
  async function duplicate() {
    const list = selectedRegions().map((r) => ({ ...r }));
    if (!list.length) return;
    const span = Math.max(...list.map(regionEnd)) - Math.min(...list.map((r) => r.start));
    setSelected(await sound.addRegions(list.map((r) => ({ ...r, start: r.start + span })), "Duplicate"));
  }
  async function remove() {
    const ids = selected();
    if (!ids.length) return;
    setSelected([]);
    await sound.deleteRegions(ids);
  }
  // Cuts the time range out of every track and closes the gap.
  async function rippleDelete() {
    const r = range();
    if (!r) return props.onNotice("Select a time range on the ruler first.");
    const cut = r.to - r.from;
    const changes: { id: number; values: Partial<Region> }[] = [];
    const removed: number[] = [];
    const added: Omit<Region, "id">[] = [];
    for (const g of regions().map((r) => ({ ...r }))) {
      const e = regionEnd(g);
      if (e <= r.from) continue;
      if (g.start >= r.to) changes.push({ id: g.id, values: { start: g.start - cut } });
      else if (g.start >= r.from && e <= r.to) removed.push(g.id);
      else if (g.start < r.from && e > r.to) {
        changes.push({ id: g.id, values: { length: r.from - g.start, fadeOut: 0 } });
        added.push({ ...g, start: r.from, offset: g.offset + (r.to - g.start) * g.rate, length: e - r.to, fadeIn: 0 });
      } else if (g.start < r.from) changes.push({ id: g.id, values: { length: r.from - g.start } });
      else changes.push({ id: g.id, values: { start: r.from, offset: g.offset + (r.to - g.start) * g.rate, length: e - r.to } });
    }
    if (changes.length) await sound.setRegions(changes, "Delete time");
    if (removed.length) await sound.deleteRegions(removed);
    if (added.length) await sound.addRegions(added, "Delete time");
    setRange(null);
    setCursor(r.from);
  }
  // Moves everything after the cursor later by the selected range's length, or a bar.
  async function insertSilence() {
    const r = range();
    const at = r?.from ?? cursor();
    const gap = r ? r.to - r.from : 4 * beat();
    const later = regions().filter((g) => g.start >= at);
    if (later.length) await sound.setRegions(later.map((g) => ({ id: g.id, values: { start: g.start + gap } })), "Insert silence");
  }
  function nudge(direction: number) {
    const list = selectedRegions();
    if (!list.length) return;
    const by = (grid() ? step() : 0.1) * direction;
    void sound.setRegions(list.map((r) => ({ id: r.id, values: { start: Math.max(0, r.start + by) } })), "Nudge").catch(fail);
  }

  // Pointer work on a region: edges trim, top corners fade, the rest moves (Alt copies).
  function regionDown(e: PointerEvent, r: Region) {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget as HTMLElement;
    const box = el.getBoundingClientRect();
    const px = e.clientX - box.left;
    const py = e.clientY - box.top;
    const edge = Math.min(8, box.width / 4);
    const fadeInX = x(r.fadeIn);
    const fadeOutX = box.width - x(r.fadeOut);
    const mode: DragMode = !canEdit() ? "move"
      : py < 12 && Math.abs(px - fadeInX) < 8 ? "fade-in"
      : py < 12 && Math.abs(px - fadeOutX) < 8 ? "fade-out"
      : px < edge ? "trim-start" : px > box.width - edge ? "trim-end"
      : e.ctrlKey && e.shiftKey ? "gain" : "move";
    const ids = selected().includes(r.id) && mode === "move" ? selected() : [r.id];
    if (!e.shiftKey || mode !== "move") setSelected(ids);
    else setSelected(selected().includes(r.id) ? selected().filter((s) => s !== r.id) : [...selected(), r.id]);
    setActiveTrack(r.trackId);
    if (tab() !== "clip" && tab() !== "track") setTab("clip");
    if (!canEdit()) return;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const y0 = e.clientY;
    const startEdge = mode === "trim-end" ? regionEnd(r) : mode === "fade-out" ? regionEnd(r) - r.fadeOut : mode === "fade-in" ? r.start + r.fadeIn : r.start;
    let moved = false;
    const move = (m: PointerEvent) => {
      if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 3) return;
      moved = true;
      const raw = (m.clientX - x0) / zoom();
      const target = mode === "fade-in" || mode === "fade-out" || m.shiftKey ? startEdge + raw : snap(startEdge + raw, ids);
      setDrag({
        mode, ids, dt: target - startEdge, copy: mode === "move" && m.altKey,
        tracks: mode === "move" ? Math.round((m.clientY - y0) / trackHeight) : 0, value: (y0 - m.clientY) / 4,
      });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      const d = drag();
      setDrag(null);
      if (!d || !moved) return;
      const order = tracks().map((t) => t.id);
      const after = regions().filter((g) => d.ids.includes(g.id)).map((g) => dragged(g, d, order));
      const labels: Record<DragMode, string> = { move: "Move", "trim-start": "Trim", "trim-end": "Trim", "fade-in": "Fade in", "fade-out": "Fade out", gain: "Region volume" };
      const work = d.copy
        ? sound.addRegions(after.map(({ id: _, ...rest }) => rest), "Copy").then(setSelected)
        : sound.setRegions(after.map((g) => ({ id: g.id, values: g })), labels[d.mode]);
      void work.catch(fail);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  // Dragging on the ruler or empty lane space places the cursor and selects a time range.
  function timeDown(e: PointerEvent, trackId?: number) {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    const left = () => el.getBoundingClientRect().left;
    const at = (clientX: number) => Math.max(0, (clientX - left()) / zoom());
    const t0 = e.shiftKey && range() ? range()!.from : grid() ? snap(at(e.clientX)) : at(e.clientX);
    if (trackId !== undefined) { setActiveTrack(trackId); setSelected([]); }
    if (playing()) void play(t0).catch(fail);
    else player.stop(t0);
    setCursor(t0);
    if (!e.shiftKey) setRange(null);
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      const t = m.shiftKey ? at(m.clientX) : snap(at(m.clientX));
      if (Math.abs(x(t) - x(t0)) > 3) setRange({ from: Math.min(t0, t), to: Math.max(t0, t) });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
  }

  function laneDragOver(e: DragEvent, trackId: number | null) {
    const types = e.dataTransfer?.types ?? [];
    if (!canEdit() || (!types.includes(clipDrag) && !types.includes("Files"))) return;
    e.preventDefault();
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDropAt({ track: trackId, time: snap(Math.max(0, (e.clientX - box.left) / zoom())) });
  }
  function laneDrop(e: DragEvent, trackId: number | null) {
    e.preventDefault();
    const at = dropAt();
    setDropAt(null);
    if (!at || !canEdit()) return;
    const clip = e.dataTransfer?.getData(clipDrag);
    if (clip) return void addClipAt(Number(clip), trackId, at.time).catch(fail);
    const list = [...(e.dataTransfer?.files ?? [])];
    if (!list.length) return;
    void (async () => {
      const before = new Set(sound.state.clips.map((c) => c.id));
      await props.importFiles(list);
      let time = at.time;
      for (const c of [...sound.state.clips].reverse().filter((c) => !before.has(c.id))) {
        await addClipAt(c.id, trackId, time);
        time += c.duration;
      }
    })().catch(fail);
  }

  // Zoom keeps the time under the pointer (or the cursor) in place.
  let scroller: HTMLDivElement | undefined;
  function zoomTo(value: number, anchorX?: number) {
    if (!scroller) return setZoom(value);
    const z = Math.max(minZoom, Math.min(maxZoom, value));
    const ax = anchorX ?? Math.max(0, headerWidth + x(cursor()) - scroller.scrollLeft);
    const t = (scroller.scrollLeft + ax - headerWidth) / zoom();
    setZoom(z);
    scroller.scrollLeft = Math.max(0, t * z + headerWidth - ax);
  }
  const fit = () => scroller && setZoom(Math.max(minZoom, Math.min(maxZoom, (scroller.clientWidth - headerWidth - 40) / Math.max(1, end()))));
  onMount(() => {
    const observer = new ResizeObserver(() => scroller && setViewWidth(scroller.clientWidth));
    if (scroller) observer.observe(scroller);
    onCleanup(() => observer.disconnect());
  });

  function onKeyDown(e: KeyboardEvent) {
    if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) return;
    const actions: Record<string, () => void> = {
      play: toggle,
      split: () => canEdit() && void split().catch(fail),
      duplicate: () => canEdit() && void duplicate().catch(fail),
      "select-all": () => setSelected(regions().map((r) => r.id)),
      delete: () => canEdit() && void remove().catch(fail),
      "delete-time": () => canEdit() && void rippleDelete().catch(fail),
      loop: () => setLoop(!loop()),
      start: () => { setCursor(0); player.stop(0); if (scroller) scroller.scrollLeft = 0; },
      end: () => setCursor(end()),
      deselect: () => { setSelected([]); setRange(null); },
      "zoom-in": () => zoomTo(zoom() * 1.5),
      "zoom-out": () => zoomTo(zoom() / 1.5),
      "nudge-left": () => canEdit() && nudge(-1),
      "nudge-right": () => canEdit() && nudge(1),
    };
    const action = soundKeymap.find(e);
    if (!action || !actions[action]) return;
    e.preventDefault();
    actions[action]();
  }

  // Ruler marks at a spacing that suits the zoom.
  const ticks = createMemo(() => {
    const beats = grid() > 0;
    const unit = beats ? beat() : 1;
    const steps = beats ? [0.25, 0.5, 1, 4, 8, 16, 32, 64] : [0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 300];
    const every = steps.find((s) => s * unit * zoom() >= 70) ?? steps.at(-1)!;
    const list: { t: number; label: string }[] = [];
    for (let i = 0; i * every * unit <= length(); i++) {
      const t = i * every * unit;
      list.push({ t, label: beats ? `${Math.floor(i * every / 4) + 1}${every < 4 ? "." + (Math.floor(i * every) % 4 + 1) : ""}` : formatTime(t, every < 1) });
    }
    return { list, minor: every * unit / (beats ? 4 : 5) };
  });

  const regionsOn = (trackId: number) => shown().filter((r) => r.trackId === trackId);
  const activeTrackRow = () => tracks().find((t) => t.id === activeTrack()) ?? null;

  return (
    <div class="sound-editor" tabIndex={-1} onKeyDown={onKeyDown}>
      <div class="sound-options sound-transport">
        <button class="icon-button" title="Back to start (Home)" aria-label="Back to start" onClick={() => { setCursor(0); player.stop(0); if (playing()) void play(0); }}><Icon name="back" /></button>
        <button class="mw-button primary mw-box sound-play" title="Play or pause (Space)" onClick={toggle}>
          <Icon name={playing() ? "pause" : "play"} />{playing() ? "Pause" : "Play"}
        </button>
        <button class="icon-button" title="Stop" aria-label="Stop" disabled={!playing()} onClick={stop}><Icon name="stop" /></button>
        <button class="icon-button" classList={{ on: loop() }} aria-pressed={loop()} title="Loop the selected range (L)" aria-label="Loop" onClick={() => setLoop(!loop())}><Icon name="refresh" /></button>
        <output class="sound-clock mw-box" title="Cursor / length">{formatTime(cursor())}<small> / {formatTime(end())}</small></output>
        <div class="sound-meter" title="Output level" aria-hidden="true"><div style={{ width: `${Math.min(100, level() * 100)}%`, background: level() > 0.98 ? "var(--mw-danger)" : undefined }} /></div>
        <span class="sound-sep" />
        <Select label="Snap to" value={grid()} options={grids} onChange={setGrid} class="sound-grid" />
        <NumberField label="BPM" title="Tempo in beats per minute" value={props.timeline.bpm} min={20} max={400} decimals={0}
          onCommit={(bpm) => void sound.setTimeline(id, { bpm }, "Change tempo").catch(fail)} />
        <span class="sound-sep" />
        <button class="icon-button" title="Split at the cursor (S)" aria-label="Split" disabled={!canEdit()} onClick={() => void split().catch(fail)}><Icon name="flip-h" /></button>
        <button class="icon-button" title="Duplicate (Ctrl+D)" aria-label="Duplicate" disabled={!canEdit() || !selected().length} onClick={() => void duplicate().catch(fail)}><Icon name="copy" /></button>
        <button class="icon-button" title="Delete regions (Delete)" aria-label="Delete regions" disabled={!canEdit() || !selected().length} onClick={() => void remove().catch(fail)}><Icon name="delete" /></button>
        <button class="icon-button" title="Delete the selected time on every track and close the gap (Shift+Delete)" aria-label="Delete time" disabled={!canEdit() || !range()} onClick={() => void rippleDelete().catch(fail)}><Icon name="remove" /></button>
        <button class="icon-button" title="Insert silence at the cursor: the selected range's length, or a bar" aria-label="Insert silence" disabled={!canEdit()} onClick={() => void insertSilence().catch(fail)}><Icon name="distribute-h" /></button>
        <span class="sound-sep" />
        <button class="icon-button" title="Zoom out (-)" aria-label="Zoom out" onClick={() => zoomTo(zoom() / 1.5)}><Icon name="zoom-out" /></button>
        <button class="icon-button" title="Zoom in (+)" aria-label="Zoom in" onClick={() => zoomTo(zoom() * 1.5)}><Icon name="zoom-in" /></button>
        <button class="icon-button" title="Fit the timeline" aria-label="Fit" onClick={fit}><Icon name="fit-all" /></button>
        <span class="sound-hint sound-range">{range() ? `Selected ${formatTime(range()!.from)} to ${formatTime(range()!.to)} (${(range()!.to - range()!.from).toFixed(2)} s)` : ""}</span>
        <button class="icon-button" title="Download the mix (WAV). More formats, stems and the timeline file are in Mix > Export." aria-label="Download mix"
          onClick={() => void render(mix(), 0, Math.max(0.1, end())).then((out) => saveBlob(encodeWav(out), `${props.timeline.name.replace(/[\\/:*?"<>|]+/g, "-")}.wav`)).catch(fail)}>
          <Icon name="download" />
        </button>
        <ShortcutsButton ctx={ctx} keymaps={[soundKeymap, historyKeymap]} hints={soundHints} inBar />
        <PaneButton panes={panes} pane="panels" icon="design-effects" label="Panels" side="right" />
      </div>
      <div class="sound-body">
        <div class="sound-main">
          <div class="sound-scroll mw-scroll-fade" ref={scroller} onScroll={() => (follow = false)}
            onWheel={(e) => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomTo(zoom() * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - scroller!.getBoundingClientRect().left); } }}>
            <div class="sound-grid-area" style={{ width: `${headerWidth + x(length())}px`, "--header": `${headerWidth}px`, "--track": `${trackHeight}px` }}>
              <div class="sound-ruler-row">
                <div class="sound-corner"><button class="mw-button mw-box" disabled={!canEdit()} onClick={() => void sound.addTrack(id).then(setActiveTrack).catch(fail)}><Icon name="add" size={15} />Track</button></div>
                <div class="sound-ruler" onPointerDown={(e) => timeDown(e)} style={{ "--minor": `${x(ticks().minor)}px` }}>
                  <For each={ticks().list}>{(tick) => <span class="sound-tick" style={{ left: `${x(tick.t)}px` }}>{tick.label}</span>}</For>
                  <Show when={range()}>{(r) => <div class="sound-ruler-range" classList={{ loop: loop() }} style={{ left: `${x(r().from)}px`, width: `${x(r().to - r().from)}px` }} />}</Show>
                  <div class="sound-ruler-cursor" style={{ left: `${x(cursor())}px` }} />
                </div>
              </div>
              <For each={tracks()}>{(track) =>
                <TrackRow track={track} active={activeTrack() === track.id} canEdit={canEdit()} sound={sound} onError={fail}
                  onSelect={() => { setActiveTrack(track.id); setTab("track"); }}>
                  <div class="sound-lane" classList={{ drop: dropAt()?.track === track.id }}
                    onPointerDown={(e) => timeDown(e, track.id)} onDragOver={(e) => laneDragOver(e, track.id)} onDragLeave={() => setDropAt(null)} onDrop={(e) => laneDrop(e, track.id)}>
                    <For each={regionsOn(track.id)}>{(r) => {
                      const clip = () => clipById().get(r.clipId);
                      return <RegionBox region={r} zoom={zoom()} color={track.color} mono={track.mono} name={clip()?.name ?? "Missing sound"}
                        peaks={(peakVersion(), peaks.get(r.clipId))} failed={buffers[r.clipId] === "error"} selected={selected().includes(r.id) || r.id < 0}
                        ghost={r.id < 0} muted={track.mute} onPointerDown={(e) => regionDown(e, r)}
                        onDblClick={() => { setCursor(r.start); setRange({ from: r.start, to: regionEnd(r) }); }} />;
                    }}</For>
                    <Show when={dropAt()?.track === track.id}><div class="sound-drop-mark" style={{ left: `${x(dropAt()!.time)}px` }} /></Show>
                  </div>
                </TrackRow>
              }</For>
              <div class="sound-new-track" classList={{ drop: !!dropAt() && dropAt()!.track === null }}
                onDragOver={(e) => laneDragOver(e, null)} onDragLeave={() => setDropAt(null)} onDrop={(e) => laneDrop(e, null)}>
                <span>{tracks().length ? "Drop a sound here for a new track" : "Drop a sound here to start"}</span>
              </div>
              <div class="sound-overlay" aria-hidden="true">
                <Show when={range()}>{(r) => <div class="sound-range-shade" style={{ left: `${headerWidth + x(r().from)}px`, width: `${x(r().to - r().from)}px` }} />}</Show>
                <div class="sound-cursor" classList={{ playing: playing() }} style={{ left: `${headerWidth + x(cursor())}px` }} />
              </div>
            </div>
          </div>
        </div>
        <div class="design-side sound-side" ref={panes.ref("panels")} classList={panes.classes("panels", "right")} style={{ width: panelWidth("sound.panels") ? `${panelWidth("sound.panels")}px` : undefined }}>
          <SoundPanels tab={tab()} onTab={setTab} ctx={ctx} sound={sound} timeline={props.timeline} track={activeTrackRow()} regions={selectedRegions()}
            clips={clipById()} mix={mix} range={range()} bufferFor={bufferFor} search={props.search} addFound={props.addFound}
            addAtCursor={(clipId) => addClipAt(clipId, activeTrack(), cursor())} canEdit={canEdit()} onError={fail} onNotice={props.onNotice}
            split={() => void split().catch(fail)} duplicate={() => void duplicate().catch(fail)} remove={() => void remove().catch(fail)} />
          <ResizeHandle edge="left" label="Resize panels" setWidth={(w) => setPanelWidth("sound.panels", w)} save={() => savePanelWidth("sound.panels")} />
        </div>
      </div>
    </div>
  );
}

function TrackRow(props: { track: Track; active: boolean; canEdit: boolean; sound: Sound; onSelect(): void; onError(e: unknown): void; children: unknown }) {
  const t = () => props.track;
  const set = (values: Partial<Track>, label: string) => void props.sound.setTrack(t().id, values, label).catch(props.onError);
  const [name, setName] = createSignal(false);
  return (
    <div class="sound-track" classList={{ active: props.active, muted: t().mute }} style={{ "--color": t().color }}>
      <div class="sound-track-head" onPointerDown={props.onSelect}>
        <span class="sound-track-color" />
        <Show when={name()} fallback={<strong class="sound-track-name" onDblClick={() => props.canEdit && setName(true)} title="Double-click to rename">{t().name}</strong>}>
          <input class="code-rename" value={t().name} aria-label="Track name" ref={(el) => requestAnimationFrame(() => el.select())}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setName(false); }}
            onBlur={(e) => { setName(false); if (e.currentTarget.value.trim() && e.currentTarget.value !== t().name) set({ name: e.currentTarget.value.trim() }, "Rename track"); }} />
        </Show>
        <div class="sound-track-buttons">
          <button class="sound-toggle" classList={{ on: t().mute }} aria-pressed={t().mute} title="Mute" disabled={!props.canEdit} onClick={() => set({ mute: !t().mute }, "Mute")}>M</button>
          <button class="sound-toggle wide" classList={{ on: t().mono }} aria-pressed={t().mono} title={t().mono ? "Mono: channels mixed into one. Click for stereo." : "Stereo. Click to mix down to mono."}
            disabled={!props.canEdit} onClick={() => set({ mono: !t().mono }, t().mono ? "Stereo track" : "Mono track")}>{t().mono ? "Mono" : "Stereo"}</button>
          <button class="sound-toggle solo" classList={{ on: t().solo }} aria-pressed={t().solo} title="Solo" disabled={!props.canEdit} onClick={() => set({ solo: !t().solo }, "Solo")}>S</button>
          <Show when={t().effects.some((e) => e.on)}><span class="sound-fx-badge" title={t().effects.filter((e) => e.on).map((e) => e.type).join(", ")}>FX</span></Show>
        </div>
        <label class="sound-mini" title="Track volume">
          <Icon name="volume" size={13} />
          <input type="range" min="0" max="2" step="0.01" value={t().gain} disabled={!props.canEdit} aria-label="Track volume"
            onChange={(e) => set({ gain: e.currentTarget.valueAsNumber }, "Track volume")} />
        </label>
        <label class="sound-mini" title="Pan">
          <small>L</small>
          <input type="range" min="-1" max="1" step="0.02" value={t().pan} disabled={!props.canEdit} aria-label="Pan"
            onChange={(e) => set({ pan: e.currentTarget.valueAsNumber }, "Pan")} onDblClick={() => set({ pan: 0 }, "Pan")} />
          <small>R</small>
        </label>
      </div>
      {props.children as never}
    </div>
  );
}

function RegionBox(props: {
  region: Region; zoom: number; color: string; mono: boolean; name: string; peaks?: Peaks; failed: boolean; selected: boolean; ghost: boolean; muted: boolean;
  onPointerDown(e: PointerEvent): void; onDblClick(): void;
}) {
  let canvas!: HTMLCanvasElement;
  const r = () => props.region;
  const width = () => Math.max(2, r().length * props.zoom);
  const reversed = () => r().effects.some((e) => e.on && e.type === "reverse");
  createEffect(() => {
    const p = props.peaks;
    width();
    const { offset, length, rate, gain } = r();
    if (!p) return;
    const duration = (p.min[0]!.length * p.block) / p.rate;
    const from = reversed() ? duration - offset - length * rate : offset;
    drawPeaks(canvas, p, from, from + length * rate, getComputedStyle(canvas).color, gain, props.mono || r().effects.some((e) => e.on && e.type === "mono"));
    if (reversed()) canvas.style.transform = "scaleX(-1)"; else canvas.style.transform = "";
  });
  const fadePath = (w: number, h: number) => {
    const fi = r().fadeIn * props.zoom;
    const fo = r().fadeOut * props.zoom;
    return `M0,${h} L${fi},0 L${w - fo},0 L${w},${h}`;
  };
  return (
    <div class="sound-region" classList={{ selected: props.selected, ghost: props.ghost, failed: props.failed, muted: props.muted }}
      style={{ left: `${r().start * props.zoom}px`, width: `${width()}px` }} onPointerDown={(e) => props.onPointerDown(e)} onDblClick={() => props.onDblClick()}
      title={`${props.name}\n${formatTime(r().start)} to ${formatTime(regionEnd(r()))}${r().rate !== 1 ? `\nSpeed ${r().rate.toFixed(2)}x` : ""}\nDrag edges to trim, top corners to fade, Alt-drag to copy`}>
      <div class="sound-region-label"><span>{props.name}</span>
        <Show when={r().effects.some((e) => e.on)}><small>FX</small></Show>
        <Show when={r().rate !== 1}><small>{r().rate.toFixed(2)}x</small></Show>
        <Show when={r().gain !== 1}><small>{(20 * Math.log10(Math.max(0.0001, r().gain))).toFixed(1)} dB</small></Show>
      </div>
      <canvas ref={canvas} class="sound-region-wave" />
      <Show when={props.failed}><span class="sound-region-error">Cannot decode</span></Show>
      <Show when={!props.peaks && !props.failed}><span class="sound-region-error">Loading…</span></Show>
      <svg class="sound-region-fades" viewBox={`0 0 ${width()} 100`} preserveAspectRatio="none" aria-hidden="true">
        <path d={fadePath(width(), 100)} />
      </svg>
      <span class="sound-fade-handle" style={{ left: `${r().fadeIn * props.zoom}px` }} />
      <span class="sound-fade-handle" style={{ left: `${width() - r().fadeOut * props.zoom}px` }} />
    </div>
  );
}
