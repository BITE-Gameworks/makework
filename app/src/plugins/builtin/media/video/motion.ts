interface Point { x: number; y: number }
interface Size { w: number; h: number }
export interface GrayFrame { width: number; height: number; data: Uint8Array | Uint8ClampedArray }
export interface PatchFind extends Point { score: number }
export interface Tracker { next(frame: GrayFrame): PatchFind }
export interface Motion { dx: number; dy: number; angle: number; scale: number }

export function grayOf(rgba: Uint8ClampedArray, width: number, height: number): GrayFrame {
  const data = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < data.length; i++, j += 4) {
    data[i] = (77 * rgba[j]! + 150 * rgba[j + 1]! + 29 * rgba[j + 2]! + 128) >> 8;
  }
  return { width, height, data };
}

function clamp(value: number, max: number) {
  return Math.max(0, Math.min(value, max));
}

export function patchAt(frame: GrayFrame, center: Point, size: Size): GrayFrame {
  const width = clamp(Math.round(size.w), frame.width);
  const height = clamp(Math.round(size.h), frame.height);
  const x = clamp(Math.round(center.x - width / 2), frame.width - width);
  const y = clamp(Math.round(center.y - height / 2), frame.height - height);
  const data = new Uint8Array(width * height);
  for (let row = 0; row < height; row++) {
    const start = (y + row) * frame.width + x;
    data.set(frame.data.subarray(start, start + width), row * width);
  }
  return { width, height, data };
}

function peak(left: number, middle: number, right: number) {
  const curvature = 2 * middle - left - right;
  return curvature > 0 ? (right - left) / (2 * curvature) : 0;
}

export function findPatch(patch: GrayFrame, frame: GrayFrame, near: Point, reach: number): PatchFind {
  const { width, height, data } = patch;
  const xmax = frame.width - width, ymax = frame.height - height;
  if (xmax < 0 || ymax < 0 || !width || !height) return { ...near, score: 0 };
  let bx = clamp(Math.round(near.x - width / 2), xmax);
  let by = clamp(Math.round(near.y - height / 2), ymax);
  const radius = Math.max(0, Math.round(reach));
  const x0 = Math.max(0, bx - radius), x1 = Math.min(xmax, bx + radius);
  const y0 = Math.max(0, by - radius), y1 = Math.min(ymax, by + radius);

  function correlation(x: number, y: number, step: number) {
    let a = 0, b = 0, aa = 0, bb = 0, ab = 0, n = 0;
    for (let j = 0; j < height; j += step) {
      let k = (y + j) * frame.width + x;
      for (let i = 0; i < width; i += step, k += step) {
        const p = data[j * width + i]!, q = frame.data[k]!;
        a += p;
        b += q;
        aa += p * p;
        bb += q * q;
        ab += p * q;
        n++;
      }
    }
    const norm = (n * aa - a * a) * (n * bb - b * b);
    return norm > 0 ? (n * ab - a * b) / Math.sqrt(norm) : 0;
  }

  let score = 0;
  const stride = Math.max(1, Math.floor(Math.sqrt(width * height / 48)));
  for (let step = stride; ; step = 1) {
    const r = step === stride ? radius : 2;
    const cx = bx, cy = by;
    score = correlation(cx, cy, step);
    for (let y = Math.max(y0, cy - r); y <= Math.min(y1, cy + r); y++) {
      for (let x = Math.max(x0, cx - r); x <= Math.min(x1, cx + r); x++) {
        const value = correlation(x, y, step);
        if (value > score) {
          score = value;
          bx = x;
          by = y;
        }
      }
    }
    if (step === 1) break;
  }
  const dx = bx > x0 && bx < x1 ? peak(correlation(bx - 1, by, 1), score, correlation(bx + 1, by, 1)) : 0;
  const dy = by > y0 && by < y1 ? peak(correlation(bx, by - 1, 1), score, correlation(bx, by + 1, 1)) : 0;
  return { x: bx + width / 2 + dx, y: by + height / 2 + dy, score: clamp(score, 1) };
}

export function createTracker(first: GrayFrame, center: Point, size: Size): Tracker {
  const patch = patchAt(first, center, size);
  let x = center.x, y = center.y, dx = 0, dy = 0;
  const reach = Math.max(12, Math.max(patch.width, patch.height) * 0.75);
  return {
    next(frame) {
      const match = findPatch(patch, frame, { x: x + dx, y: y + dy }, reach);
      if (match.score < 0.6) {
        dx = dy = 0;
        return { x, y, score: match.score };
      }
      dx = match.x - x;
      dy = match.y - y;
      x = match.x;
      y = match.y;
      if (match.score > 0.85) {
        const fresh = patchAt(frame, match, size);
        for (let i = 0; i < patch.data.length; i++) {
          patch.data[i] = Math.round(0.95 * patch.data[i]! + 0.05 * fresh.data[i]!);
        }
      }
      return match;
    },
  };
}

