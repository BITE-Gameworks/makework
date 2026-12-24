import { expect, it } from "vitest";
import { ShownError } from "../../../../src/api/client";
import { applyLut, parseCube } from "../../../../src/plugins/builtin/media/image/lut";

it("expands independent curves and clamps the domain before blending", () => {
  const lut = parseCube('TITLE "Look" # comment\nDOMAIN_MIN .25 0 0\nDOMAIN_MAX .75 1 1\nLUT_1D_SIZE 2\n0 1 0\n1 0 1');
  expect(lut.title).toBe("Look");
  expect(lut.size).toBe(33);
  const pixels = new Uint8ClampedArray([20, 10, 80, 9, 245, 240, 60, 255]);
  applyLut(pixels, lut, .5);
  expect([...pixels]).toEqual([10, 128, 80, 9, 250, 128, 60, 255]);
});

it("weights the white corner by the smallest fraction in every tetrahedron", () => {
  const lut = parseCube("LUT_3D_SIZE 2\n" + "0 0 0\n".repeat(7) + "1 1 1");
  for (const channels of [[20,40,80],[20,80,40],[40,20,80],[40,80,20],[80,20,40],[80,40,20]]) {
    const pixels = new Uint8ClampedArray([...channels, 13]);
    applyLut(pixels, lut, 1);
    expect([...pixels]).toEqual([20, 20, 20, 13]);
  }
});

it.each(["", "LUT_3D_SIZE 2\n0 0 0", "LUT_1D_SIZE 2\n0 0 0\n1 NaN 1"])("rejects malformed tables", text => {
  expect(() => parseCube(text)).toThrow(ShownError);
});
