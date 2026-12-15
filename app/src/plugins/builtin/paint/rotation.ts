import type { Point } from "../canvas/geometry";

export function rotatePoint(p: Point, center: Point, degrees: number): Point {
  if (!degrees) return p;
  const angle = degrees * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const x = p.x - center.x, y = p.y - center.y;
  return { x: center.x + x * cos - y * sin, y: center.y + x * sin + y * cos };
}

export function rotatedSize(width: number, height: number, degrees: number) {
  const angle = degrees * Math.PI / 180;
  const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
  return { width: width * cos + height * sin, height: width * sin + height * cos };
}
