// Meshes: an image layer in a rigged frame split into triangles whose corners follow the bones by weight, so the
// picture bends. The triangles cover the grid cells the picture shows in; each corner follows up to two bones.
import { apply, compose, type DesignNode, type Point, type Rigid } from "./model";
import { boneWorlds, inverse, tailOf, type Rig } from "./rig";

export interface Mesh {
  size: [number, number];        // the layer's box when the mesh was made
  points: number[];              // x, y of each corner in that box, placed as at `bind` and `layer`
  uv?: number[];                 // where each corner is on the picture, in that box; `points` when left out
  triangles: number[];           // corner indexes, three a triangle
  bones: string[];               // the bones the weights name
  // Per corner: two pairs of a bone (its index in `bones`, -1 for none) and its weight.
  weights: number[];
  bind: Record<string, [number, number, number]>;   // each bone's place in the frame when made: x, y, degrees
  layer: [number, number, number];                  // the layer's place in the frame when made
}

const rigidOf = ([x, y, angle]: [number, number, number]): Rigid => ({ origin: { x, y }, angle });
const tripleOf = (r: Rigid): [number, number, number] => [r.origin.x, r.origin.y, r.angle];

export function readMesh(value: unknown): Mesh | null {
  const m = value as Mesh | null;
  if (!m || !Array.isArray(m.points) || !Array.isArray(m.triangles) || !Array.isArray(m.weights) || !Array.isArray(m.bones)) return null;
  if (m.uv && m.uv.length !== m.points.length) return { ...m, uv: undefined };
  return m;
}

// The grid of corners and triangles over the cells where `opaque` finds the picture (w x h box, `cells` across its
// longer side).
export function gridMesh(width: number, height: number, cells: number, opaque: (x0: number, y0: number, x1: number, y1: number) => boolean) {
  const side = Math.max(width, height) / Math.max(1, cells);
  const columns = Math.max(1, Math.ceil(width / side - 1e-6));
  const rows = Math.max(1, Math.ceil(height / side - 1e-6));
  const points: number[] = [];
  const triangles: number[] = [];
  const index = new Map<number, number>();
  const corner = (c: number, r: number) => {
    const key = r * (columns + 1) + c;
    let i = index.get(key);
    if (i === undefined) {
      i = points.length / 2;
      index.set(key, i);
      points.push(Math.min(width, c * side), Math.min(height, r * side));
    }
    return i;
  };
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < columns; c++) {
      if (!opaque(c * side, r * side, Math.min(width, (c + 1) * side), Math.min(height, (r + 1) * side))) continue;
      const [a, b, d, e] = [corner(c, r), corner(c + 1, r), corner(c + 1, r + 1), corner(c, r + 1)];
      if ((r + c) % 2) triangles.push(a, b, d, a, d, e);
      else triangles.push(a, b, e, b, d, e);
    }
  return { points, triangles };
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// Weights by distance to the bones (frame coordinates): the nearest two, the nearer much stronger, so parts stay
// stiff and bend where bones meet.
export function weigh(points: number[], layer: Rigid, rig: Rig, bones: string[]): { bones: string[]; weights: number[] } {
  const worlds = boneWorlds(rig);
  const used = bones.filter((id) => worlds.has(id));
  const segments = used.map((id) => {
    const w = worlds.get(id)!;
    return [w.origin, tailOf(w, rig.bones.find((b) => b.id === id)!.length)] as const;
  });
  const weights: number[] = [];
  for (let i = 0; i < points.length; i += 2) {
    const p = apply(layer, { x: points[i], y: points[i + 1] });
    const near = segments.map(([a, b], j) => ({ j, d: segmentDistance(p, a, b) })).sort((x, y) => x.d - y.d).slice(0, 2);
    const strength = near.map((n) => 1 / (n.d + 1) ** 4);
    const total = strength.reduce((a, b) => a + b, 0) || 1;
    weights.push(near[0]?.j ?? -1, near[0] ? strength[0] / total : 0, near[1]?.j ?? -1, near[1] ? strength[1] / total : 0);
  }
  return { bones: used, weights };
}

