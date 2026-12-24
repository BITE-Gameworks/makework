import { expect, it } from "vitest";
import { newerItem, sourceRows } from "../../../../src/plugins/builtin/media/sources";
import type { SourceItem } from "../../../../src/plugins/types";

const item = (id: number, parentId: number | null, name: string, kind: SourceItem["kind"] = "file"): SourceItem =>
  ({ id, parentId, kind, name, mime: "", size: 1, url: kind === "file" ? `mwc:${id}` : "" });
const items = [item(1, null, "Music", "folder"), item(2, 1, "Loops", "folder"), item(3, 2, "drum.wav"), item(4, null, "Pictures", "folder"), item(5, 4, "sky.png"), item(6, null, "door.wav")];
const wav = (i: SourceItem) => i.name.endsWith(".wav");
const names = (open: number[], query = "") => sourceRows(items, wav, (id) => open.includes(id), query).map((r) => `${r.depth} ${r.item.name}`);

it("lists usable files, in the folders that hold any", () => {
  expect(names([])).toEqual(["0 Music", "0 door.wav"]);
  expect(names([1, 2])).toEqual(["0 Music", "1 Loops", "2 drum.wav", "0 door.wav"]);
  expect(names([], "DRUM")).toEqual(["0 Music", "1 Loops", "2 drum.wav"]);
});

it("follows a file's new version unless locked, and keeps the last when it is gone", () => {
  const at = (found: SourceItem | null | undefined, locked = false) =>
    newerItem({ linkedItem: () => found }, { url: "mwc:old", link: { channelId: 1, itemId: 3, locked } })?.url;
  expect(at(items[2])).toBe("mwc:3");
  expect(at(items[2], true)).toBeUndefined();
  expect(at(null)).toBeUndefined();
  expect(at(undefined)).toBeUndefined();
});
