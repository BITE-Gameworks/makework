// Where the cards of a web go: linked ones pulled together into a web, the others in rows below it.
import type { Edge } from "./links";

export interface Place { x: number; y: number }

export const card = { width: 232, height: 140 };
const gap = 40;
// Between linked cards, so the reason on the line between them fits.
const linkedGap = { x: 150, y: 64 };
export const label = { width: 138, height: 26 };
const steps = 260;
// Cards are wider than tall: distances are measured with the width squeezed to the height, so the web spreads to match.
const aspect = card.width / card.height;
const reach = (card.height + linkedGap.y) * 0.85;
const goldenAngle = Math.PI * (3 - Math.sqrt(5));

// Top left corners by id. The same cards and links always give the same web; `before` keeps cards near
// where they were when some change.
export function layoutWeb(ids: number[], edges: Pick<Edge, "a" | "b">[], before: ReadonlyMap<number, Place> = new Map()): Map<number, Place> {
  const linked = new Set(edges.flatMap((e) => [e.a, e.b]));
  const web = ids.filter((id) => linked.has(id));
  const index = new Map(web.map((id, i) => [id, i]));
  const at = web.map((id, i) => {
    const known = before.get(id);
    const r = reach * Math.sqrt(i + 0.5);
    return known ? { x: known.x / aspect, y: known.y } : { x: r * Math.cos(i * goldenAngle), y: r * Math.sin(i * goldenAngle) };
  });
  const pairs = edges.map((e) => [index.get(e.a)!, index.get(e.b)!] as const);

  for (let step = 0; step < steps; step++) {
    const limit = reach * (1 - step / steps);
    const move = at.map((p) => ({ x: -p.x * 0.1, y: -p.y * 0.1 }));
    for (let i = 0; i < at.length; i++)
      for (let j = i + 1; j < at.length; j++) {
        const dx = at[i].x - at[j].x, dy = at[i].y - at[j].y;
        const squared = Math.max(1, dx * dx + dy * dy);
        const push = (reach * reach) / squared;
        move[i].x += dx * push; move[i].y += dy * push;
        move[j].x -= dx * push; move[j].y -= dy * push;
      }
    for (const [i, j] of pairs) {
      const dx = at[i].x - at[j].x, dy = at[i].y - at[j].y;
      const pull = Math.hypot(dx, dy) / reach;
      move[i].x -= dx * pull; move[i].y -= dy * pull;
      move[j].x += dx * pull; move[j].y += dy * pull;
    }
    at.forEach((p, i) => {
      const length = Math.hypot(move[i].x, move[i].y) || 1;
      const by = Math.min(length, limit) / length;
      p.x += move[i].x * by;
      p.y += move[i].y * by;
    });
  }
  for (const p of at) p.x *= aspect;
  separate(at);

  const places = new Map(web.map((id, i) => [id, { x: Math.round(at[i].x), y: Math.round(at[i].y) }]));
  rows(ids.filter((id) => !linked.has(id)), places);
  return places;
}

// Moves overlapping cards apart along the side where they overlap least, until none do.
function separate(at: Place[]): void {
  const width = card.width + linkedGap.x, height = card.height + linkedGap.y;
  for (let pass = 0; pass < 400; pass++) {
    let moved = false;
    for (let i = 0; i < at.length; i++)
      for (let j = i + 1; j < at.length; j++) {
        const dx = at[j].x - at[i].x, dy = at[j].y - at[i].y;
        const overX = width - Math.abs(dx), overY = height - Math.abs(dy);
        if (overX <= 0.5 || overY <= 0.5) continue;
        moved = true;
        if (overX < overY) {
          const by = (dx < 0 ? -overX : overX) / 2;
          at[i].x -= by; at[j].x += by;
        } else {
          const by = (dy < 0 ? -overY : overY) / 2;
          at[i].y -= by; at[j].y += by;
        }
      }
    if (!moved) return;
  }
}

