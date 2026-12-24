// Palette files: GIMP (.gpl), JASC (.pal), paint.net (.txt), hex lists (.hex), Adobe swatch exchange (.ase) and
// Photoshop swatches (.aco), and any text with #rrggbb colors in it. Images are read by the view (colorsOfImage).
export interface ParsedPalette {
  name: string;
  colors: string[];
}

const maxColors = 1024;
const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
export const rgbHex = (r: number, g: number, b: number) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
const unique = (colors: string[]) => [...new Set(colors.map((c) => c.toLowerCase()))].slice(0, maxColors);
const baseName = (fileName: string) => fileName.replace(/\.[^.]+$/, "") || "Palette";

export function parsePalette(fileName: string, bytes: Uint8Array): ParsedPalette {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (ext === "ase" || (bytes[0] === 0x41 && bytes[1] === 0x53 && bytes[2] === 0x45 && bytes[3] === 0x46)) return parseAse(fileName, bytes);
  if (ext === "aco") return { name: baseName(fileName), colors: parseAco(bytes) };
  const text = new TextDecoder().decode(bytes);
  const parsed = parsePaletteText(text, ext);
  return { name: parsed.name || baseName(fileName), colors: parsed.colors };
}

export function parsePaletteText(text: string, ext = ""): ParsedPalette {
  const lines = text.split(/\r?\n/);
  if (/^GIMP Palette/i.test(lines[0] ?? "")) {
    let name = "";
    const colors: string[] = [];
    for (const line of lines.slice(1)) {
      const named = /^Name:\s*(.+)$/i.exec(line);
      if (named) name = named[1].trim();
      const m = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/.exec(line);
      if (m) colors.push(rgbHex(+m[1], +m[2], +m[3]));
    }
    return { name, colors: unique(colors) };
  }
  if (/^JASC-PAL/i.test(lines[0] ?? "")) {
    const colors = lines.slice(3).map((l) => /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/.exec(l)).filter((m) => !!m).map((m) => rgbHex(+m![1], +m![2], +m![3]));
    return { name: "", colors: unique(colors) };
  }
  // paint.net: AARRGGBB per line, ; comments. Hex lists: RRGGBB per line.
  const colors: string[] = [];
  for (const raw of lines) {
    const line = raw.replace(/;.*/, "").trim();
    if (!line) continue;
    const whole = /^#?([0-9a-f]{8}|[0-9a-f]{6})$/i.exec(line);
    if (whole) colors.push(`#${whole[1].slice(-6)}`);
    else for (const m of line.matchAll(/#([0-9a-f]{6})\b/gi)) colors.push(`#${m[1]}`);
  }
  if (colors.length === 0 && ext !== "hex")
    for (const m of text.matchAll(/rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/gi)) colors.push(rgbHex(+m[1], +m[2], +m[3]));
  return { name: "", colors: unique(colors) };
}

function parseAse(fileName: string, bytes: Uint8Array): ParsedPalette {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== 0x41534546) throw new Error("This isn't an Adobe swatch exchange file.");
  const blocks = view.getUint32(8);
  let at = 12;
  let group = "";
  const colors: string[] = [];
  for (let b = 0; b < blocks && at + 6 <= bytes.length; b++) {
    const type = view.getUint16(at);
    const length = view.getUint32(at + 2);
    const start = at + 6;
    at = start + length;
    if (type !== 0x0001 && type !== 0xc001) continue;
    const chars = view.getUint16(start);
    let p = start + 2;
    const name = Array.from({ length: Math.max(0, chars - 1) }, (_, i) => String.fromCharCode(view.getUint16(p + i * 2))).join("");
    p += chars * 2;
    if (type === 0xc001) {
      group ||= name;
      continue;
    }
    const model = String.fromCharCode(...bytes.subarray(p, p + 4));
    p += 4;
    const f = (i: number) => view.getFloat32(p + i * 4);
    if (model === "RGB ") colors.push(rgbHex(f(0) * 255, f(1) * 255, f(2) * 255));
    else if (model === "Gray") colors.push(rgbHex(f(0) * 255, f(0) * 255, f(0) * 255));
    else if (model === "CMYK") {
      const [c, m, y, k] = [f(0), f(1), f(2), f(3)];
      colors.push(rgbHex(255 * (1 - c) * (1 - k), 255 * (1 - m) * (1 - k), 255 * (1 - y) * (1 - k)));
    } else if (model === "LAB ") colors.push(labHex(f(0) * 100, f(1), f(2)));
  }
  return { name: group || baseName(fileName), colors: unique(colors) };
}

function labHex(l: number, a: number, b: number): string {
  const fy = (l + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inv = (t: number) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const [x, y, z] = [inv(fx) * 0.95047, inv(fy), inv(fz) * 1.08883];
  const lin = [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z];
  const [r, g, bl] = lin.map((c) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  return rgbHex(r, g, bl);
}

function parseAco(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(2);
  const colors: string[] = [];
  for (let i = 0; i < count && 4 + i * 10 + 10 <= bytes.length; i++) {
    const at = 4 + i * 10;
    const space = view.getUint16(at);
    const w = view.getUint16(at + 2) / 257;
    const x = view.getUint16(at + 4) / 257;
    const y = view.getUint16(at + 6) / 257;
    if (space === 0) colors.push(rgbHex(w, x, y));
    else if (space === 8) {
      const gray = 255 - (view.getUint16(at + 2) / 10000) * 255;
      colors.push(rgbHex(gray, gray, gray));
    }
  }
  return unique(colors);
}

export const toGpl = (p: { name: string; colors: string[] }) =>
  `GIMP Palette\nName: ${p.name}\nColumns: 8\n#\n${p.colors.map((c) => {
    const n = parseInt(c.slice(1), 16);
    return `${(n >> 16) & 255}\t${(n >> 8) & 255}\t${n & 255}\t${c}`;
  }).join("\n")}\n`;

export const toHexList = (p: { colors: string[] }) => `${p.colors.map((c) => c.slice(1)).join("\n")}\n`;

// The distinct colors of an image's opaque pixels, most used first; null when it has more than `max`.
export function colorsOfPixels(data: Uint8ClampedArray, max = 256): string[] | null {
  const counts = new Map<number, number>();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (counts.size > max) return null;
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([key]) => `#${key.toString(16).padStart(6, "0")}`);
}

export const builtInPalettes: ParsedPalette[] = [
  { name: "Grayscale", colors: ["#000000", "#242424", "#494949", "#6d6d6d", "#929292", "#b6b6b6", "#dbdbdb", "#ffffff"] },
  { name: "Four greens", colors: ["#0f380f", "#306230", "#8bac0f", "#9bbc0f"] },
  { name: "PICO-8", colors: ["#000000", "#1d2b53", "#7e2553", "#008751", "#ab5236", "#5f574f", "#c2c3c7", "#fff1e8", "#ff004d", "#ffa300", "#ffec27", "#00e436", "#29adff", "#83769c", "#ff77a8", "#ffccaa"] },
  { name: "CGA", colors: ["#000000", "#0000aa", "#00aa00", "#00aaaa", "#aa0000", "#aa00aa", "#aa5500", "#aaaaaa", "#555555", "#5555ff", "#55ff55", "#55ffff", "#ff5555", "#ff55ff", "#ffff55", "#ffffff"] },
];

interface Swatch { r: number; g: number; b: number; count: number }

function average(colors: Swatch[]): Swatch {
  let r = 0, g = 0, b = 0, count = 0;
  for (const c of colors) {
    r += c.r * c.count;
    g += c.g * c.count;
    b += c.b * c.count;
    count += c.count;
  }
  return { r: r / count, g: g / count, b: b / count, count };
}

function colorGroup(colors: Swatch[]) {
  const mean = average(colors);
  let axis: "r" | "g" | "b" = "r", variance = 0;
  for (const channel of ["r", "g", "b"] as const) {
    let sum = 0;
    for (const c of colors) sum += (c[channel] - mean[channel]) ** 2 * c.count;
    if (sum > variance) {
      axis = channel;
      variance = sum;
    }
  }
  return { colors, mean, axis, variance };
}

export function extractPalette(data: Uint8ClampedArray, requested = 256) {
  const limit = Math.max(1, Math.min(256, Math.round(requested)));
  const histogram = new Map<number, Swatch>();
  // Bound memory for photographs, keeping the actual mean of each bin.
  for (const mask of [255, 248, 252]) {
    histogram.clear();
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const key = ((r & mask) << 16) | ((g & mask) << 8) | (b & mask);
      const c = histogram.get(key);
      if (c) {
        c.count++;
        if (mask !== 255) {
          c.r += (r - c.r) / c.count;
          c.g += (g - c.g) / c.count;
          c.b += (b - c.b) / c.count;
        }
      } else histogram.set(key, { r, g, b, count: 1 });
      if (mask === 255 && histogram.size > 65536) break;
    }
    if (mask === 255 ? histogram.size <= 65536 : histogram.size >= limit) break;
  }
  if (!histogram.size) return [];
  const groups = [colorGroup([...histogram.values()])];
  while (groups.length < Math.min(histogram.size, limit * 2)) {
    let best = 0;
    for (let i = 1; i < groups.length; i++) if (groups[i].variance > groups[best].variance) best = i;
    const { colors, mean, axis } = groups[best];
    const low: Swatch[] = [], high: Swatch[] = [];
    for (const c of colors) (c[axis] < mean[axis] ? low : high).push(c);
    if (!low.length || !high.length) break;
    groups[best] = colorGroup(low);
    groups.push(colorGroup(high));
  }
  const palette = groups.map((g) => g.mean);
  while (palette.length > limit) {
    let distance = Infinity, first = 0, second = 1;
    for (let i = 0; i < palette.length; i++) for (let j = i + 1; j < palette.length; j++) {
      const a = palette[i], b = palette[j];
      const d = 2 * (a.r - b.r) ** 2 + 4 * (a.g - b.g) ** 2 + 3 * (a.b - b.b) ** 2;
      if (d < distance) {
        distance = d;
        first = i;
        second = j;
      }
    }
    palette[first] = average([palette[first], palette[second]]);
    palette.splice(second, 1);
  }
  return palette.sort((a, b) => b.count - a.count).map((c) => rgbHex(c.r, c.g, c.b));
}