export function makeMesh(width: number, height: number, cells: number, opaque: Parameters<typeof gridMesh>[3], layer: Rigid, rig: Rig, bones: string[]): Mesh {
  const grid = gridMesh(width, height, cells, opaque);
  const weighed = weigh(grid.points, layer, rig, bones);
  const worlds = boneWorlds(rig);
  return {
    size: [width, height], ...grid, ...weighed,
    bind: Object.fromEntries(weighed.bones.map((id) => [id, tripleOf(worlds.get(id)!)])), layer: tripleOf(layer),
  };
}

export const meshUv = (mesh: Mesh) => mesh.uv ?? mesh.points;

// How much the layer's box grew since the mesh was made; its corners scale with it.
export const meshScale = (mesh: Mesh, width: number, height: number): [number, number] =>
  [width / (mesh.size[0] || 1), height / (mesh.size[1] || 1)];

// The corners where the bones now put them, in the layer's own coordinates. `layer` is the layer's place in the frame
// now, `scale` from meshScale.
export function deform(mesh: Mesh, bones: Map<string, Rigid>, layer: Rigid, scale: [number, number] = [1, 1]): number[] {
  const moves = mesh.bones.map((id) => {
    const now = bones.get(id);
    const bind = mesh.bind[id];
    return now && bind ? compose(now, inverse(rigidOf(bind))) : null;
  });
  const bindLayer = rigidOf(mesh.layer);
  const back = inverse(layer);
  const out: number[] = [];
  for (let i = 0; i < mesh.points.length / 2; i++) {
    const p = apply(bindLayer, { x: mesh.points[i * 2] * scale[0], y: mesh.points[i * 2 + 1] * scale[1] });
    let x = 0;
    let y = 0;
    let total = 0;
    for (const k of [0, 2]) {
      const bone = mesh.weights[i * 4 + k];
      const w = mesh.weights[i * 4 + k + 1];
      if (bone < 0 || !w) continue;
      const q = moves[bone] ? apply(moves[bone]!, p) : p;
      x += q.x * w;
      y += q.y * w;
      total += w;
    }
    const moved = total ? { x: x / total, y: y / total } : p;
    const local = apply(back, moved);
    out.push(local.x, local.y);
  }
  return out;
}

export interface MeshLook {
  node: (id: number | null) => DesignNode | undefined;
  world: (id: number | null) => Rigid;
}

// A mesh layer's corners as its rig now poses them, or null when it has no mesh or rig.
export function meshPoints(look: MeshLook, id: number): number[] | null {
  const n = look.node(id);
  const mesh = n?.props.mesh;
  if (!n || !mesh) return null;
  let frame = look.node(n.parentId);
  while (frame && !frame.props.rig) frame = look.node(frame.parentId);
  const scale = meshScale(mesh, n.width, n.height);
  if (!frame?.props.rig) return mesh.points.map((v, i) => v * scale[i % 2]);
  const layer = compose(inverse(look.world(frame.id)), look.world(id));
  return deform(mesh, boneWorlds(frame.props.rig), layer, scale);
}

// The mesh with its corners where they show now and the bones' places now as its bind pose, so it looks the same
// and its corners and weights can be changed from there.
export function rebind(mesh: Mesh, rig: Rig, layer: Rigid, scale: [number, number]): Mesh {
  const worlds = boneWorlds(rig);
  const shown = deform(mesh, worlds, layer, scale);
  return {
    ...mesh, uv: meshUv(mesh), points: shown.map((v, i) => v / scale[i % 2]),
    bind: Object.fromEntries(mesh.bones.filter((id) => worlds.has(id)).map((id) => [id, tripleOf(worlds.get(id)!)])), layer: tripleOf(layer),
  };
}

// Barycentric coordinates of p in a triangle.
function barycentric(p: Point, t: number[]): [number, number, number] | null {
  const [x0, y0, x1, y1, x2, y2] = t;
  const det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
  if (Math.abs(det) < 1e-9) return null;
  const a = ((y1 - y2) * (p.x - x2) + (x2 - x1) * (p.y - y2)) / det;
  const b = ((y2 - y0) * (p.x - x2) + (x0 - x2) * (p.y - y2)) / det;
  return [a, b, 1 - a - b];
}

