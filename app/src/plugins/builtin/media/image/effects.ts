import { gradeEffects } from "./gradeEffects";
import { anisotropicKuwahara } from "./kuwahara";
import type { ImageEffect, EffectValues } from "../../../types";
import { choice, clamp, number, random, seamless } from "./effectTools";
import { artisticEffects } from "./artisticEffects";
import { distortionEffects } from "./distortionEffects";
import { lightingEffects } from "./lightingEffects";
import { textureEffects } from "./textureEffects";
import { pixelEffects } from "./pixelEffects";

function voronoi(values: EffectValues) {
  const seed = Number(values.seed ?? 0), jitter = Number(values.jitter ?? 100) / 100;
  const metric = values.metric ?? "Euclidean", mode = values.mode ?? "F1";
  const distance = (x: number, y: number) => {
    if (metric === "Manhattan") return Math.abs(x) + Math.abs(y);
    if (metric === "Chebyshev") return Math.max(Math.abs(x), Math.abs(y));
    return x * x + y * y;
  };
  return (x: number, y: number) => {
    let first = Infinity, second = Infinity, cell = 0;
    const cx = Math.floor(x), cy = Math.floor(y);
    for (let j = cy - 2; j <= cy + 2; j++) for (let i = cx - 2; i <= cx + 2; i++) {
      const dx = x - i - 0.5 - jitter * (random(i + seed, j) - 0.5);
      const dy = y - j - 0.5 - jitter * (random(i + 19, j + 31 + seed) - 0.5);
      const d = distance(dx, dy);
      if (d < first) {
        second = first;
        first = d;
        cell = random(i - seed, j + 7);
      } else if (d < second) second = d;
    }
    if (metric === "Euclidean") {
      first = Math.sqrt(first);
      second = Math.sqrt(second);
    }
    if (mode === "Cell value") return cell;
    if (mode === "F2") return second;
    if (mode === "F2 - F1") return second - first;
    return first;
  };
}

function simplex(x: number, y: number) {
  const skew = (x + y) * (Math.sqrt(3) - 1) / 2;
  const i = Math.floor(x + skew), j = Math.floor(y + skew);
  const g = (3 - Math.sqrt(3)) / 6;
  const corner = (u: number, v: number) => {
    const dx = x - u + (u + v) * g, dy = y - v + (u + v) * g;
    const angle = random(u, v) * 2 * Math.PI;
    return Math.max(0, 0.5 - dx * dx - dy * dy) ** 4 * (dx * Math.cos(angle) + dy * Math.sin(angle));
  };
  return 0.5 + 45 * (corner(i, j) + (x - i > y - j ? corner(i + 1, j) : corner(i, j + 1)) + corner(i + 1, j + 1));
}

