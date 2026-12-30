import { strToU8, zipSync } from "fflate";
import { expect, it } from "vitest";
import { archiveEntries } from "../../src/core/archiveEntries";

it("reads a .zip stored inside another whole, beside a compressed entry", async () => {
  const inner = zipSync({ "inside.txt": strToU8("nested") });
  const bytes = zipSync({ "content/a": [inner, { level: 0 }], "channel.json": [strToU8("{}".repeat(500)), { level: 6 }] }, { comment: "archive" });
  const found = new Map<string, Uint8Array>();
  for await (const entry of archiveEntries(new Blob([bytes as BlobPart]))) found.set(entry.name, new Uint8Array(await (await entry.blob()).arrayBuffer()));
  expect(found.get("content/a")).toEqual(new Uint8Array(inner));
  expect(new TextDecoder().decode(found.get("channel.json"))).toBe("{}".repeat(500));
});

it("refuses a .zip that was cut off", async () => {
  const bytes = zipSync({ "channel.json": strToU8("{}") });
  await expect(archiveEntries(new Blob([bytes.slice(0, -1) as BlobPart])).next()).rejects.toThrow("could not be read");
});