// A rebound mesh with corner i moved to `to` (box units) over a picture that stays put: the corner takes the
// picture from where it lands, read from the triangle it lands in or the nearest one.
export function movePoint(mesh: Mesh, i: number, to: Point): Mesh {
  const uv = meshUv(mesh);
  let best: { w: [number, number, number]; ids: number[]; outside: number } | null = null;
  for (let k = 0; k < mesh.triangles.length; k += 3) {
    const ids = mesh.triangles.slice(k, k + 3);
    const w = barycentric(to, ids.flatMap((c) => [mesh.points[c * 2], mesh.points[c * 2 + 1]]));
    if (!w) continue;
    const outside = -Math.min(0, ...w);
    if (!best || outside < best.outside) best = { w, ids, outside };
  }
  const points = [...mesh.points];
  const nextUv = [...uv];
  points[i * 2] = to.x;
  points[i * 2 + 1] = to.y;
  if (best) {
    nextUv[i * 2] = best.ids.reduce((sum, c, j) => sum + uv[c * 2] * best!.w[j], 0);
    nextUv[i * 2 + 1] = best.ids.reduce((sum, c, j) => sum + uv[c * 2 + 1] * best!.w[j], 0);
  }
  return { ...mesh, points, uv: nextUv };
}

// The weight each corner gives a bone, 0 to 1.
export function weightsOf(mesh: Mesh, bone: string): number[] {
  const b = mesh.bones.indexOf(bone);
  return Array.from({ length: mesh.points.length / 2 }, (_, k) =>
    b < 0 ? 0 : (mesh.weights[k * 4] === b ? mesh.weights[k * 4 + 1] : 0) + (mesh.weights[k * 4 + 2] === b ? mesh.weights[k * 4 + 3] : 0));
}

// A rebound mesh with a bone's weight raised by `amount` (lowered when negative) at corners within `radius` of
// `center` (box units), fading to the edge. Each corner keeps its two strongest bones, adding up to 1. A bone new to
// the mesh binds where `rig` has it now.
export function paintWeights(mesh: Mesh, rig: Rig, bone: string, center: Point, radius: number, amount: number): Mesh {
  let bones = mesh.bones;
  let bind = mesh.bind;
  if (!bones.includes(bone)) {
    const world = boneWorlds(rig).get(bone);
    if (!world) return mesh;
    bones = [...bones, bone];
    bind = { ...bind, [bone]: tripleOf(world) };
  }
  const b = bones.indexOf(bone);
  const weights = [...mesh.weights];
  for (let k = 0; k < mesh.points.length / 2; k++) {
    const d = Math.hypot(mesh.points[k * 2] - center.x, mesh.points[k * 2 + 1] - center.y);
    if (d > radius) continue;
    const add = amount * (1 - d / Math.max(1e-6, radius));
    const have = new Map<number, number>();
    for (const j of [0, 2]) if (weights[k * 4 + j] >= 0) have.set(weights[k * 4 + j], (have.get(weights[k * 4 + j]) ?? 0) + weights[k * 4 + j + 1]);
    const before = have.get(b) ?? 0;
    const after = Math.min(1, Math.max(0, before + add));
    if (amount < 0 && have.size < 2 && after <= 0) continue;
    have.set(b, after);
    // The others share what is left, keeping their proportions.
    const rest = [...have].filter(([x]) => x !== b);
    const restTotal = rest.reduce((sum, [, w]) => sum + w, 0);
    for (const [x, w] of rest) have.set(x, restTotal > 0 ? (w / restTotal) * (1 - after) : (1 - after) / rest.length);
    const top = [...have].filter(([, w]) => w > 1e-4).sort((x, y) => y[1] - x[1]).slice(0, 2);
    const total = top.reduce((sum, [, w]) => sum + w, 0) || 1;
    weights[k * 4] = top[0]?.[0] ?? b;
    weights[k * 4 + 1] = top[0] ? top[0][1] / total : 1;
    weights[k * 4 + 2] = top[1]?.[0] ?? -1;
    weights[k * 4 + 3] = top[1] ? top[1][1] / total : 0;
  }
  return { ...mesh, bones, bind, weights };
}

// The affine map taking three points to three others, as SVG's matrix(a b c d e f).
function affine(s: number[], d: number[]): [number, number, number, number, number, number] | null {
  const [x0, y0, x1, y1, x2, y2] = s;
  const det = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
  if (Math.abs(det) < 1e-9) return null;
  const solve = (v0: number, v1: number, v2: number) => {
    const a = ((v1 - v0) * (y2 - y0) - (v2 - v0) * (y1 - y0)) / det;
    const b = ((v2 - v0) * (x1 - x0) - (v1 - v0) * (x2 - x0)) / det;
    return [a, b, v0 - a * x0 - b * y0];
  };
  const [a, c, e] = solve(d[0], d[2], d[4]);
  const [b, dd, f] = solve(d[1], d[3], d[5]);
  return [a, b, c, dd, e, f];
}

