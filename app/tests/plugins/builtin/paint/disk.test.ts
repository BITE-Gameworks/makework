import { describe, expect, it } from "vitest";
import type { JsonRow } from "../../../../src/system/data";
import type { DiskContext } from "../../../../src/plugins/types";
import { tables } from "../../../../src/plugins/builtin/paint/data";
import { paintDisk } from "../../../../src/plugins/builtin/paint/disk";

const hash = (c: string) => c.repeat(64);

function context(files: JsonRow[]): DiskContext {
  const taken = new Map<string, string>();
  return {
    channel: { id: 1, name: "art" },
    rows: (_plugin, table) => (table === tables.files ? files : []),
    kept: (url) => (typeof url === "string" && url.startsWith("mwc:") ? url.slice(4) : null),
    fileExtension: (h) => (h === hash("a") ? ".png" : ".jpg"),
    name: (folder, key, wanted) => {
      const id = `${folder.join("/")}|${key}`;
      if (!taken.has(id)) taken.set(id, wanted);
      return taken.get(id)!;
    },
  };
}

describe("paint on disk", () => {
  it("writes each picture's flattened image in its folders, named by its kind of image", async () => {
    const rows = [
      { id: 1, kind: "folder", name: "Sprites", parent_id: null },
      { id: 2, kind: "file", name: "Hero", parent_id: 1, image: `mwc:${hash("a")}` },
      { id: 3, kind: "file", name: "Photo", parent_id: null, image: `mwc:${hash("b")}` },
      { id: 4, kind: "file", name: "Blank", parent_id: null, image: "" },
      { id: 5, kind: "file", name: "Gone", parent_id: null, image: `mwc:${hash("a")}`, deleted: true },
    ] as unknown as JsonRow[];
    expect(await paintDisk.entries(context(rows))).toEqual([
      { path: ["Sprites", "Hero.png"], hash: hash("a") },
      { path: ["Photo.jpg"], hash: hash("b") },
    ]);
  });
});
