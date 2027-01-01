import { describe, expect, it, vi } from "vitest";
import type { ExportProvider, LinkContext } from "../../../src/plugins/types";
import { lazyExports, registerLightExports } from "../../../src/plugins/builtin/lightExports";
import { exportProviderFor } from "../../../src/plugins/registry";

const context = {} as LinkContext;

describe("exports in lightweight mode", () => {
  it("offers the pictures of channel types that aren't loaded", () => {
    expect(exportProviderFor("paint")).toBeUndefined();
    registerLightExports();
    for (const type of ["paint", "design", "diagram", "sheets", "objects"]) expect(exportProviderFor(type)).toBeDefined();
    expect(exportProviderFor("docs")).toBeUndefined();
  });

  it("loads the code once, on first use", async () => {
    const real: ExportProvider = { list: async () => [{ id: 4, name: "Cat", kinds: ["image"] }], render: () => {}, link: (id) => ({ kind: "picture", id }) };
    const load = vi.fn(async () => real);
    const lazy = lazyExports(load);
    expect(load).not.toHaveBeenCalled();
    expect(lazy.link!(4)).toBeNull();
    expect((await Promise.all([lazy.list(context), lazy.list(context)]))[0][0].name).toBe("Cat");
    expect(load).toHaveBeenCalledTimes(1);
    expect(lazy.link!(4)).toEqual({ kind: "picture", id: 4 });
    await expect(lazy.file!(4, "png", context)).rejects.toThrow("can't be saved");
  });

  it("tries again after the code couldn't be fetched", async () => {
    const load = vi.fn<() => Promise<ExportProvider>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ list: async () => [], render: () => {} });
    const lazy = lazyExports(load);
    await expect(lazy.list(context)).rejects.toThrow("offline");
    await expect(lazy.list(context)).resolves.toEqual([]);
  });
});