function noise(label: string, cells: boolean): ImageEffect {
  function* render({ data, width, height }: ImageData, amount: number, values: EffectValues = {}) {
    const scale = Number(values.scale ?? (2 + amount * 126));
    const sample = cells ? voronoi(values) : simplex;
    const ox = Number(values.offsetX ?? 0), oy = Number(values.offsetY ?? 0);
    const warp = Number(values.warp ?? 0) / 100;
    const octaves = Number(values.octaves ?? 1), persistence = Number(values.persistence ?? 50) / 100;
    const lacunarity = Number(values.lacunarity ?? 2);
    const field = (x: number, y: number) => {
      let u = (x + ox) / scale, v = (y + oy) / scale;
      if (warp) {
        const dx = simplex(u, v) - 0.5, dy = simplex(u+31, v-17) - 0.5;
        u += dx * warp;
        v += dy * warp;
      }
      let weight = 1, sum = 0, total = 0;
      for (let i = 0; i < octaves; i++) {
        const n = sample(u, v);
        sum += weight * (values.fractal === "Ridged" ? 1 - Math.abs(n*2-1) : n);
        total += weight;
        weight *= persistence;
        u *= lacunarity;
        v *= lacunarity;
      }
      return sum / total;
    };
    const low = parseInt(String(values.low ?? "#000000").slice(1), 16);
    const high = parseInt(String(values.high ?? "#ffffff").slice(1), 16);
    const contrast = Number(values.contrast ?? 100) / 100;
    let start = performance.now();
    for (let y = 0, k = 0; y < height; y++) {
      if (performance.now() - start > 12) {
        yield y / height;
        start = performance.now();
      }
      for (let x = 0; x < width; x++, k += 4) {
        let value = field(x,y);
        if (values.seamless === "On") {
          const w = Math.max(1,width-1), h = Math.max(1,height-1);
          const a = (1-Math.cos(Math.PI*x/w))/2, b = (1-Math.cos(Math.PI*y/h))/2;
          value = (value*(1-a)+field(x-w,y)*a)*(1-b) + (field(x,y-h)*(1-a)+field(x-w,y-h)*a)*b;
        }
        const t = clamp((value - 0.5) * contrast + 0.5);
        for (let c = 0; c < 3; c++) {
          const shift = 16 - 8 * c;
          data[k + c] = ((low >> shift) & 255) * (1 - t) + ((high >> shift) & 255) * t;
        }
        data[k + 3] = 255;
      }
    }
  }
  return {
    label, category: "Noise",
    presets: cells ? undefined : [
      { label: "Clouds", values: { octaves: 5, scale: 96, low: "#568ecd", high: "#ffffff", contrast: 160 } },
      { label: "Seamless terrain", values: { octaves: 6, fractal: "Ridged", warp: 55, seamless: "On", scale: 128 } },
    ],
    parameters: [
      ...(cells ? [
        choice("mode", "Output", ["F1", "F2", "F2 - F1", "Cell value"]),
        choice("metric", "Distance", ["Euclidean", "Manhattan", "Chebyshev"]),
        number("jitter", "Random offset", 0, 100, 100, "%"), number("seed", "Seed", 0, 9999, 0),
      ] : [
        choice("fractal", "Fractal", ["Standard", "Ridged"]), number("octaves", "Octaves", 1, 8, 1),
        number("persistence", "Persistence", 1, 100, 50, "%"), number("lacunarity", "Lacunarity", 1, 4, 2, "", 0.1),
      ]),
      number("warp", "Domain warp", 0, 300, 0, "%"), seamless,
      number("scale", "Scale", 2, 512, 65, "px"), number("contrast", "Contrast", 1, 400, 100, "%"),
      number("offsetX", "Offset X", -1024, 1024, 0, "px"), number("offsetY", "Offset Y", -1024, 1024, 0, "px"),
      { type: "color", key: "low", label: "Low color", default: "#000000" },
      { type: "color", key: "high", label: "High color", default: "#ffffff" },
    ],
    previewSteps: render,
    apply(image, amount, values) {
      const steps = render(image, amount, values);
      while (!steps.next().done) continue;
    },
  };
}

function blur(label: string, gaussian: boolean): ImageEffect {
  return { label, category: "Blur",
    parameters: [number("radius", "Radius", 1, 40, 5, "px"), choice("axis", "Direction", ["Both", "Horizontal", "Vertical"])],
    apply({ data, width, height }, amount, values) {
    const radius = Number(values?.radius ?? Math.ceil(amount * 10));
    const weights = Array.from({ length: radius * 2 + 1 }, (_, i) =>
      gaussian ? Math.exp(-3 * ((i - radius) / radius) ** 2) : 1);
    const total = weights.reduce((a, b) => a + b);
    const temp = new Uint8ClampedArray(data.length);
    for (const horizontal of [true, false]) {
      if (horizontal && values?.axis === "Vertical") { temp.set(data); continue; }
      if (!horizontal && values?.axis === "Horizontal") { data.set(temp); break; }
      const src = horizontal ? data : temp, dst = horizontal ? temp : data;
      const size = horizontal ? width : height, stride = horizontal ? 4 : width * 4;
      for (let k = 0; k < data.length; k += 4) {
        const pos = horizontal ? k / 4 % width : Math.floor(k / stride);
        let r = 0, g = 0, b = 0, a = 0;
        for (let d = -radius; d <= radius; d++) {
          const p = k + (Math.min(size - 1, Math.max(0, pos + d)) - pos) * stride;
          const w = weights[d + radius] * src[p + 3];
          a += w;
          r += src[p] * w;
          g += src[p + 1] * w;
          b += src[p + 2] * w;
        }
        dst[k] = r / a;
        dst[k + 1] = g / a;
        dst[k + 2] = b / a;
        dst[k + 3] = a / total;
      }
    }
  } };
}

