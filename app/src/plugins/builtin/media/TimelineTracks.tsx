// A timeline's tracks: their heads, the ruler, and a lane each, with the cursor and the selected range over them.
import { For, Show, createSignal, onCleanup, onMount, type JSX } from "solid-js";
import { Icon } from "../../../theme/icons";
import type { Playback } from "./createPlayback";
import type { TimelineView } from "./createTimeline";

const headerWidth = 188;

export interface LaneTrack { id: number; color: string; mute: boolean }

export default function TimelineTracks<T extends LaneTrack>(props: {
  timeline: TimelineView; playback: Playback; tracks: T[];
  head(track: T): JSX.Element;
  region(id: number, track: T): JSX.Element;
  // Beside the track height, in the corner above the heads.
  tools?: JSX.Element;
  onAddTrack(): void;
  // What can be dropped on a lane, and what a drop does; `trackId` null is a new track.
  accepts(types: readonly string[]): boolean;
  onDrop(data: DataTransfer, trackId: number | null, time: number): void;
  emptyText: string;
  newTrackText: string;
}) {
  const t = props.timeline;
  const { x, range } = t;
  const [dropAt, setDropAt] = createSignal<{ track: number | null; time: number } | null>(null);
  let scroller!: HTMLDivElement;
  let heads!: HTMLDivElement;
  onMount(() => {
    t.setScroller(scroller);
    const observer = new ResizeObserver(() => t.setViewWidth(scroller.clientWidth));
    observer.observe(scroller);
    onCleanup(() => observer.disconnect());
  });

  const dropTarget = (trackId: number | null) => ({
    onDragOver(e: DragEvent & { currentTarget: HTMLElement }) {
      if (!t.canEdit() || !props.accepts(e.dataTransfer?.types ?? [])) return;
      e.preventDefault();
      t.focus();
      setDropAt({ track: trackId, time: t.snap(t.timeAt(e.currentTarget, e.clientX)) });
    },
    onDragLeave: () => setDropAt(null),
    onDrop(e: DragEvent) {
      e.preventDefault();
      t.focus();
      const at = dropAt();
      setDropAt(null);
      if (at && t.canEdit() && e.dataTransfer) props.onDrop(e.dataTransfer, trackId, at.time);
    },
  });
  const spanStyle = (r: { from: number; to: number }) => ({ left: `${x(r.from)}px`, width: `${x(r.to - r.from)}px` });
  function onWheel(e: WheelEvent) {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    t.zoomTo(t.zoom() * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - scroller.getBoundingClientRect().left);
  }

  return (
    <div class="media-main" style={{ "--header": `${headerWidth}px`, "--track": `${t.trackHeight()}px` }}>
      <div class="media-heads">
        <div class="media-corner"><button class="mw-button mw-box" disabled={!t.canEdit()} onClick={() => props.onAddTrack()}><Icon name="add" size={15} />Track</button>
          <input style={{ width: "60px" }} title="Track height" aria-label="Track height" type="range" min="84" max="240" value={t.trackHeight()} onInput={(e) => t.setTrackHeight(e.currentTarget.valueAsNumber)} />
          {props.tools}
        </div>
        <div class="media-head-list" ref={heads} onWheel={(e) => { if (!e.ctrlKey && !e.metaKey) scroller.scrollTop += e.deltaY; }}>
          <For each={props.tracks}>{(track) => props.head(track)}</For>
          <div class="media-new-track-head" />
        </div>
      </div>
      <div class="media-scroll mw-scroll-fade" ref={scroller} onWheel={onWheel}
        onScroll={() => { props.playback.stopFollowing(); heads.scrollTop = scroller.scrollTop; }}>
        <div class="media-grid-area" style={{ width: `${x(t.length())}px` }}>
          <div class="media-ruler" onPointerDown={(e) => t.timeDown(e)} style={{ "--minor": `${x(t.ticks().minor)}px` }}>
            <For each={t.ticks().list}>{(tick) => <span class="media-tick" style={{ left: `${x(tick.t)}px` }}>{tick.label}</span>}</For>
            <Show when={range()}>{(r) => <div class="media-ruler-range" classList={{ loop: t.loop() }} style={spanStyle(r())} />}</Show>
            <div class="media-ruler-cursor" style={{ left: `${x(t.cursor())}px` }} />
          </div>
          <For each={props.tracks}>{(track) =>
            <div class="media-track media-lane" classList={{ drop: dropAt()?.track === track.id, muted: track.mute }} style={{ "--color": track.color }}
              onPointerDown={(e) => t.timeDown(e, track.id)} {...dropTarget(track.id)}>
              <For each={t.regionIdsOn(track.id)}>{(id) => props.region(id, track)}</For>
              <Show when={dropAt()?.track === track.id}><div class="media-drop-mark" style={{ left: `${x(dropAt()!.time)}px` }} /></Show>
            </div>
          }</For>
          <div class="media-new-track" classList={{ drop: dropAt()?.track === null }} {...dropTarget(null)}>
            <span>{props.tracks.length ? props.newTrackText : props.emptyText}</span>
          </div>
          <div class="media-overlay" aria-hidden="true">
            <Show when={range()}>{(r) => <div class="media-range-shade" style={spanStyle(r())} />}</Show>
            <Show when={t.linedUp() !== null}><div class="media-lined-up mw-fade-in" style={{ left: `${x(t.linedUp()!)}px` }} /></Show>
            <div class="media-cursor" classList={{ playing: props.playback.playing() }} style={{ left: `${x(t.cursor())}px` }} />
          </div>
        </div>
      </div>
    </div>
  );
}
