// What a region shows on its lane: small frames of its clip, or its title.
import { Show, createEffect } from "solid-js";
import { sourceTime, type Clip, type Region } from "./model";
import type { Strip } from "./thumbs";

const widest = 8192;

export default function RegionPicture(props: { region: Region; clip?: Clip; strip?: Strip; zoom: number; height: number }) {
  let canvas!: HTMLCanvasElement;
  createEffect(() => {
    const { region: r, strip, zoom, height } = props;
    if (!strip || !strip.pictures.length) return;
    const width = Math.max(1, Math.min(widest, Math.round(r.length * zoom)));
    const h = Math.max(1, Math.round(height));
    Object.assign(canvas, { width, height: h });
    const c = canvas.getContext("2d")!;
    const first = strip.pictures[0]!;
    const each = Math.max(8, (first.width / first.height) * h);
    for (let x = 0; x < width; x += each) {
      const time = sourceTime(r, r.offset / r.rate + ((x + each / 2) / width) * r.length, props.clip?.duration ?? 0);
      const i = strip.times.reduce((best, t, j) => (Math.abs(t - time) < Math.abs(strip.times[best]! - time) ? j : best), 0);
      c.drawImage(strip.pictures[i]!, x, 0, each, h);
    }
  });
  return (
    <Show when={props.region.kind === "title"} fallback={<Show when={props.strip}><canvas ref={canvas} class="video-strip" /></Show>}>
      <span class="video-region-text">{props.region.look.title?.text}</span>
    </Show>
  );
}
