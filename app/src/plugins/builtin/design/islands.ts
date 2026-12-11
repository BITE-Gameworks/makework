// Islands: the separate opaque areas of a transparent picture, such as the head, arms and legs of a character sheet
// laid out apart, so each can become its own layer.

// Pixels more transparent than this are empty.
export const solidAlpha = 8;

export interface Islands {
  labels: Int32Array;   // each pixel's island, -1 where empty
  count: number;
}

// Labels a w x h RGBA picture's islands (touching at edges or corners). Specks smaller than `minShare` of the
// largest island join the island whose middle is nearest, so stray pixels don't become layers.
export function findIslands(rgba: ArrayLike<number>, width: number, height: number, minShare = 0.01): Islands {
  const labels = new Int32Array(width * height).fill(-1);
  const sizes: number[] = [];
  const sums: [number, number][] = [];
  const stack: number[] = [];
  for (let start = 0; start < labels.length; start++) {
    if (labels[start] !== -1 || rgba[start * 4 + 3] <= solidAlpha) continue;
    const island = sizes.length;
    let size = 0;
    let [sx, sy] = [0, 0];
    labels[start] = island;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop()!;
      const [x, y] = [i % width, Math.floor(i / width)];
      size++;
      sx += x;
      sy += y;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [x + dx, y + dy];
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const j = ny * width + nx;
          if (labels[j] !== -1 || rgba[j * 4 + 3] <= solidAlpha) continue;
          labels[j] = island;
          stack.push(j);
        }
    }
    sizes.push(size);
    sums.push([sx / size, sy / size]);
  }
  const largest = Math.max(0, ...sizes);
  const kept = sizes.map((s) => s >= largest * minShare);
  const order = new Map<number, number>();
  kept.forEach((k, i) => k && order.set(i, order.size));
  const target = sizes.map((_, i) => {
    if (kept[i]) return order.get(i)!;
    let best = -1;
    let nearest = Infinity;
    kept.forEach((k, j) => {
      if (!k) return;
      const d = Math.hypot(sums[i][0] - sums[j][0], sums[i][1] - sums[j][1]);
      if (d < nearest) {
        nearest = d;
        best = order.get(j)!;
      }
    });
    return best;
  });
  for (let i = 0; i < labels.length; i++) if (labels[i] >= 0) labels[i] = target[labels[i]];
  return { labels, count: order.size };
}
