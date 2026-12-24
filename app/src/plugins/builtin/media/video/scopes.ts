import type { Pixels } from "../image/keyout";

export type ScopeKind = "waveform" | "parade" | "vectorscope" | "histogram";

export function drawScope(kind: ScopeKind, source: Pixels, out: Pixels): void {
  const { data, width, height } = out;
  data.fill(0);
  if (!width || !height) return;
  const trace = (x: number, y: number, r: number, g: number, b: number, alpha = 35) => {
    const i = 4 * (Math.round(y) * width + Math.round(x));
    data[i] = data[i]! + r;
    data[i+1] = data[i+1]! + g;
    data[i+2] = data[i+2]! + b;
    data[i+3] = data[i+3]! + alpha;
  };
  const cx = (width - 1) / 2, cy = (height - 1) / 2, radius = Math.min(cx, cy);
  if (kind === "vectorscope") {
    for (let i = 0; i < 7 * radius; i++) {
      const angle = i * 2 * Math.PI / (7 * radius);
      trace(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle), 150, 150, 150, 90);
    }
    for (let i = 1; i < radius; i++) trace(cx - .49*i, cy - .87*i, 255, 180, 120, 100);
  }
  const bins = kind === "histogram" ? new Uint32Array(768) : undefined;
  const stride = Math.max(1, Math.ceil(Math.sqrt(source.width * source.height / 18000)));
  const src = source.data, scale = (height - 1) / 255;
  for (let y = 0; y < source.height; y += stride) for (let x = 0; x < source.width; x += stride) {
    const i = 4 * (y * source.width + x);
    if (!src[i+3]) continue;
    const r = src[i]!, g = src[i+1]!, b = src[i+2]!;
    const u = x / Math.max(1, source.width - 1);
    if (bins) {
      bins[r]!++;
      bins[256+g]!++;
      bins[512+b]!++;
    } else if (kind === "parade") {
      const span = Math.max(0, Math.floor(width / 3) - 1);
      trace(u*span, (255-r)*scale, 255, 0, 0);
      trace(Math.floor(width/3)+u*span, (255-g)*scale, 0, 255, 0);
      trace(Math.floor(2*width/3)+u*span, (255-b)*scale, 0, 0, 255);
    } else {
      const luma = .2126*r + .7152*g + .0722*b;
      if (kind === "waveform") trace(u*(width-1), (255-luma)*scale, 220, 245, 255);
      else trace(cx + radius*(b-luma)/(.9278*255), cy - radius*(r-luma)/(.7874*255), 155, 255, 190);
    }
  }
  if (!bins) return;
  let peak = 1;
  for (const n of bins) peak = Math.max(peak, n);
  for (let i = 0; i < bins.length; i++) {
    const h = Math.ceil(height * bins[i]! / peak);
    const left = Math.floor((i%256)*width/256);
    const right = Math.max(left+1, Math.floor((i%256+1)*width/256));
    for (let x = left; x < right; x++) for (let y = height-h; y < height; y++)
      trace(x, y, i < 256 ? 255 : 0, i >= 256 && i < 512 ? 255 : 0, i >= 512 ? 255 : 0, 165);
  }
}
