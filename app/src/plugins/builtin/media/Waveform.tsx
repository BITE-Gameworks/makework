import { createEffect } from "solid-js";
import { drawPeaks, type MixRegion, type Peaks } from "./audioEngine";

// The sound of a region, drawn in the color of its text. Zoom and height are read so it redraws with them.
export default function Waveform(props: { region: MixRegion; peaks?: Peaks; zoom: number; height: number; scale: number; mono: boolean }) {
  let canvas!: HTMLCanvasElement;
  const has = (type: string) => props.region.effects.some((e) => e.on && e.type === type);
  createEffect(() => {
    void props.zoom;
    void props.height;
    const { offset, length, rate, gain } = props.region;
    if (!props.peaks) return;
    drawPeaks(canvas, props.peaks, offset, offset + length * rate, getComputedStyle(canvas).color, gain * props.scale, props.mono || has("mono"));
    canvas.style.transform = has("reverse") ? "scaleX(-1)" : "";
  });
  return <canvas ref={canvas} class="media-region-wave" />;
}
