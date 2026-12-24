import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { expect, it, vi } from "vitest";
import { effects } from "../../src/plugins/builtin/media/image/effects";
import { imageEffects, installPlugin, registerBuiltIn, setEnabled, uninstallPlugin } from "../../src/plugins/registry";

vi.mock("../../src/core/db", () => ({ dbPut: vi.fn(), dbDelete: vi.fn() }));

it("installs, disables and removes a package that contributes only paint effects", async () => {
  const read = (file: string) => readFileSync("../examples/plugins/paint-patterns/" + file, "utf8");
  const client = read("client.js");
  const bytes = zipSync({ "manifest.json": strToU8(read("manifest.json")), "client.js": strToU8(client) });
  // Node's module loader accepts data URLs but cannot import browser blob URLs.
  const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("data:text/javascript;base64," + Buffer.from(client).toString("base64"));
  try {
    const { id } = await installPlugin(bytes);
    const effects = imageEffects();
    expect(effects.map((effect) => effect.category)).toEqual(["Patterns", "Patterns", "Style"]);
    const data = new Uint8ClampedArray(8 * 8 * 4);
    const image = { data, width: 8, height: 8 } as ImageData;
    effects[0].apply(image, 0.01);
    expect(data[3]).toBe(255);
    expect(data[4 * 9 + 3]).toBe(0);
    effects[1].apply(image, 0.01);
    expect(data[0]).not.toBe(data[20]);
    effects[2].apply(image, 1);
    expect([...data.slice(0, 4)]).toEqual([0, 0, 0, 255]);
    data.fill(0);
    effects[0].apply(image, 0.5, { size: 6, thickness: 2, color: "#123456", offsetX: 1 });
    expect([...data.slice(4 * 26, 4 * 27)]).toEqual([18, 52, 86, 255]);
    expect(data[4 * 27 + 3]).toBe(0);
    effects[1].apply(image, 0.5, { size: 3, color1: "#ff8800", color2: "#123456" });
    expect([...data.slice(0, 4)]).toEqual([255, 136, 0, 255]);
    expect([...data.slice(12, 16)]).toEqual([18, 52, 86, 255]);
    setEnabled(id, false);
    expect(imageEffects()).toHaveLength(0);
    setEnabled(id, true);
    expect(imageEffects()).toHaveLength(3);
    await uninstallPlugin(id);
    expect(imageEffects()).toHaveLength(0);
  } finally {
    url.mockRestore();
  }
});

it("registers built-in layer and palette inputs and checks preset values", () => {
  const manifest = { id: "paint-filters", name: "Paint filters", version: "1.0.0" };
  const reduction = effects.find((item) => item.label === "Palette reduction")!;
  const invalid = { ...reduction, presets: [{ label: "Invalid", values: { colors: 2000 } }] };
  expect(() => registerBuiltIn({ manifest, imageEffects: [invalid] })).toThrow("invalid preset number");
  registerBuiltIn({ manifest, imageEffects: effects });
  expect(imageEffects()).toContain(reduction);
  setEnabled(manifest.id, false);
});
