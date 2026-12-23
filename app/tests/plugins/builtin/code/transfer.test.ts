import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { code } from "../../../../src/system/code";
import { listChildren, listFiles } from "../../../../src/plugins/builtin/code/data";

vi.mock("../../../../src/core/files", () => ({
  prepareUpload: async (file: File) => ({ file, url: `mwc:${"a".repeat(64)}`, existed: false }),
}));

const { importFiles } = await import("../../../../src/plugins/builtin/code/transfer");

describe("importing into a code channel", () => {
  it("adds to folders that are there, skips taken names and reads only the folders it reaches", async () => {
    const backend = new MockBackend();
    backend.load(code);
    const api = new ApiClient(new MockTransport(backend, 0)).plugin("code");
    const { id: src } = await api.call<{ id: number }>("add-folder", { channel_id: 1, name: "src" });
    await api.call("add-file", { channel_id: 1, parent_id: src, name: "a.ts" });
    const { id: other } = await api.call<{ id: number }>("add-folder", { channel_id: 1, name: "other" });
    const asked: (number | null)[] = [];
    const childrenOf = (folder: number | null) => (asked.push(folder), listChildren(api, 1, folder));
    const entry = (path: string) => ({ path: path.split("/"), file: new File(["x"], path.split("/").at(-1)!) });

    const result = await importFiles(api, "w", 1, null, [entry("src/a.ts"), entry("src/b.ts"), entry("docs/x.md")], childrenOf, () => {});
    expect(result.failed).toBe(1);
    const files = await listFiles(api, 1);
    const docs = files.find((file) => file.name === "docs")!;
    expect(files.filter((file) => file.parentId === src).map((file) => file.name).sort()).toEqual(["a.ts", "b.ts"]);
    expect(files.filter((file) => file.parentId === docs.id).map((file) => file.name)).toEqual(["x.md"]);
    expect(asked).toEqual([null, src]);
    expect(asked).not.toContain(other);
  });
});