// Pushes a triangle's corners out from its middle by `by`, so neighbours overlap and no seams show.
function grow(t: number[], by: number): number[] {
  const cx = (t[0] + t[2] + t[4]) / 3;
  const cy = (t[1] + t[3] + t[5]) / 3;
  const out: number[] = [];
  for (let i = 0; i < 6; i += 2) {
    const [dx, dy] = [t[i] - cx, t[i + 1] - cy];
    const length = Math.hypot(dx, dy) || 1;
    out.push(t[i] + (dx / length) * by, t[i + 1] + (dy / length) * by);
  }
  return out;
}

export interface MeshPiece {
  clip: string;   // the triangle where it shows, as SVG points
  matrix: string; // the picture's transform for it
}

const num = (v: number) => String(Math.round(v * 1000) / 1000);

// The triangles to draw a mesh picture of a w x h box with its corners at `points` (from meshPoints).
export function meshPieces(mesh: Mesh, points: number[], width: number, height: number): MeshPiece[] {
  const [sx, sy] = meshScale(mesh, width, height);
  const uv = meshUv(mesh);
  const out: MeshPiece[] = [];
  for (let i = 0; i < mesh.triangles.length; i += 3) {
    const ids = [mesh.triangles[i], mesh.triangles[i + 1], mesh.triangles[i + 2]];
    const source = ids.flatMap((k) => [uv[k * 2] * sx, uv[k * 2 + 1] * sy]);
    const target = ids.flatMap((k) => [points[k * 2], points[k * 2 + 1]]);
    const m = affine(source, target);
    if (!m) continue;
    const shown = grow(target, 0.6);
    out.push({ clip: `${num(shown[0])},${num(shown[1])} ${num(shown[2])},${num(shown[3])} ${num(shown[4])},${num(shown[5])}`, matrix: `matrix(${m.map(num).join(" ")})` });
  }
  return out;
}

// A mesh picture as SVG markup, for exports. `href` must be safe in an attribute.
export function meshMarkup(pieces: MeshPiece[], href: string, width: number, height: number, idPrefix: string): string {
  const defs = pieces.map((p, i) => `<clipPath id="${idPrefix}${i}"><polygon points="${p.clip}"/></clipPath>`).join("");
  const images = pieces.map((p, i) =>
    `<g clip-path="url(#${idPrefix}${i})"><image href="${href}" width="${num(width)}" height="${num(height)}" preserveAspectRatio="xMidYMid slice" transform="${p.matrix}"/></g>`).join("");
  return `<defs>${defs}</defs>${images}`;
}

// The weights at a mix of corners (`share` of each), as the two strongest bones adding up to 1.
function mixedWeights(mesh: Mesh, corners: number[], share: number[]): number[] {
  const sum = new Map<number, number>();
  corners.forEach((c, j) => {
    for (const k of [0, 2]) {
      const bone = mesh.weights[c * 4 + k];
      if (bone >= 0) sum.set(bone, (sum.get(bone) ?? 0) + mesh.weights[c * 4 + k + 1] * share[j]);
    }
  });
  const top = [...sum].sort((a, b) => b[1] - a[1]).slice(0, 2);
  const total = top.reduce((t, [, w]) => t + w, 0) || 1;
  return [top[0]?.[0] ?? -1, top[0] ? top[0][1] / total : 0, top[1]?.[0] ?? -1, top[1] ? top[1][1] / total : 0];
}

