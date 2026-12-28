// A timeline's view state and editing, whatever its clips hold: zoom, snapping, the cursor and range, selection,
// dragging, splitting and closing gaps. `TimelineTracks` draws it and `createPlayback` plays it.
import { createEffect, createMemo, createSignal } from "solid-js";
import { createSnapSound } from "../canvas/snap";
import { closeGaps, cutTime, dragRegion, formatTime, moveTogether, openGap, placeCopies, regionEnd, snapTime, splitRegion, timelineEnd, type Drag, type DragMode, type Region, type TimelineEdit } from "./regions";

const minZoom = 4;
const maxZoom = 2000;
// Grid steps in beats; 0 snaps to nothing and -1 to seconds.
export const grids = [
  { value: 0, label: "No snap" }, { value: 4, label: "Bar" }, { value: 1, label: "Beat" },
  { value: 0.5, label: "1/8" }, { value: 0.25, label: "1/16" }, { value: -1, label: "Seconds" },
];
export type Grid = (typeof grids)[number];
const dragLabels: Record<DragMode, string> = {
  move: "Move", "trim-start": "Trim", "trim-end": "Trim", "fade-in": "Fade in", "fade-out": "Fade out", gain: "Region volume", slip: "Slip", roll: "Move the cut",
};

// Regions copied from a timeline, for the timelines of the same channel.
let clipboard: { from: string; regions: { row: number; region: Omit<Region, "id"> }[] } | null = null;

export interface TimeRange { from: number; to: number }
interface SavedView { zoom?: number; grid?: number; beats?: boolean; height?: number; waveZoom?: number }

export interface TimelineOptions<R extends Region> {
  // Where this device remembers the zoom, grid and track height.
  viewKey: string;
  // Regions copy between timelines with the same `from`; `into` is what a pasted one takes from this timeline.
  copies: { from: string; into: Partial<R> };
  tracks(): { id: number }[];
  regions(): R[];
  bpm(): number;
  // How long a region's clip is in seconds: Infinity while unknown, null for a still one that has no end.
  clipLength(r: R): number | null;
  // Seconds a frame takes, where everything starts and ends on frames.
  frame?(): number;
  // What the grid starts as.
  grid?: number;
  canEdit(): boolean;
  // Saves an action as one undo step and returns the added regions' ids.
  edit(label: string, icon: string, change: TimelineEdit<R>): Promise<number[]>;
  // The cursor was placed by hand.
  onSeek(time: number): void;
  onPickRegion?(): void;
  onError(e: unknown): void;
  onNotice(text: string): void;
  // Something dragged lines up with the cursor or another region.
  onSnap?(): void;
}

