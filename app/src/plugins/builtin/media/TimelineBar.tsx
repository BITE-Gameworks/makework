// The bar over a timeline: transport, clock and level, snapping, editing, zoom, and undo.
import { Show, type JSX } from "solid-js";
import { Icon } from "../../../theme/icons";
import HistoryControls from "../../../ui/HistoryControls";
import Select from "../../../ui/Select";
import type { ChannelContext } from "../../types";
import { NumberField } from "../design/fields";
import type { Playback } from "./createPlayback";
import { grids, type Grid, type TimelineView } from "./createTimeline";
import { formatTime } from "./regions";

export default function TimelineBar(props: {
  ctx: ChannelContext; timeline: TimelineView; playback: Playback;
  bpm: number; onTempo(bpm: number): void;
  // What can be snapped to, the usual beats and seconds unless given.
  grids?: Grid[];
  // What opening a gap is called, such as "Insert silence".
  gapLabel: string;
  // Beside the zoom, such as a download button; and at the end, such as the shortcuts and panel buttons.
  tools?: JSX.Element; children?: JSX.Element;
}) {
  const t = props.timeline;
  const p = props.playback;
  const run = (work: Promise<unknown>) => void work.catch(t.onError);
  const locked = () => !t.canEdit();
  return (
    <div class="media-options media-transport">
      <div class="view-tools mw-box" role="toolbar" aria-label="Transport">
        <button class="icon-button" title="Back to start (Home)" aria-label="Back to start" onClick={() => t.seek(0)}><Icon name="back" /></button>
        <button class="mw-button primary mw-box media-play" title="Play or pause (Space)" onClick={p.toggle}>
          <Icon name={p.playing() ? "pause" : "play"} />{p.playing() ? "Pause" : "Play"}
        </button>
        <button class="icon-button" title="Stop" aria-label="Stop" disabled={!p.playing() && !t.cursor()} onClick={() => p.stop(true)}><Icon name="stop" /></button>
        <button class="icon-button" classList={{ on: t.loop() }} aria-pressed={t.loop()} title={t.loop() ? "Disable loop (L)" : "Loop the selected range (L)"} aria-label="Loop" onClick={() => t.setLoop(!t.loop())}><Icon name="refresh" /></button>
      </div>
      <output class="media-clock mw-box" title="Cursor / length">{formatTime(t.cursor())}<small> / {formatTime(t.end())}</small></output>
      <div class="media-meter" title="Output level" aria-hidden="true"><div style={{ width: `${Math.min(100, p.level() * 100)}%`, background: p.level() > 0.98 ? "var(--mw-danger)" : undefined }} /></div>
      <Show when={p.clipped()}><button class="mw-button" style={{ color: "var(--mw-danger)" }} title="Output reached full scale. Click to clear." onClick={p.clearClipped}>Clip</button></Show>
      <div class="view-tools mw-box" role="toolbar" aria-label="Timing">
        <button class="mw-button mw-box" title="Switch ruler between beats and time" onClick={() => t.setBeatsMode(!t.beatsMode())}>{t.beatsMode() ? "Beats" : "Time"}</button>
        Snap <Select label="Snap to" value={t.grid()} options={props.grids ?? grids} onChange={t.setGrid} class="media-grid" />
        <NumberField label="BPM" title="Tempo in beats per minute" value={props.bpm} min={20} max={400} decimals={0} onCommit={props.onTempo} />
      </div>
      <div class="view-tools mw-box" role="toolbar" aria-label="Edit">
        <button class="icon-button" title="Split at the cursor (S)" aria-label="Split" disabled={locked()} onClick={() => run(t.split())}><Icon name="flip-h" /></button>
        <button class="icon-button" title="Duplicate (Ctrl+D)" aria-label="Duplicate" disabled={locked() || !t.selected().length} onClick={() => run(t.duplicate())}><Icon name="copy" /></button>
        <button class="icon-button" title="Delete regions (Delete)" aria-label="Delete regions" disabled={locked() || !t.selected().length} onClick={() => run(t.remove())}><Icon name="delete" /></button>
        <button class="icon-button" title="Delete the selected time on every track and close the gap (Shift+Delete)" aria-label="Delete time" disabled={locked() || !t.range()} onClick={() => run(t.rippleDelete())}><Icon name="remove" /></button>
        <button class="icon-button" title={`${props.gapLabel} at the cursor: the selected range's length, or a bar`} aria-label={props.gapLabel} disabled={locked()} onClick={() => run(t.insertGap(props.gapLabel))}><Icon name="distribute-h" /></button>
      </div>
      <div class="view-tools mw-box" role="toolbar" aria-label="View">
        <button class="icon-button" title="Zoom out (-)" aria-label="Zoom out" onClick={() => t.zoomTo(t.zoom() / 1.5)}><Icon name="zoom-out" /></button>
        <button class="icon-button" title="Zoom in (+)" aria-label="Zoom in" onClick={() => t.zoomTo(t.zoom() * 1.5)}><Icon name="zoom-in" /></button>
        <button class="icon-button" title="Fit the timeline" aria-label="Fit" onClick={() => t.fit()}><Icon name="fit-all" /></button>
        {props.tools}
      </div>
      <span class="media-hint media-range"><Show when={t.range()}>{(r) => `Selected ${formatTime(r().from)} to ${formatTime(r().to)} (${(r().to - r().from).toFixed(2)} s)`}</Show></span>
      <div class="view-tools view-history mw-box">
        <HistoryControls history={props.ctx.history} onError={t.onError} />
      </div>
      {props.children}
    </div>
  );
}
