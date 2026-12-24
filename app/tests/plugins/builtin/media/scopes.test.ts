import { expect, it } from "vitest";
import { drawScope, type ScopeKind } from "../../../../src/plugins/builtin/media/video/scopes";

function draw(kind: ScopeKind, red = 255) {
  const data = new Uint8ClampedArray(255*255*4).fill(255);
  drawScope(kind, { data: new Uint8ClampedArray([red, 0, 0, 255]), width: 1, height: 1 },
    { data, width: 255, height: 255 });
  return (x: number, y: number) => [...data.slice(4*(255*y+x), 4*(255*y+x+1))];
}

it("places red by Rec. 709 luma and clears old traces", () => {
  const pixel = draw("waveform");
  expect(pixel(0, 200)[3]).toBeGreaterThan(0);
  expect(pixel(0, 0)[3]).toBe(0);
});

it("separates channels in parade and adds overlapping histogram traces", () => {
  const pixel = draw("parade");
  expect(pixel(0, 0)[0]).toBe(255);
  expect(pixel(85, 254)[1]).toBe(255);
  expect(pixel(170, 254)[2]).toBe(255);
  expect(draw("histogram")(0, 254)).toEqual([0, 255, 255, 255]);
});

it("places neutral chroma at the center and draws the guide", () => {
  const pixel = draw("vectorscope", 0);
  expect(pixel(127, 127)[3]).toBeGreaterThan(0);
  expect(pixel(254, 127)[3]).toBeGreaterThan(0);
});