function surface(label: string, mode: "normal" | "emboss" | "relief"): ImageEffect {
  return { label, category: mode === "normal" ? "Utility" : "Edge",
    parameters: [number("strength", "Strength", 1, 200, 50, "%"), number("step", "Sample distance", 1, 16, 1, "px"),
      ...(mode === "normal" ? [choice("output", "Output", ["Normal map", "Lit height", "Light normal map"]),
        number("angle", "Light angle", 0, 360, 225, "°"), number("elevation", "Elevation", 0, 90, 45, "°")] : [])],
    apply({ data, width, height }, amount, values) {
    amount = Number(values?.strength ?? amount * 100) / 100;
    const src = data.slice();
    const angle = Number(values?.angle ?? 225)*Math.PI/180, elevation = Number(values?.elevation ?? 45)*Math.PI/180;
    const depth = (k: number) => (src[k] + 2 * src[k + 1] + src[k + 2]) / 4;
    const step = Number(values?.step ?? 1);
    for (let y = 0, k = 0; y < height; y++) for (let x = 0; x < width; x++, k += 4) {
      const dx = depth(k - 4 * Math.min(step, x)) - depth(k + 4 * Math.min(step, width - 1 - x));
      const dy = depth(k - 4 * width * Math.min(step, y)) - depth(k + 4 * width * Math.min(step, height - 1 - y));
      if (mode === "normal") {
        const z = 32 / amount, scale = 127.5 / Math.hypot(dx, dy, z);
        if (values?.output === "Lit height" || values?.output === "Light normal map") {
          const normal = values.output === "Light normal map";
          const a = normal ? src[k]-127.5 : dx, b = normal ? src[k+1]-127.5 : -dy, c = normal ? src[k+2]-127.5 : z;
          const light = ((a*Math.cos(angle)-b*Math.sin(angle))*Math.cos(elevation)+c*Math.sin(elevation))/Math.hypot(a,b,c);
          data[k] = data[k+1] = data[k+2] = 255*clamp(light);
          continue;
        }
        data[k] = 127.5 + dx * scale;
        data[k + 1] = 127.5 - dy * scale;
        data[k + 2] = 127.5 + z * scale;
      } else {
        for (let c = k; c < k + 3; c++) data[c] = (mode === "emboss" ? 128 : src[c]) + (dx + dy) * amount;
      }
    }
  } };
}

const bevel: ImageEffect = {
  label: "Bevel", category: "Edge",
  parameters: [
    number("strength", "Strength", 1, 200, 100, "%"), number("step", "Width", 1, 32, 5, "px"),
    number("angle", "Light angle", 0, 359, 225, "°"), choice("source", "Height", ["Auto", "Alpha", "Luminance"]),
  ],
  apply({ data, width, height }, amount, values) {
    const radius = Number(values?.step ?? 5);
    const strength = Number(values?.strength ?? amount * 200) / 100;
    const angle = Number(values?.angle ?? 225) * Math.PI / 180;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const src = data.slice();
    const alpha = values?.source === "Alpha" || (values?.source !== "Luminance" && src.some((v, i) => i % 4 === 3 && v < 255));
    const heightAt = (x: number, y: number) => {
      if (x < 0 || x >= width || y < 0 || y >= height) return 0;
      const p = (y * width + x) * 4;
      return src[p + 3] / 255 * (alpha ? 1 : 0.25 + 0.75 * (src[p] + 2 * src[p + 1] + src[p + 2]) / 1020);
    };
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p += 4) {
      if (!src[p + 3]) continue;
      let slope = 0;
      for (let d = 1; d <= radius; d++) {
        slope += dx * (heightAt(x - d, y) - heightAt(x + d, y)) + dy * (heightAt(x, y - d) - heightAt(x, y + d));
      }
      const light = Math.max(-1, Math.min(1, slope * strength / radius));
      for (let c = p; c < p + 3; c++) data[c] += (light > 0 ? 255 - src[c] : src[c]) * light;
    }
  },
};

