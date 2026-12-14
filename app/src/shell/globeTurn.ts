// Turning the Nodes globe with quaternions, so it turns freely over the poles and a dragged place stays under the
// pointer. The globe keeps d3's rotation angles (lambda, phi, gamma), which its projection takes; each turn goes
// through a unit quaternion and back.
import { viewToGlobe } from "./globeSurface";

export type Rotation = [number, number, number];
type Quaternion = [number, number, number, number];
type Vector = [number, number, number];

const radians = Math.PI / 180;
// Nearer the edge than this share of the radius, a pixel covers too much of the surface to hold on to.
const gripEdge = 0.98;

function toQuaternion([lambda, phi, gamma]: Rotation): Quaternion {
  const [l, p, g] = [lambda, phi, gamma].map((angle) => (angle * radians) / 2);
  const [sl, cl, sp, cp, sg, cg] = [Math.sin(l), Math.cos(l), Math.sin(p), Math.cos(p), Math.sin(g), Math.cos(g)];
  return [cl * cp * cg + sl * sp * sg, sl * cp * cg - cl * sp * sg, cl * sp * cg + sl * cp * sg, cl * cp * sg - sl * sp * cg];
}

function toRotation([a, b, c, d]: Quaternion): Rotation {
  return [
    Math.atan2(2 * (a * b + c * d), 1 - 2 * (b * b + c * c)) / radians,
    Math.asin(Math.max(-1, Math.min(1, 2 * (a * c - d * b)))) / radians,
    Math.atan2(2 * (a * d + b * c), 1 - 2 * (c * c + d * d)) / radians,
  ];
}

// The turn that brings the globe's direction `from` to where `to` is.
function between(from: Vector, to: Vector): Quaternion {
  const cross: Vector = [from[1] * to[2] - from[2] * to[1], from[2] * to[0] - from[0] * to[2], from[0] * to[1] - from[1] * to[0]];
  const length = Math.hypot(...cross);
  if (!length) return [1, 0, 0, 0];
  const half = Math.atan2(length, from[0] * to[0] + from[1] * to[1] + from[2] * to[2]) / 2;
  const s = Math.sin(half) / length;
  return [Math.cos(half), cross[2] * s, -cross[1] * s, cross[0] * s];
}

function multiply([a1, b1, c1, d1]: Quaternion, [a2, b2, c2, d2]: Quaternion): Quaternion {
  const product: Quaternion = [
    a1 * a2 - b1 * b2 - c1 * c2 - d1 * d2,
    a1 * b2 + b1 * a2 + c1 * d2 - d1 * c2,
    a1 * c2 - b1 * d2 + c1 * a2 + d1 * b2,
    a1 * d2 + b1 * c2 - c1 * b2 + d1 * a2,
  ];
  const length = Math.hypot(...product);
  return product.map((v) => v / length) as Quaternion;
}

// The rotation after dragging from one place of the view to another, both from the globe's center in shares of its
// radius (right, up). On the globe, the surface follows the pointer; beside it, it turns by the distance moved.
export function dragTurn(rotation: Rotation, from: [number, number], to: [number, number]): Rotation {
  const gripped = Math.hypot(...from) < gripEdge && Math.hypot(...to) < gripEdge;
  const onSurface = ([right, up]: [number, number]): Vector => [Math.sqrt(1 - right * right - up * up), right, up];
  const [right, up] = [to[0] - from[0], to[1] - from[1]];
  const moved = Math.hypot(right, up);
  if (!moved) return rotation;
  const sweep = Math.sin(moved) / moved;
  const m = viewToGlobe(rotation);
  const toGlobe = ([x, y, z]: Vector) => [0, 1, 2].map((row) => m[row] * x + m[3 + row] * y + m[6 + row] * z) as Vector;
  const start = toGlobe(gripped ? onSurface(from) : [1, 0, 0]);
  const end = toGlobe(gripped ? onSurface(to) : [Math.cos(moved), right * sweep, up * sweep]);
  return toRotation(multiply(toQuaternion(rotation), between(start, end)));
}
