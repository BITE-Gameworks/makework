// Copying shared files and folders inside a code channel (copying.ts), over the channel's own API.
import { describe, expect, it } from "vitest";
import { ApiClient, type PluginClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { copyEntry } from "../../../../src/plugins/builtin/code/copying";
import { addFile, addFolder, getFiles, listFiles, removeFiles } from "../../../../src/plugins/builtin/code/data";
import { MockBackend } from "../../../../src/system/backend";
import { code } from "../../../../src/system/code";

// src/ (lib/ (b.ts), a.ts, empty/) and main.cs, which is marked as C.
async function project() {
  const backend = new MockBackend();
  backend.load(code);
  const api = new ApiClient(new MockTransport(backend, 0)).plugin("code");
  const src = (await addFolder(api, 1, null, "src")).id;
  const lib = (await addFolder(api, 1, src, "lib")).id;
  const b = (await addFile(api, 1, lib, "b.ts", "mwc:b", 2)).id;
  const a = (await addFile(api, 1, src, "a.ts", "mwc:a", 1)).id;
  await addFolder(api, 1, src, "empty");
  const main = (await addFile(api, 1, null, "main.cs", "mwc:main", 4, "c")).id;
  return { api, src, lib, a, b, main };
}
const paths = async (api: PluginClient) => {
  const files = await listFiles(api, 1);
  const byId = new Map(files.map((file) => [file.id, file]));
  const pathOf = (id: number): string => (byId.get(id)!.parentId === null ? "" : `${pathOf(byId.get(id)!.parentId!)}/`) + byId.get(id)!.name;
  return files.map((file) => `${pathOf(file.id)}${file.hash ? `=${file.hash}` : ""}`).sort();
};
const entry = async (api: PluginClient, id: number) => (await getFiles(api, 1, [id]))[0];
const nothingOpen = async () => {};

describe("copying in a code channel", () => {
  it("copies a file with its content and language, under a name that is free", async () => {
    const { api, main, src } = await project();
    const beside = await copyEntry(api, 1, await entry(api, main), null, nothingOpen);
    expect(await entry(api, beside)).toMatchObject({ parentId: null, name: "main (copy).cs", hash: "mwc:main", size: 4, language: "c" });
    expect((await entry(api, await copyEntry(api, 1, await entry(api, main), null, nothingOpen))).name).toBe("main (copy) (2).cs");
    expect((await entry(api, await copyEntry(api, 1, await entry(api, main), src, nothingOpen))).name).toBe("main.cs");
  });

  it("copies a folder with everything in it", async () => {
    const { api, src } = await project();
    await copyEntry(api, 1, await entry(api, src), null, nothingOpen);
    expect((await paths(api)).filter((path) => path.startsWith("src (copy)"))).toEqual([
      "src (copy)", "src (copy)/a.ts=mwc:a", "src (copy)/empty", "src (copy)/lib", "src (copy)/lib/b.ts=mwc:b",
    ]);
  });

  it("saves what is still being edited first, and copies that", async () => {
    const { api, src, a, b } = await project();
    let asked: number[] = [];
    await copyEntry(api, 1, await entry(api, src), null, async (ids) => {
      asked = ids;
      await api.call("set-content", { file_id: b, hash: "mwc:newer", size: 5 });
    });
    expect(asked.sort()).toEqual([a, b].sort());
    expect(await paths(api)).toContain("src (copy)/lib/b.ts=mwc:newer");
  });

  it("leaves nothing behind when a file can't be copied", async () => {
    const { api, src } = await project();
    const before = await paths(api);
    const failing = {
      call: (action: string, args: Record<string, unknown>) => (action === "add-file" && args.name === "b.ts" ? Promise.reject(new Error("No space.")) : api.call(action, args as never)),
    } as unknown as PluginClient;
    await expect(copyEntry(failing, 1, await entry(api, src), null, nothingOpen)).rejects.toThrow("No space.");
    expect(await paths(api)).toEqual(before);
  });

  it("says when the file is gone", async () => {
    const { api, main } = await project();
    const file = await entry(api, main);
    await removeFiles(api, [main]);
    await expect(copyEntry(api, 1, file, null, nothingOpen)).rejects.toThrow("isn't there any more");
  });
});