function rows(ids: number[], places: Map<number, Place>): void {
  if (ids.length === 0) return;
  const web = [...places.values()];
  const left = web.length ? Math.min(...web.map((p) => p.x)) : 0;
  const right = web.length ? Math.max(...web.map((p) => p.x)) + card.width : 0;
  const top = web.length ? Math.max(...web.map((p) => p.y)) + card.height + gap * 2 : 0;
  const step = card.width + gap / 2;
  const columns = Math.min(ids.length, Math.max(Math.ceil(Math.sqrt(ids.length)), Math.floor((right - left + gap / 2) / step)));
  const start = (left + right) / 2 - (columns * step - gap / 2) / 2;
  ids.forEach((id, i) => places.set(id, {
    x: Math.round(start + (i % columns) * step), y: Math.round(top + Math.floor(i / columns) * (card.height + gap / 2)),
  }));
}

// The cards where the member put them, and ones new since then in the nearest free place to what they are linked to, or
// below the others.
export function keepPlaces(ids: number[], edges: Pick<Edge, "a" | "b">[], kept: ReadonlyMap<number, Place>): Map<number, Place> {
  const places = new Map(ids.flatMap((id) => { const at = kept.get(id); return at ? [[id, at] as const] : []; }));
  const width = card.width + gap, height = card.height + gap;
  const free = (at: Place) => [...places.values()].every((p) => Math.abs(p.x - at.x) >= width || Math.abs(p.y - at.y) >= height);
  const near = (from: Place): Place => {
    for (let ring = 0; ; ring++) {
      const spots: Place[] = [];
      for (let x = -ring; x <= ring; x++)
        for (let y = -ring; y <= ring; y++)
          if (Math.max(Math.abs(x), Math.abs(y)) === ring) spots.push({ x: from.x + x * width, y: from.y + y * height });
      const found = spots.filter(free).sort((a, b) => Math.hypot(a.x - from.x, a.y - from.y) - Math.hypot(b.x - from.x, b.y - from.y))[0];
      if (found) return found;
    }
  };
  for (const id of ids) {
    if (places.has(id)) continue;
    const others = edges.flatMap((e) => (e.a === id ? places.get(e.b) ?? [] : e.b === id ? places.get(e.a) ?? [] : []));
    const all = [...places.values()];
    const start = others.length
      ? { x: others.reduce((sum, p) => sum + p.x, 0) / others.length, y: others.reduce((sum, p) => sum + p.y, 0) / others.length }
      : all.length ? { x: Math.min(...all.map((p) => p.x)), y: Math.max(...all.map((p) => p.y)) + height } : { x: 0, y: 0 };
    const at = near(start);
    places.set(id, { x: Math.round(at.x), y: Math.round(at.y) });
  }
  return places;
}

// The middle of each edge's label: on its line, as near the middle as it covers no card and no other label. An edge
// without such a place has none.
export function placeLabels(edges: Edge[], places: ReadonlyMap<number, Place>): Map<Edge, Place> {
  const taken = [...places.values()].map((p) => ({ x: p.x + card.width / 2, y: p.y + card.height / 2, ...card }));
  const found = new Map<Edge, Place>();
  for (const edge of edges) {
    const a = places.get(edge.a), b = places.get(edge.b);
    if (!a || !b) continue;
    for (const t of [0.5, 0.44, 0.56, 0.38, 0.62, 0.32, 0.68, 0.26, 0.74]) {
      const at = { x: a.x + (b.x - a.x) * t + card.width / 2, y: a.y + (b.y - a.y) * t + card.height / 2 };
      if (taken.some((o) => Math.abs(o.x - at.x) < (o.width + label.width) / 2 && Math.abs(o.y - at.y) < (o.height + label.height) / 2)) continue;
      found.set(edge, at);
      taken.push({ ...at, ...label });
      break;
    }
  }
  return found;
}
