// A sample stroke drawn with a brush, in the text color, lighter at its ends as a pen would be.
import { createEffect } from "solid-js";
import { StrokeRenderer, isPixelTip, tipMask, type Brush } from "./brushes";

const width = 96;
const height = 24;

export function BrushPreview(props: { brush: Brush }) {
  let el!: HTMLCanvasElement;
  createEffect(() => {
    const b = props.brush;
    void Promise.resolve(isPixelTip(b.settings) ? null : tipMask(b)).then((mask) => {
      const ctx = el?.getContext("2d");
      if (!ctx) return;
      const color = getComputedStyle(el).color || "#ffffff";
      const pixel = isPixelTip(b.settings);
      const k = pixel ? 4 : 1;
      const buffer = Object.assign(document.createElement("canvas"), { width: width / k, height: height / k });
      const size = pixel ? 1 : Math.min(14, height * 0.6);
      const r = new StrokeRenderer(buffer.getContext("2d")!, { ...b, settings: { ...b.settings, smoothing: 0, scatter: Math.min(b.settings.scatter, 0.3) } }, mask, color, size);
      for (let i = 0; i <= 48; i++) {
        const t = i / 48;
        r.add({ x: (6 + t * (width - 12)) / k, y: (height / 2 + Math.sin(t * Math.PI * 2) * height * 0.22) / k, pressure: Math.sin(t * Math.PI) * 0.9 + 0.1 });
      }
      ctx.clearRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = !pixel;
      ctx.drawImage(buffer, 0, 0, width, height);
    }, () => {});
  });
  return <canvas ref={el} class="paint-brush-preview" width={width} height={height} aria-hidden="true" />;
}