export function createTimeline<R extends Region>(options: TimelineOptions<R>) {
  const { regions, canEdit, edit, onError, onNotice } = options;
  const saved = JSON.parse(localStorage.getItem(options.viewKey) ?? "{}") as SavedView;
  const [zoom, setZoom] = createSignal(saved.zoom ?? 60);
  const [trackHeight, setTrackHeight] = createSignal(saved.height ?? 96);
  const [waveZoom, setWaveZoom] = createSignal(saved.waveZoom ?? 1);
  const [beatsMode, setBeatsMode] = createSignal(saved.beats ?? (saved.grid ?? options.grid ?? 1) > 0);
  const [grid, setGrid] = createSignal(saved.grid ?? options.grid ?? 1);
  createEffect(() => localStorage.setItem(options.viewKey, JSON.stringify({ zoom: zoom(), grid: grid(), beats: beatsMode(), height: trackHeight(), waveZoom: waveZoom() })));
  const [cursor, setCursor] = createSignal(0);
  const [range, setRange] = createSignal<TimeRange | null>(null);
  const [loop, setLoop] = createSignal(false);
  const [selected, pickRegions] = createSignal<number[]>([]);
  const [activeTrack, setActiveTrack] = createSignal<number | null>(null);
  const [drag, setDrag] = createSignal<Drag | null>(null);
  const [viewWidth, setViewWidth] = createSignal(800);

  const end = createMemo(() => timelineEnd(regions()));
  const length = createMemo(() => Math.max(end() + 20, viewWidth() / zoom(), 30));
  const beat = () => 60 / (options.bpm() || 120);
  const step = () => (grid() === -1 ? 1 : grid() * beat());
  const x = (t: number) => t * zoom();
  const trackOrder = () => options.tracks().map((t) => t.id);
  const selectedRegions = () => regions().filter((r) => selected().includes(r.id));

  // The regions as shown, with a drag in progress applied. A copy being dragged has its original's id negated.
  const shown = createMemo(() => {
    const d = drag();
    const list = regions();
    if (!d) return list;
    const order = trackOrder();
    const moved = list.map((r) => (d.ids.includes(r.id) ? dragRegion(r, d, order, options.clipLength(r)) : r));
    return d.copy ? [...list, ...moved.filter((r) => d.ids.includes(r.id)).map((r) => ({ ...r, id: -r.id }))] : moved;
  });
  const shownById = createMemo(() => new Map(shown().map((r) => [r.id, r])));
  // Lanes list region ids, so an element stays while its region is dragged or edited.
  const laneIds = createMemo(() => {
    const lanes = new Map<number, number[]>();
    for (const r of shown()) lanes.set(r.trackId, [...(lanes.get(r.trackId) ?? []), r.id]);
    return lanes;
  });
  const noIds: number[] = [];

  // Snap targets: the grid, the cursor and other regions' edges, within 8 pixels.
  const edgesBut = (ignore: number[]) => [cursor(), ...regions().filter((r) => !ignore.includes(r.id)).flatMap((r) => [r.start, regionEnd(r)])];
  function snap(t: number, ignore: number[] = []) {
    if (!grid()) return onFrame(t);
    return onFrame(snapTime(t, step(), edgesBut(ignore), 8 / zoom()));
  }
  // Where a dragged edge meets something, shown as a line across the tracks.
  const [linedUp, setLinedUp] = createSignal<number | null>(null);
  const snapSound = createSnapSound(() => options.onSnap?.());
  function lineUp(t: number | null, ids: number[] = []) {
    const met = t !== null && edgesBut(ids).some((edge) => Math.abs(edge - t) < 1e-3) ? t : null;
    setLinedUp(met);
    snapSound(met === null ? "" : met.toFixed(3));
  }
  function onFrame(t: number) {
    const frame = options.frame?.();
    return frame ? Math.round(t / frame) * frame : t;
  }

  // Ruler marks at a spacing that suits the zoom.
  const ticks = createMemo(() => {
    const beats = beatsMode();
    const unit = beats ? beat() : 1;
    const steps = beats ? [0.25, 0.5, 1, 4, 8, 16, 32, 64, 256, 1024, 4096] : [0.01, 0.05, 0.1, 0.5, 1, 5, 10, 30, 60, 300, 600, 1800, 3600, 14_400];
    const every = steps.find((s) => s * unit * zoom() >= 70) ?? steps.at(-1)!;
    const barLabel = (at: number) => `${Math.floor(at / 4) + 1}${every < 4 ? "." + (Math.floor(at) % 4 + 1) : ""}`;
    const list: { t: number; label: string }[] = [];
    for (let i = 0; i * every * unit <= length(); i++) {
      const t = i * every * unit;
      list.push({ t, label: !beats ? formatTime(t, every < 1) : Number.isInteger(i * every) ? barLabel(i * every) : "" });
    }
    return { list, minor: every * unit / (beats ? 4 : 5) };
  });

  // Elements the drawing component hands over.
  let editor: HTMLElement | undefined;
  let scroller: HTMLElement | undefined;
  const focus = () => editor?.focus({ preventScroll: true });
  // A panel's field being typed in is saved for the regions it was about before others are picked.
  function setSelected(ids: number[]) {
    const now = selected();
    const field = document.activeElement;
    if ((ids.length !== now.length || ids.some((id, i) => id !== now[i])) && editor?.contains(field) && field instanceof HTMLElement && field.matches("input, textarea")) field.blur();
    pickRegions(ids);
  }

  // The zoom that shows all of the timeline.
  const wholeZoom = () => Math.max(1, (scroller?.clientWidth ?? 0) - 40) / Math.max(1, end());
  // Zoom keeps the time under the pointer (or the cursor) in place.
  function zoomTo(value: number, anchorX?: number) {
    if (!scroller) return void setZoom(value);
    // Out as far as the whole timeline, however long it is.
    const least = Math.min(minZoom, wholeZoom());
    const z = Math.max(least, Math.min(maxZoom, value));
    const ax = anchorX ?? Math.max(0, x(cursor()) - scroller.scrollLeft);
    const t = (scroller.scrollLeft + ax) / zoom();
    setZoom(z);
    scroller.scrollLeft = Math.max(0, t * z - ax);
  }
  const fit = () => {
    if (!scroller) return;
    setZoom(Math.min(maxZoom, wholeZoom()));
    scroller.scrollLeft = 0;
  };

  function seek(time: number) {
    setCursor(time);
    options.onSeek(time);
  }

  // Keeps a time in view: while playing, and where something was added.
  function reveal(time: number) {
    if (!scroller) return;
    const px = x(time);
    if (px > scroller.scrollLeft + scroller.clientWidth - 40 || px < scroller.scrollLeft) scroller.scrollLeft = px - 40;
  }

  async function split(at = cursor(), everywhere = false) {
    const candidates = everywhere ? regions() : selected().length ? selectedRegions() : regions().filter((r) => r.trackId === activeTrack());
    const parts = candidates.map((r) => ({ id: r.id, halves: splitRegion<Omit<R, "id"> & Omit<Region, "id">>(withoutId(r), at) }));
    const cut = parts.filter((p) => p.halves);
    if (!cut.length) return onNotice("Put the cursor inside a selected region to split it.");
    setSelected(await edit("Split", "flip-h", {
      changes: cut.map((p) => ({ id: p.id, values: p.halves![0] as Partial<R> })), added: cut.map((p) => p.halves![1]),
    }));
  }
  async function duplicate() {
    const list = selectedRegions();
    if (!list.length) return;
    const span = Math.max(...list.map(regionEnd)) - Math.min(...list.map((r) => r.start));
    setSelected(await edit("Duplicate", "add", { added: list.map((r) => ({ ...withoutId(r), start: r.start + span })) }));
    reveal(Math.min(...list.map((r) => r.start)) + span);
  }
  function copy() {
    const list = selectedRegions();
    if (!list.length) return false;
    const order = trackOrder();
    clipboard = { from: options.copies.from, regions: list.map((r) => ({ row: order.indexOf(r.trackId), region: JSON.parse(JSON.stringify(withoutId(r))) as Omit<R, "id"> })) };
    return true;
  }
  const canPaste = () => clipboard?.from === options.copies.from;
  // At the cursor, from the picked track down; the cursor goes to their end, so pasting again continues there.
  let pasting: Promise<unknown> = Promise.resolve();
  // One after another, so each starts where the one before ended.
  function paste(): Promise<void> {
    const next = pasting.then(pasteOnce);
    pasting = next.catch(() => {});
    return next;
  }
  async function pasteOnce() {
    if (!clipboard || !canPaste()) return;
    const order = trackOrder();
    if (!order.length) return onNotice("Add a track to paste on first.");
    const picked = order.indexOf(activeTrack() ?? -1);
    const copied = clipboard.regions as { row: number; region: Omit<R, "id"> }[];
    const rows = copied.map((c) => c.row);
    const needed = Math.max(...rows) - Math.min(...rows) + 1;
    if (needed > order.length) return onNotice(`These regions are on ${needed} tracks and this timeline has ${order.length}. Add tracks first.`);
    const added = placeCopies<R>(copied, cursor(), picked >= 0 ? picked : Math.min(...copied.map((c) => c.row)), order).map((r) => ({ ...r, ...options.copies.into }));
    const ids = await edit("Paste", "add", { added });
    setSelected(ids);
    reveal(cursor());
    seek(onFrame(Math.max(...added.map((r) => regionEnd(r as unknown as R)))));
  }
  async function cut() {
    if (copy()) await remove();
  }
  async function remove() {
    const ids = selected();
    if (!ids.length) return;
    setSelected([]);
    await edit("Delete regions", "delete", { removed: ids });
  }
  async function removeAndClose() {
    const ids = selected();
    if (!ids.length) return;
    setSelected([]);
    await edit("Delete and close the gap", "remove", closeGaps(regions().map((r) => ({ ...r })), ids));
  }
  // Changes each selected region its own way, as one undo step.
  async function adjust(label: string, icon: string, change: (r: R) => Partial<R>) {
    const list = selectedRegions();
    if (list.length) await edit(label, icon, { changes: list.map((r) => ({ id: r.id, values: change(r) })) });
  }
  // Ends or starts regions at the cursor.
  async function trimToCursor(side: "trim-start" | "trim-end") {
    const at = cursor();
    const list = (selected().length ? selectedRegions() : regions().filter((r) => r.trackId === activeTrack())).filter((r) => at > r.start && at < regionEnd(r));
    if (!list.length) return onNotice("Put the cursor inside a selected region to trim it.");
    await edit("Trim", "rename", { changes: list.map((r) => {
      const dt = at - (side === "trim-start" ? r.start : regionEnd(r));
      return { id: r.id, values: dragRegion({ ...r }, { mode: side, ids: [r.id], dt, tracks: 0, copy: false, value: 0 }, trackOrder(), options.clipLength(r)) };
    }) });
  }
  // One frame, or a step of the grid where there are none.
  const stepBy = (direction: number) => seek(Math.max(0, onFrame(cursor() + direction * (options.frame?.() ?? (grid() ? step() : 0.1)))));
  // Cuts the time range out of every track and closes the gap.
  async function rippleDelete() {
    const r = range();
    if (!r) return onNotice("Select a time range on the ruler first.");
    await edit("Delete time", "remove", cutTime(regions().map((g) => ({ ...g })), r.from, r.to));
    setRange(null);
    setCursor(r.from);
  }
  // Opens a gap at the cursor in every track, cutting what is across it, by the selected range's length, or a bar.
  async function insertGap(label: string) {
    const r = range();
    const at = r?.from ?? cursor();
    const gap = r ? r.to - r.from : 4 * beat();
    if (regions().length) await edit(label, "add", openGap(regions().map((g) => ({ ...g })), at, gap));
  }
  const nudge = (direction: number) => shift(selectedRegions(), (grid() ? step() : options.frame?.() ?? 0.1) * direction, "Nudge");
  async function shift(list: R[], by: number, label: string) {
    if (!list.length) return;
    const all = Math.max(by, -Math.min(...list.map((r) => r.start)));
    await edit(label, "rename", { changes: list.map((r) => ({ id: r.id, values: { start: r.start + all } as Partial<R> })) });
  }

  // Pointer work on a region: edges trim (Ctrl moves the cut to the next region too, Alt closes or opens the gap), top
  // corners fade, the rest moves (Alt copies, Ctrl slips the clip inside).
  function regionDown(e: PointerEvent, regionId: number) {
    const r = regions().find((g) => g.id === regionId);
    if (e.button !== 0 || !r) return;
    e.stopPropagation();
    e.preventDefault();
    focus();
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const found = canEdit() ? dragModeAt(e, r, box) : "move";
    const ripple = e.altKey && (found === "trim-start" || found === "trim-end");
    const beside = e.ctrlKey && (found === "trim-start" || found === "trim-end") ? regions().find((g) => g.trackId === r.trackId && g.id !== r.id
      && Math.abs(found === "trim-end" ? g.start - regionEnd(r) : regionEnd(g) - r.start) < 0.01) : undefined;
    const mode: DragMode = beside ? "roll" : found;
    const pair = beside && (found === "trim-end" ? [r, beside] : [beside, r]);
    const ids = pair ? pair.map((g) => g.id) : selected().includes(r.id) && mode === "move" ? selected() : [r.id];
    if (!e.shiftKey || mode !== "move") setSelected(pair ? [r.id] : ids);
    else setSelected(selected().includes(r.id) ? selected().filter((s) => s !== r.id) : [...selected(), r.id]);
    setActiveTrack(r.trackId);
    options.onPickRegion?.();
    if (!canEdit()) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const startEdge = found === "trim-end" ? regionEnd(r) : mode === "fade-out" ? regionEnd(r) - r.fadeOut : mode === "fade-in" ? r.start + r.fadeIn : r.start;
    let moved = false;
    const move = (m: PointerEvent) => {
      if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 3) return;
      moved = true;
      const raw = (m.clientX - x0) / zoom();
      let endMet = false;
      let target = mode === "fade-in" || mode === "fade-out" || m.shiftKey ? startEdge + raw : snap(startEdge + raw, ids);
      // A moved region also meets others with its end, when its start meets nothing.
      if (mode === "move" && !m.shiftKey && grid() && !edgesBut(ids).some((edge) => Math.abs(edge - target) < 1e-3)) {
        const meets = edgesBut(ids).map((edge) => edge - r.length).filter((start) => Math.abs(start - startEdge - raw) < 8 / zoom());
        if (meets.length) {
          target = onFrame(meets.reduce((best, start) => (Math.abs(start - startEdge - raw) < Math.abs(best - startEdge - raw) ? start : best)));
          endMet = true;
        }
      }
      let dt = target - startEdge;
      if (pair) {
        // As far as both can go, so they still meet.
        const [first, second] = pair.map((g, i) => dragRegion(g, { mode: i ? "trim-start" : "trim-end", ids: [g.id], dt, tracks: 0, copy: false, value: 0 }, [], options.clipLength(g)));
        const allowed = [regionEnd(first!) - regionEnd(pair[0]!), second!.start - pair[1]!.start];
        dt = dt > 0 ? Math.min(...allowed) : Math.max(...allowed);
      }
      const next = moveTogether(regions(), {
        mode, ids, dt, copy: mode === "move" && m.altKey,
        tracks: mode === "move" ? Math.round((m.clientY - y0) / trackHeight()) : 0, value: (y0 - m.clientY) / 4,
      }, trackOrder());
      const met = endMet ? target + r.length : target;
      if (mode !== "slip" && mode !== "gain") lineUp(m.shiftKey || next.dt !== dt ? null : met, ids);
      setDrag(next);
    };
    // On the window: a region moved to another track is drawn by a new element.
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      const d = drag();
      setDrag(null);
      lineUp(null);
      if (d && moved) void drop(d, ripple).catch(onError);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }
  function dragModeAt(e: PointerEvent, r: R, box: DOMRect): DragMode {
    const px = e.clientX - box.left;
    const edge = Math.min(8, box.width / 4);
    const reach = Math.min(8, box.width / 6);
    const nearIn = Math.abs(px - x(r.fadeIn));
    const nearOut = Math.abs(px - (box.width - x(r.fadeOut)));
    if (e.clientY - box.top < 12 && Math.min(nearIn, nearOut) < reach) return nearIn <= nearOut ? "fade-in" : "fade-out";
    if (px < edge) return "trim-start";
    if (px > box.width - edge) return "trim-end";
    return e.ctrlKey ? (e.shiftKey ? "gain" : "slip") : "move";
  }
  async function drop(d: Drag, ripple = false) {
    const order = trackOrder();
    const after = regions().filter((g) => d.ids.includes(g.id)).map((g) => dragRegion({ ...g }, d, order, options.clipLength(g)));
    if (d.copy) setSelected(await edit("Copy", "add", { added: after.map(withoutId) }));
    else if (ripple) {
      const [now] = after;
      const was = regions().find((g) => g.id === now!.id)!;
      const by = now!.length - was.length;
      const later = regions().filter((g) => g.trackId === was.trackId && g.id !== was.id && g.start >= regionEnd(was) - 0.005);
      await edit("Trim and close the gap", "rename", { changes: [
        { id: was.id, values: { ...now!, start: was.start } }, ...later.map((g) => ({ id: g.id, values: { start: Math.max(0, g.start + by) } as Partial<R> })),
      ] });
    } else await edit(dragLabels[d.mode], "rename", { changes: after.map((g) => ({ id: g.id, values: g })) });
  }

  // Dragging on the ruler or empty lane space places the cursor and selects a time range.
  function timeDown(e: PointerEvent, trackId?: number) {
    if (e.button !== 0) return;
    e.preventDefault();
    focus();
    const el = e.currentTarget as HTMLElement;
    const at = (clientX: number) => timeAt(el, clientX);
    const t0 = e.shiftKey && range() ? range()!.from : snap(at(e.clientX));
    if (trackId !== undefined) { setActiveTrack(trackId); setSelected([]); }
    seek(t0);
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
  // The time under a point of an element that starts at time 0.
  const timeAt = (el: HTMLElement, clientX: number) => Math.max(0, (clientX - el.getBoundingClientRect().left) / zoom());

  return {
    tracks: options.tracks, regions, canEdit, onError,
    zoom, trackHeight, setTrackHeight, waveZoom, setWaveZoom, beatsMode, setBeatsMode, grid, setGrid,
    cursor, setCursor, range, setRange, loop, setLoop, selected, setSelected, activeTrack, setActiveTrack,
    end, length, x, ticks, snap, linedUp, timeAt, focus, seek, zoomTo, fit,
    selectedRegions, shownRegion: (id: number) => shownById().get(id), regionIdsOn: (trackId: number) => laneIds().get(trackId) ?? noIds,
    split, duplicate, copy, cut, paste, canPaste, adjust, remove, removeAndClose, trimToCursor, stepBy, rippleDelete, insertGap, nudge, regionDown, timeDown,
    setEditor: (el: HTMLElement) => { editor = el; }, editor: () => editor,
    setScroller: (el: HTMLElement) => { scroller = el; },
    setViewWidth,
    scrollToStart: () => { if (scroller) scroller.scrollLeft = 0; },
    reveal,
  };
}

function withoutId<R extends Region>(r: R): Omit<R, "id"> {
  const { id: _, ...rest } = r;
  return rest;
}

// What the shared components need of a timeline, whatever its regions carry besides.
export type TimelineView = Omit<ReturnType<typeof createTimeline<Region>>, "regions" | "selectedRegions">;
