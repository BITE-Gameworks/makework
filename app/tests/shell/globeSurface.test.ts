import { geoOrthographic } from "d3-geo";
import { describe, expect, it } from "vitest";
import { viewToGlobe } from "../../src/shell/globeSurface";

const radius = 200;
const center: [number, number] = [250, 250];

// What the shader does with a canvas point: the sphere's point under it, turned into longitude and latitude.
function surfaceAt(rotation: [number, number, number], [x, y]: [number, number]): [number, number] {
  const m = viewToGlobe(rotation);
  const right = (x - center[0]) / radius;
  const up = -(y - center[1]) / radius;
  const toward = Math.sqrt(Math.max(0, 1 - right * right - up * up));
  // Column-major: column i is what the view's axis i turns into.
  const g = [0, 1, 2].map((row) => m[row] * toward + m[3 + row] * right + m[6 + row] * up);
  return [(Math.atan2(g[1], g[0]) * 180) / Math.PI, (Math.asin(Math.max(-1, Math.min(1, g[2]))) * 180) / Math.PI];
}

const rotations: [number, number, number][] = [[0, 0, 0], [-10, -30, 0], [120, 45, 30], [-170, -80, -100], [179, 80, 170], [33.3, -45, 0]];
const points: [number, number][] = [[250, 250], [100, 180], [390, 320], [250, 60], [130, 400], [420, 240]];

describe("viewToGlobe", () => {
  it("finds the same place under each pixel as d3's orthographic projection, so the map lines up with the points", () => {
    for (const rotation of rotations) {
      const projection = geoOrthographic().scale(radius).translate(center).rotate(rotation);
      for (const point of points) {
        const [lon, lat] = surfaceAt(rotation, point);
        const [d3Lon, d3Lat] = projection.invert!(point)!;
        expect(lat).toBeCloseTo(d3Lat, 4);
        // -180 and 180 are the same meridian.
        expect(Math.abs(((lon - d3Lon + 540) % 360) - 180)).toBeLessThan(1e-4);
      }
    }
  });
});
