import { PaintFluid, type fluidDefaults } from "./fluid";
import { makeCanvas, type Region } from "./raster";

export const modifiers = [
  { key: "mix", label: "Mix pigments", icon: "design-palette" },
  { key: "wet", label: "Wet watercolor", icon: "paint-blur" },
  { key: "drip", label: "Dripping paint", icon: "paint-wet" },
  { key: "canvas", label: "Canvas texture", icon: "paint-tiled" },
] as const;

export type ModifierParameters = typeof fluidDefaults & { mixStrength: number };
export type Modifiers = Record<typeof modifiers[number]["key"], boolean> & ModifierParameters;

function grain(x: number, y: number) {
  const n = Math.imul(x, 15485863) ^ Math.imul(y, 32452843);
  return (Math.imul(n ^ (n >>> 13), 1597334677) >>> 0) / 4294967296;
}

export function modifyPixels(data: Uint8ClampedArray, base: Uint8ClampedArray | undefined, region: Region, options: Modifiers) {
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue;
    if (options.mix && base?.[i + 3]) {
      const strength = options.mixStrength * base[i + 3] / 255;
      const yellow = (p: Uint8ClampedArray) => Math.max(0, Math.min(p[i], p[i + 1]) - p[i + 2]);
      const blue = (p: Uint8ClampedArray) => Math.max(0, p[i + 2] - Math.max(p[i], p[i + 1]));
      const green = (yellow(data) * blue(base) + yellow(base) * blue(data)) / 510;
      for (let c = i; c < i + 3; c++) {
        const mixed = Math.sqrt((data[c] + 16) * (base[c] + 16)) - 16;
        data[c] += strength * (mixed + (c === i + 1 ? green : 0) - data[c]);
      }
    }
    if (options.canvas) {
      const x = region.x + i / 4 % region.w, y = region.y + Math.floor(i / 4 / region.w);
      const weave = (x % 4 === 0 || y % 4 === 0) ? 0.55 : 0.85;
      data[i + 3] *= 1 - options.textureStrength * (1 - weave - grain(x, y) * 0.15);
    }
  }
}

export function modifyStroke(stroke: HTMLCanvasElement, layer: HTMLCanvasElement | null | undefined, region: Region, options: Modifiers, output = stroke) {
  if (!options.mix && !options.canvas) return;
  const { x, y, w, h } = region;
  const ctx = stroke.getContext("2d")!;
  const image = ctx.getImageData(x, y, w, h);
  const base = options.mix ? layer?.getContext("2d")!.getImageData(x, y, w, h).data : undefined;
  modifyPixels(image.data, base, region, options);
  output.getContext("2d")!.putImageData(image, x, y);
}

export class LiquidStroke {
  private readonly spacing: number;
  private readonly fluid: PaintFluid;
  private readonly weave?: CanvasPattern;
  private readonly patch: HTMLCanvasElement;
  private readonly sample: HTMLCanvasElement;
  private sampledLayer = false;

  constructor(private readonly output: HTMLCanvasElement, private readonly options: Modifiers, size: number) {
    const { width, height } = output;
    // Bound the solver's working set on large pictures and resolve small brushes more finely.
    this.spacing = Math.max(1, Math.min(4, Math.floor(size / 12)), Math.ceil(Math.sqrt(width * height / 450000)));
    const w = Math.ceil(width / this.spacing), h = Math.ceil(height / this.spacing);
    this.fluid = new PaintFluid(w, h, options.wet, options.drip, options.canvas, options);
    if (options.canvas && options.textureStrength) {
      const tile = makeCanvas(128, 128);
      const ctx = tile.getContext("2d")!;
      const pixels = ctx.createImageData(tile.width, tile.height);
      pixels.data.fill(255);
      modifyPixels(pixels.data, undefined, { x: 0, y: 0, w: tile.width, h: tile.height }, options);
      ctx.putImageData(pixels, 0, 0);
      this.weave = output.getContext("2d")!.createPattern(tile, "repeat") ?? undefined;
    }
    this.patch = makeCanvas(w, h);
    this.sample = makeCanvas(w, h);
  }

  add(stroke: HTMLCanvasElement, layer: HTMLCanvasElement | null | undefined, bounds: Region, load = 1) {
    const k = this.spacing;
    const x = Math.floor(bounds.x / k), y = Math.floor(bounds.y / k);
    const w = Math.ceil((bounds.x + bounds.w) / k) - x, h = Math.ceil((bounds.y + bounds.h) / k) - y;
    const read = (source: HTMLCanvasElement) => {
      if (k === 1) return source.getContext("2d")!.getImageData(x, y, w, h).data;
      const ctx = this.sample.getContext("2d")!;
      ctx.clearRect(x, y, w, h);
      ctx.drawImage(source, x * k, y * k, w * k, h * k, x, y, w, h);
      return ctx.getImageData(x, y, w, h).data;
    };
    if (this.options.wet && this.options.pickup && layer && !this.sampledLayer) {
      const ctx = this.sample.getContext("2d")!;
      const { width, height } = this.sample;
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(layer, 0, 0, layer.width / k, layer.height / k);
      this.fluid.setUnderlying(ctx.getImageData(0, 0, width, height).data);
      this.sampledLayer = true;
    }
    const data = read(stroke);
    const base = this.options.mix && layer ? read(layer) : undefined;
    stroke.getContext("2d")!.clearRect(bounds.x, bounds.y, bounds.w, bounds.h);
    if (this.options.mix) modifyPixels(data, base, { x, y, w, h }, { ...this.options, canvas: false });
    for (let j = 0, p = 0; j < h; j++) for (let i = 0; i < w; i++, p += 4) {
      if (data[p + 3]) this.fluid.deposit(x + i, y + j, load * data[p + 3] / 255, data[p], data[p + 1], data[p + 2]);
    }
  }

  advance(rotation: number) {
    let moving = false;
    for (let n = 0; n < 2; n++) {
      moving = this.fluid.step(rotation);
      if (!moving) break;
    }
    const region = this.fluid.bounds;
    if (!region) return null;
    const { x, y, w, h } = region;
    const patch = this.patch.getContext("2d")!;
    const image = patch.createImageData(w, h);
    this.fluid.render(image.data, region);
    patch.putImageData(image, x, y);
    const ctx = this.output.getContext("2d")!;
    const k = this.spacing;
    ctx.clearRect(x * k, y * k, w * k, h * k);
    ctx.drawImage(this.patch, x, y, w, h, x * k, y * k, w * k, h * k);
    if (this.weave) {
      ctx.save();
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = this.weave;
      ctx.fillRect(x * k, y * k, w * k, h * k);
      ctx.restore();
      this.fluid.render(image.data, region, true);
      patch.putImageData(image, x, y);
      ctx.drawImage(this.patch, x, y, w, h, x * k, y * k, w * k, h * k);
    }
    return { moving, bounds: { x: x * k, y: y * k, w: w * k, h: h * k } };
  }
}