function smooth(kuwahara: boolean): ImageEffect {
  return { label: kuwahara ? "Kuwahara" : "Denoise", category: kuwahara ? "Style" : "Noise",
    parameters: [number("radius", "Radius", 1, 8, kuwahara ? 2 : 1, "px"),
      number("strength", kuwahara ? "Blend" : "Threshold", 1, 100, kuwahara ? 100 : 50, "%")],
    apply({ data, width, height }, amount, values) {
    const src = data.slice(), radius = Number(values?.radius ?? (kuwahara ? Math.ceil(amount * 4) : 1));
    const strength = Number(values?.strength ?? (kuwahara ? 100 : amount * 100)) / 100;
    for (let y = 0, k = 0; y < height; y++) for (let x = 0; x < width; x++, k += 4) {
      let best = Infinity;
      for (let q = 0; q < (kuwahara ? 4 : 1); q++) {
        let r = 0, g = 0, b = 0, squares = 0, n = 0;
        const top = kuwahara && (q & 2) ? y : y - radius;
        const left = kuwahara && (q & 1) ? x : x - radius;
        const span = kuwahara ? radius : radius * 2;
        for (let j = Math.max(0, top); j <= Math.min(height - 1, top + span); j++) {
          for (let i = Math.max(0, left); i <= Math.min(width - 1, left + span); i++) {
            const p = 4 * (j * width + i);
            if (!src[p + 3]) continue;
            if (!kuwahara && Math.abs(src[p] - src[k]) + Math.abs(src[p + 1] - src[k + 1]) + Math.abs(src[p + 2] - src[k + 2]) > strength * 384) continue;
            r += src[p];
            g += src[p + 1];
            b += src[p + 2];
            squares += src[p] ** 2 + src[p + 1] ** 2 + src[p + 2] ** 2;
            n++;
          }
        }
        const variance = squares / n - (r * r + g * g + b * b) / (n * n);
        if (variance < best) {
          best = variance;
          const mix = kuwahara ? strength : 1;
          data[k] = src[k] + (r / n - src[k]) * mix;
          data[k + 1] = src[k + 1] + (g / n - src[k + 1]) * mix;
          data[k + 2] = src[k + 2] + (b / n - src[k + 2]) * mix;
        }
      }
    }
  } };
}

export const effects: ImageEffect[] = [
  ...gradeEffects, ...pixelEffects, ...textureEffects, ...lightingEffects, ...artisticEffects, ...distortionEffects,
  noise("Voronoi noise", true), noise("Simplex noise", false), smooth(false),
  blur("Gaussian blur", true), blur("Box blur", false),
  surface("Emboss", "emboss"), surface("Relief", "relief"), bevel,
  { label: "Glitch", category: "Style",
    presets: [{ label: "Chromatic aberration", values: { shift: 0, radial: 6 } },
      { label: "RGB split", values: { shift: 0, red: -5, blue: 5 } }],
    parameters: [number("shift", "Displacement", 0, 100, 50, "%"),
      number("red", "Red shift", -100, 100, 0, "px"), number("green", "Green shift", -100, 100, 0, "px"),
      number("blue", "Blue shift", -100, 100, 0, "px"), number("radial", "Radial separation", -100, 100, 0, "px"), number("band", "Band height", 1, 128, 8, "px"), number("seed", "Seed", 0, 9999, 1)],
    apply({ data, width, height }, amount, values) {
    amount = Number(values?.shift ?? amount * 100) / 100;
    const src = data.slice();
    for (let y = 0; y < height; y++) {
      const shift = Math.round((random(Number(values?.seed ?? 1), Math.floor(y / Number(values?.band ?? 8))) - 0.5) * amount * width / 3);
      for (let x = 0; x < width; x++) {
        const k = 4 * (y * width + x);
        const radial = Number(values?.radial ?? 0);
        for (let c = 0; c < 3; c++) {
          const offset = Number(values?.[c === 0 ? "red" : c === 1 ? "green" : "blue"] ?? 0);
          const u = x + offset + (1-c)*(shift + Math.round(radial * (2*x+1-width) / width));
          const v = y + (1-c)*Math.round(radial * (2*y+1-height) / height);
          data[k+c] = src[4 * (clamp(v,height-1) * width + ((u%width)+width)%width) + c];
        }
      }
    }
  } }, smooth(true), anisotropicKuwahara, surface("Depth to normal map", "normal"),
];

export function pasteAlpha(data: Uint8ClampedArray, mask: Uint8ClampedArray) {
  for (let i = 0; i < data.length; i += 4)
    data[i + 3] = (mask[i] + 2 * mask[i + 1] + mask[i + 2]) * mask[i + 3] / 1020;
}