const identity = (): Motion => ({ dx: 0, dy: 0, angle: 0, scale: 1 });

export function motionBetween(from: GrayFrame, to: GrayFrame): Motion {
  const { width, height } = from;
  const side = Math.min(16, 2 * Math.floor(Math.min(width, height) / 10));
  if (side < 8) return identity();
  const points = new Float64Array(4 * 48);
  let count = 0;
  for (let j = 0; j < 6; j++) {
    for (let i = 0; i < 8; i++) {
      const x = Math.round((i + 1) * width / 9), y = Math.round((j + 1) * height / 7);
      const patch = patchAt(from, { x, y }, { w: side, h: side });
      let sum = 0, squares = 0;
      for (const v of patch.data) {
        sum += v;
        squares += v * v;
      }
      const n = side * side;
      if (squares / n - (sum / n) ** 2 < 16) continue;
      const match = findPatch(patch, to, { x, y }, 18);
      if (match.score < 0.48) continue;
      points[count++] = x - width / 2;
      points[count++] = y - height / 2;
      points[count++] = match.x - x;
      points[count++] = match.y - y;
    }
  }

  let a = 0, b = 0, dx = 0, dy = 0;
  const errors = new Float64Array(count / 4);
  let limit = Infinity;
  for (let pass = 0; pass < 4; pass++) {
    let sx = 0, sy = 0, su = 0, sv = 0, dot = 0, cross = 0, energy = 0, n = 0;
    for (let i = 0; i < count; i += 4) {
      const x = points[i]!, y = points[i + 1]!, u = points[i + 2]!, v = points[i + 3]!;
      if (errors[i / 4]! > limit) continue;
      sx += x;
      sy += y;
      su += u;
      sv += v;
      energy += x * x + y * y;
      dot += x * u + y * v;
      cross += x * v - y * u;
      n++;
    }
    if (n < 4) return identity();
    energy -= (sx * sx + sy * sy) / n;
    if (energy <= 0) return identity();
    a = (dot - (sx * su + sy * sv) / n) / energy;
    b = (cross - (sx * sv - sy * su) / n) / energy;
    dx = (su - a * sx + b * sy) / n;
    dy = (sv - b * sx - a * sy) / n;
    for (let i = 0; i < count; i += 4) {
      const x = points[i]!, y = points[i + 1]!;
      errors[i / 4] = Math.hypot(dx + a * x - b * y - points[i + 2]!, dy + b * x + a * y - points[i + 3]!);
    }
    limit = Math.max(0.65, 2.5 * errors.slice().sort()[Math.floor(count / 8)]!);
  }
  return { dx, dy, angle: Math.atan2(b, 1 + a), scale: Math.hypot(1 + a, b) };
}

export function steadied(motions: readonly Motion[], smoothness: number, size: { width: number; height: number }): {
  corrections: Motion[]; zoom: number;
} {
  const path = [identity()];
  for (const m of motions) {
    const p = path[path.length - 1]!;
    const c = m.scale * Math.cos(m.angle), s = m.scale * Math.sin(m.angle);
    path.push({
      dx: m.dx + c * p.dx - s * p.dy, dy: m.dy + s * p.dx + c * p.dy,
      angle: p.angle + m.angle, scale: p.scale * m.scale,
    });
  }
  const radius = Math.max(0, Math.round(smoothness));
  const weights = Float64Array.from({ length: Math.min(radius + 1, path.length) },
    (_, i) => Math.exp(-2 * (i / (radius || 1)) ** 2));
  let zoom = 1;
  const corrections = path.map((p, i) => {
    let x = 0, y = 0, rotation = 0, logScale = 0, total = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(path.length - 1, i + radius); j++) {
      const w = weights[Math.abs(j - i)]!, q = path[j]!;
      x += w * q.dx;
      y += w * q.dy;
      rotation += w * (q.angle - p.angle);
      logScale += w * Math.log(q.scale / p.scale);
      total += w;
    }
    const angle = rotation / total, scale = Math.exp(logScale / total);
    const c = Math.cos(angle), s = Math.sin(angle);
    const dx = x / total - scale * (c * p.dx - s * p.dy);
    const dy = y / total - scale * (s * p.dx + c * p.dy);
    // The inverse-rotated crop must fit inside the translated picture.
    const { width, height } = size;
    const roomX = scale * width - 2 * Math.abs(c * dx + s * dy);
    const roomY = scale * height - 2 * Math.abs(c * dy - s * dx);
    zoom = Math.max(zoom, (Math.abs(c) * width + Math.abs(s) * height) / Math.max(0, roomX),
      (Math.abs(s) * width + Math.abs(c) * height) / Math.max(0, roomY));
    return { dx, dy, angle, scale };
  });
  return { corrections, zoom: Math.min(1.5, zoom) };
}
