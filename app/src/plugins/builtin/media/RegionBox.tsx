import { Show, type JSX } from "solid-js";
import type { MixRegion } from "./audioEngine";
import { formatTime, regionEnd } from "./regions";

// A region on its lane: its name and marks above, its fades over whatever `children` draw of it.
export default function RegionBox(props: {
  region: MixRegion; zoom: number; name: string; selected: boolean; muted: boolean;
  // Shown over the region when it can't be drawn yet.
  status?: string; failed?: boolean;
  onPointerDown(e: PointerEvent): void; onDblClick(): void; onContextMenu?(e: MouseEvent): void; children: JSX.Element;
}) {
  const r = () => props.region;
  const width = () => Math.max(2, r().length * props.zoom);
  const fadeIn = () => r().fadeIn * props.zoom;
  const fadeOut = () => width() - r().fadeOut * props.zoom;
  // A copy still being dragged has a negative id.
  const ghost = () => r().id < 0;
  return (
    <div class="media-region" classList={{ selected: props.selected || ghost(), ghost: ghost(), failed: props.failed, muted: props.muted }}
      style={{ left: `${r().start * props.zoom}px`, width: `${width()}px` }} onPointerDown={(e) => props.onPointerDown(e)} onDblClick={() => props.onDblClick()} onContextMenu={(e) => props.onContextMenu?.(e)}
      title={`${props.name}\n${formatTime(r().start)} to ${formatTime(regionEnd(r()))}${r().rate !== 1 ? `\nSpeed ${r().rate.toFixed(2)}x` : ""}\nDrag edges to trim, top corners to fade, Alt-drag to copy`}>
      <div class="media-region-label"><span>{props.name}</span>
        <Show when={r().effects.some((e) => e.on)}><small>FX</small></Show>
        <Show when={r().rate !== 1}><small>{r().rate.toFixed(2)}x</small></Show>
        <Show when={r().gain !== 1}><small>{(20 * Math.log10(Math.max(0.0001, r().gain))).toFixed(1)} dB</small></Show>
      </div>
      {props.children}
      <Show when={props.status}><span class="media-region-error">{props.status}</span></Show>
      <svg class="media-region-fades" viewBox={`0 0 ${width()} 100`} preserveAspectRatio="none" aria-hidden="true">
        <path d={`M0,100 L${fadeIn()},0 L${fadeOut()},0 L${width()},100`} />
      </svg>
      <span class="media-fade-handle" style={{ left: `${fadeIn()}px` }} />
      <span class="media-fade-handle" style={{ left: `${fadeOut()}px` }} />
    </div>
  );
}
