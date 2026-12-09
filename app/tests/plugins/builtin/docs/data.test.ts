// Docs pages through the plugin's plain writes.
import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockBackend } from "../../../../src/system/backend";
import { docs } from "../../../../src/system/docs";
import { MockTransport } from "../../../../src/mock/transport";
import { addPage, listPages, movePage, pageRow, removePages, restorePages, updatePage } from "../../../../src/plugins/builtin/docs/data";

describe("docs data", () => {
  it("keeps a tree of pages with their text", async () => {
    const backend = new MockBackend();
    backend.load(docs);
    const api = new ApiClient(new MockTransport(backend, 0)).plugin("docs");
    const guide = await addPage(api, 1, 1, null, "Guide");
    const start = await addPage(api, 1, 1, guide, "Start");
    await updatePage(api, 2, start, { body: "# Hello" });
    expect(await pageRow(api, start)).toMatchObject({ title: "Start", body: "# Hello", updated_by: 2 });
    expect((await listPages(api, 1)).map((p) => p.parentId)).toEqual([null, guide]);

    await expect(movePage(api, guide, start, 1)).rejects.toThrow(/inside itself/);
    await expect(addPage(api, 1, 2, guide, "Elsewhere")).rejects.toThrow(/same channel/);
    await expect(updatePage(api, 1, start, { title: " " })).rejects.toThrow(/1 to 200/);

    await removePages(api, [guide, start]);
    expect(await listPages(api, 1)).toEqual([]);
    await restorePages(api, [guide]);
    expect((await listPages(api, 1)).map((p) => p.title)).toEqual(["Guide"]);
  });
});