// A rebound mesh with a corner added at `at` (box units), splitting the triangle it is in, or the two along the edge
// it is on. Null when it is outside the mesh.
export function addCorner(mesh: Mesh, at: Point): Mesh | null {
  const uv = meshUv(mesh);
  for (let t = 0; t < mesh.triangles.length; t += 3) {
    const ids = mesh.triangles.slice(t, t + 3);
    const w = barycentric(at, ids.flatMap((c) => [mesh.points[c * 2], mesh.points[c * 2 + 1]]));
    if (!w || Math.min(...w) < -1e-6) continue;
    const added = mesh.points.length / 2;
    const points = [...mesh.points, at.x, at.y];
    const nextUv = [...uv, ids.reduce((s, c, j) => s + uv[c * 2] * w[j], 0), ids.reduce((s, c, j) => s + uv[c * 2 + 1] * w[j], 0)];
    const weights = [...mesh.weights, ...mixedWeights(mesh, ids, w)];
    const triangles = [...mesh.triangles.slice(0, t), ...mesh.triangles.slice(t + 3)];
    const edge = w.findIndex((v) => v < 0.02);
    if (edge < 0) {
      triangles.push(ids[0], ids[1], added, ids[1], ids[2], added, ids[2], ids[0], added);
    } else {
      // On the edge opposite corner `edge`: both triangles along it split in two.
      const [a, b] = [ids[(edge + 1) % 3], ids[(edge + 2) % 3]];
      triangles.push(ids[edge], a, added, b, ids[edge], added);
      for (let u = 0; u < triangles.length; u += 3) {
        const other = triangles.slice(u, u + 3);
        if (other.includes(added) || !other.includes(a) || !other.includes(b)) continue;
        const far = other.find((c) => c !== a && c !== b)!;
        const ia = other.indexOf(a);
        const forward = other[(ia + 1) % 3] === b;
        triangles.splice(u, 3);
        if (forward) triangles.push(a, added, far, added, b, far);
        else triangles.push(b, added, far, added, a, far);
        break;
      }
    }
    return { ...mesh, points, uv: nextUv, weights, triangles };
  }
  return null;
}

// Twice the signed area of a triangle.
const area2 = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);

// A rebound mesh without corner i: its triangles go, and the hole they leave is filled again from the corners
// around it. Null when it is the mesh's last triangle.
export function removeCorner(mesh: Mesh, i: number): Mesh | null {
  const around: number[][] = [];
  const kept: number[] = [];
  for (let t = 0; t < mesh.triangles.length; t += 3) {
    const tri = mesh.triangles.slice(t, t + 3);
    const at = tri.indexOf(i);
    if (at < 0) kept.push(...tri);
    else around.push([tri[(at + 1) % 3], tri[(at + 2) % 3]]);
  }
  if (!kept.length) return null;
  // The corners around it in order: the edges facing it chained, a closed ring inside the mesh, open at its edge.
  const next = new Map(around.map(([a, b]) => [a, b]));
  const ends = new Set(around.map(([, b]) => b));
  const start = around.find(([a]) => !ends.has(a))?.[0] ?? around[0]?.[0];
  const ring: number[] = [];
  for (let c = start; c !== undefined && !ring.includes(c); c = next.get(c)!) ring.push(c);
  const point = (c: number) => ({ x: mesh.points[c * 2], y: mesh.points[c * 2 + 1] });
  // Ear clipping, keeping the triangles' turning direction.
  const sign = Math.sign(around.length ? area2(point(i), point(around[0][0]), point(around[0][1])) : 1) || 1;
  const fill: number[] = [];
  const left = [...ring];
  let guard = left.length * left.length;
  while (left.length > 3 && guard-- > 0) {
    for (let k = 0; k < left.length; k++) {
      const [a, b, c] = [left[(k + left.length - 1) % left.length], left[k], left[(k + 1) % left.length]];
      if (Math.sign(area2(point(a), point(b), point(c))) !== sign) continue;
      const inside = left.some((d) => d !== a && d !== b && d !== c && (() => {
        const w = barycentric(point(d), [point(a).x, point(a).y, point(b).x, point(b).y, point(c).x, point(c).y]);
        return w !== null && Math.min(...w) > 1e-6;
      })());
      if (inside) continue;
      fill.push(a, b, c);
      left.splice(k, 1);
      break;
    }
  }
  if (left.length === 3 && Math.sign(area2(point(left[0]), point(left[1]), point(left[2]))) === sign) fill.push(...left);
  // Corner i goes; later corners move down one.
  const shift = (c: number) => (c > i ? c - 1 : c);
  const triangles = [...kept, ...fill].map(shift);
  const drop = <T,>(list: T[], size: number) => [...list.slice(0, i * size), ...list.slice((i + 1) * size)];
  return { ...mesh, points: drop(mesh.points, 2), uv: drop(meshUv(mesh), 2), weights: drop(mesh.weights, 4), triangles };
}
