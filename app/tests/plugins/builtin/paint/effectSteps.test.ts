import { describe, expect, it } from "vitest";
import { stackedEffect } from "../../../../src/plugins/builtin/media/image/effectStack";
import { effects } from "../../../../src/plugins/builtin/media/image/effects";
import { effectSteps, stepInputs } from "../../../../src/plugins/builtin/paint/effectSteps";

const layers = [{ id: 7, name: "Ground" }];
const steps = (list: unknown) => effectSteps(JSON.stringify(list), effects, layers);

describe("paint_effect", () => {
  it("removes a texture's seams", () => {
    const size = 16;
    const data = new Uint8ClampedArray(size * size * 4).map((_, i) => (i % 4 === 3 ? 255 : ((i >> 2) % size) * 16));
    const image = { data, width: size, height: size } as ImageData;
    const seam = () => Math.abs(data[0]! - data[4 * (size - 1)]!);
    expect(seam()).toBe(240);
    const work = stackedEffect(steps([{ effect: "make seamless", values: { axis: "horizontal" } }]), (s) => stepInputs(s, () => image))!.previewSteps!(image, 1);
    while (!work.next().done) continue;
    expect(seam()).toBeLessThan(20);
  });

  it("takes layers by name and palettes as colors, and refuses what an effect doesn't know", () => {
    const mapped = effects.find((e) => e.parameters?.some((p) => p.type === "layer"))!;
    const [step] = steps([{ effect: mapped.label, values: { map: "ground" } }]);
    expect(step!.values.map).toBe(7);
    const pixels = {} as ImageData;
    expect(stepInputs(step!, () => pixels).layers.map).toBe(pixels);
    const reduced = effects.find((e) => e.parameters?.some((p) => p.type === "palette"))!;
    expect(stepInputs(steps([{ effect: reduced.label, values: { palette: "#102030, #ffcc00" } }])[0]!, () => pixels).palettes.palette).toEqual(["#102030", "#ffcc00"]);
    expect(() => steps([{ effect: "nope" }])).toThrow("paint_effects");
    expect(() => steps([{ effect: "Make seamless", values: { axis: "Diagonal" } }])).toThrow("axis is one of");
    expect(() => steps([{ effect: "Make seamless", values: { width: 2 } }])).toThrow("no setting");
    expect(() => steps([])).toThrow("effects must list");
  });
});
