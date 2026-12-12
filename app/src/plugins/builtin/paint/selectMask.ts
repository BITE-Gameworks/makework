// Selections as pixels: a byte per pixel, 1 inside. For selecting by color, growing, shrinking and joining selections.
type Point = { x: number; y: number };

const steps = [[1, 0], [0, 1], [-1, 0], [0, -1]] as const;

// The outline of a mask along the pixels' edges, clockwise around what is inside and the other way around holes.
export function traceMask(mask: Uint8Array, w: number, h: number): Point[][] {
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && mask[y * w + x] !== 0;
  // For each corner between pixels, the edges leaving it (a bit per direction in `steps`).
  const span = w + 1;
  const edges = new Uint8Array(span * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[y * w + x]) continue;
    if (!inside(x, y - 1)) edges[y * span + x]! |= 1;
    if (!inside(x + 1, y)) edges[y * span + x + 1]! |= 2;
    if (!inside(x, y + 1)) edges[(y + 1) * span + x + 1]! |= 4;
    if (!inside(x - 1, y)) edges[(y + 1) * span + x]! |= 8;
  }
  const loops: Point[][] = [];
  for (let start = 0; start < edges.length; start++) {
    while (edges[start]) {
      const loop: Point[] = [];
      let at = start;
      let direction = -1;
      do {
        // Right turns first, so pixels touching only at a corner get outlines of their own.
        const order = direction < 0 ? [0, 1, 2, 3] : [direction + 1, direction, direction + 3].map((d) => d % 4);
        const next = order.find((d) => edges[at]! & (1 << d));
        if (next === undefined) break;
        if (next !== direction) loop.push({ x: at % span, y: Math.floor(at / span) });
        edges[at]! &= ~(1 << next);
        at += steps[next]![0] + steps[next]![1] * span;
        direction = next;
      } while (at !== start);
      if (loop.length > 2) loops.push(loop);
    }
  }
  return loops;
}

const far = 1e12;

// Each pixel's squared distance to the nearest one where `mask` is `value` (Felzenszwalb and Huttenlocher).
export function distances(mask: Uint8Array, w: number, h: number, value: 0 | 1): Float64Array {
  const out = Float64Array.from(mask, (m) => ((m !== 0) === (value === 1) ? 0 : far));
  const longest = Math.max(w, h);
  const line = new Float64Array(longest);
  const at = new Int32Array(longest);
  const from = new Float64Array(longest + 1);
  const pass = (start: number, step: number, n: number) => {
    for (let i = 0; i < n; i++) line[i] = out[start + i * step]!;
    let k = 0;
    at[0] = 0;
    from[0] = -Infinity;
    from[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s: number;
      for (;;) {
        const v = at[k]!;
        s = (line[q]! + q * q - line[v]! - v * v) / (2 * q - 2 * v);
        if (s > from[k]!) break;
        k--;
      }
      at[++k] = q;
      from[k] = s;
      from[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (from[k + 1]! < q) k++;
      out[start + q * step] = (q - at[k]!) ** 2 + line[at[k]!]!;
    }
  };
  for (let x = 0; x < w; x++) pass(x, w, h);
  for (let y = 0; y < h; y++) pass(y * w, 1, w);
  return out;
}

// The mask `by` pixels larger all around, or smaller when below 0. The picture's edges don't shrink it.
export function growMask(mask: Uint8Array, w: number, h: number, by: number): Uint8Array {
  const d = distances(mask, w, h, by > 0 ? 1 : 0);
  const reach = by * by;
  return Uint8Array.from(mask, (m, i) => (by > 0 ? Number(d[i]! <= reach) : Number(m !== 0 && d[i]! > reach)));
}
