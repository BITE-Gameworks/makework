import { expect, it } from "vitest";
import { gradeEffects } from "../../../../src/plugins/builtin/media/image/gradeEffects";

function render(label: string, values = {}) {
  const effect = gradeEffects.find(e => e.label === label)!;
  const data = Uint8ClampedArray.from({ length: 1024 }, (_, i) => (Math.floor(i/4)+i%4*33)%256);
  const image = { data, width: 16, height: 16 } as ImageData;
  const original = data.slice();
  effect.apply(image, 1, values);
  expect(effect.gpuWork!(image, 1, values)).toMatchObject({ passes: [{}] });
  expect(data.filter((_, i) => i%4 === 3)).toEqual(original.filter((_, i) => i%4 === 3));
  return { data, original };
}

it.each(["Color grade", "Curves"])("keeps every byte at default %s settings", label => {
  const { data, original } = render(label);
  expect(data).toEqual(original);
});

it("doubles values for one stop and desaturates fully", () => {
  expect(render("Color grade", { exposure: 1 }).data[400]).toBe(200);
  const { data } = render("Color grade", { saturation: -100 });
  expect(data[0]).toBe(data[2]);
});

it("keeps a steep red curve monotone and leaves green alone", () => {
  const { data, original } = render("Curves", { channel: "Red", shadows: .49, highlights: .51 });
  for (let i = 4; i < data.length; i += 4) {
    expect(data[i]).toBeGreaterThanOrEqual(data[i-4]!);
    expect(data[i+1]).toBe(original[i+1]);
  }
  expect(data[256]).toBeGreaterThan(120);
});

it("darkens corners and varies grain by seed", () => {
  const { data, original } = render("Vignette");
  expect(data[1]).toBeLessThan(original[1]!);
  expect(data[544]).toBe(original[544]);
  expect(render("Film grain").data).not.toEqual(render("Film grain", { seed: 2 }).data);
});
