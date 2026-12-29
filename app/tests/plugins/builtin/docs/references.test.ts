// What a Write channel hands to other channels (docs/references.ts): its pages and saved sites as they are now.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../../../../src/api/client";
import { ArchiveWriter, type SitePage } from "../../../../src/plugins/builtin/docs/clone/archive";
import { addPage, removePages, updatePage } from "../../../../src/plugins/builtin/docs/data";
import { docsReferences } from "../../../../src/plugins/builtin/docs/references";
import { addSite, removeSite, replaceSite } from "../../../../src/plugins/builtin/docs/sites";
import type { ReferenceFrom, ReferenceItem } from "../../../../src/plugins/types";
import { docsApi } from "./docsApi";

const page = (key: string, title: string, parent: number | null = null): SitePage => ({ title, parent, key, url: `https://${key}`, file: `pages/${key.replaceAll("/", "_")}` });
function archive(pages: SitePage[], texts: Record<string, string>): Blob {
  const writer = new ArchiveWriter();
  for (const { key, file } of pages) if (key && file) writer.add(`${file}.md`, texts[key] ?? "");
  return writer.finish({ url: "https://react.dev/learn", title: "React", scope: "section", made: "", pages, moved: { "react.dev/old": "react.dev/learn" } });
}

let api: ReturnType<ApiClient["plugin"]>;
let stored: Map<string, Blob>;
let letter = "a";
const content = vi.fn(async (ref: string) => stored.get(ref) ?? null);
const from = (channelId = 1): ReferenceFrom => ({ channelId, read: (table, where) => api.read(table, where), content });
// Each archive has content of its own, as sites stay open by it.
function store(blob: Blob): { url: string; size: number } {
  letter = String.fromCharCode(letter.charCodeAt(0) + 1);
  const url = `mwc:${letter.repeat(64)}`;
  stored.set(url, blob);
  return { url, size: blob.size };
}
const drawn = (items: ReferenceItem[]) => items.map((i) => `${i.parentId ?? "-"} ${i.id} ${i.title}${i.text ? ` (${i.size})` : ""}${i.more ? " ..." : ""}`);
const react = { url: "https://react.dev/learn", title: "React", scope: "section" as const, pages: 2 };

beforeEach(() => {
  api = docsApi();
  stored = new Map();
  content.mockClear();
});

describe("a Write channel's pages for other channels", () => {
  it("come in the channel's order, each after the page it is in", async () => {
    const guide = await addPage(api, 1, 1, null, "Guide", "# Guide 🎲");
    const notes = await addPage(api, 1, 1, null, "Notes");
    const setup = await addPage(api, 1, 1, guide, "Setup", "abc");
    await addPage(api, 1, 2, null, "Elsewhere");
    expect(drawn(await docsReferences.list(from()))).toEqual([
      `- page:${guide} Guide (12)`, `page:${guide} page:${setup} Setup (3)`, `- page:${notes} Notes (0)`,
    ]);
  });

  it("are read as they are now, and are gone once deleted", async () => {
    const id = await addPage(api, 1, 1, null, "Guide", "one 🎲");
    expect(await docsReferences.read(from(), `page:${id}`)).toEqual({ title: "Guide", text: "one 🎲" });
    await updatePage(api, 1, id, { title: "Manual", body: "two" });
    expect(await docsReferences.read(from(), `page:${id}`)).toEqual({ title: "Manual", text: "two" });
    // Another channel's page isn't this one's to give.
    expect(await docsReferences.read(from(2), `page:${id}`)).toBeNull();
    await removePages(api, [id]);
    expect(await docsReferences.read(from(), `page:${id}`)).toBeNull();
    expect(await docsReferences.list(from())).toEqual([]);
  });

  it("open with the link they are named by", () => {
    expect(docsReferences.link("page:12")).toEqual({ kind: "page", id: "12" });
    expect(docsReferences.link("site:7:react.dev/learn")).toEqual({ kind: "site", id: "7:react.dev/learn" });
  });
});

describe("a saved site for other channels", () => {
  const pages = [page("react.dev/learn", "Quick start"), { title: "Hooks", parent: null }, page("react.dev/hooks/state", "useState", 1)];
  const texts = { "react.dev/learn": "# Quick start\n\nHé", "react.dev/hooks/state": "# useState" };

  it("is one item until its pages are asked for", async () => {
    const id = await addSite(api, 1, react, store(archive(pages, texts)));
    expect(drawn(await docsReferences.list(from()))).toEqual([`- site:${id} React ...`]);
    expect(content).not.toHaveBeenCalled();
    expect(drawn(await docsReferences.list(from(), `site:${id}`))).toEqual([
      `- site:${id}:react.dev/learn Quick start (18)`, `- site:${id}:#1 Hooks`, `site:${id}:#1 site:${id}:react.dev/hooks/state useState (10)`,
    ]);
    // Its pages are read from the copy that is open.
    expect(await docsReferences.read(from(), `site:${id}:react.dev/hooks/state`)).toEqual({ title: "React: useState", text: "# useState", web: "https://react.dev/hooks/state" });
    expect(await docsReferences.read(from(), `site:${id}:react.dev/old`)).toMatchObject({ title: "React: Quick start" });
    expect(content).toHaveBeenCalledTimes(1);
  });

  it("has no text itself, and none for labels and pages it no longer has", async () => {
    const id = await addSite(api, 1, react, store(archive(pages, texts)));
    expect(await docsReferences.read(from(), `site:${id}`)).toBeNull();
    expect(await docsReferences.read(from(), `site:${id}:#1`)).toBeNull();
    expect(await docsReferences.read(from(), `site:${id}:react.dev/gone`)).toBeNull();
    await removeSite(api, id);
    expect(await docsReferences.read(from(), `site:${id}:react.dev/learn`)).toBeNull();
    expect(await docsReferences.list(from(), `site:${id}`)).toEqual([]);
  });

  it("follows an update of the site", async () => {
    const id = await addSite(api, 1, react, store(archive(pages, texts)));
    expect((await docsReferences.read(from(), `site:${id}:react.dev/learn`))!.text).toContain("Hé");
    await replaceSite(api, id, react, store(archive(pages, { ...texts, "react.dev/learn": "# New" })));
    expect((await docsReferences.read(from(), `site:${id}:react.dev/learn`))!.text).toBe("# New");
  });

  it("says when its pages can't be had now, and has them once they can", async () => {
    const archived = store(archive(pages, texts));
    const id = await addSite(api, 1, react, archived);
    const blob = stored.get(archived.url)!;
    stored.clear();
    await expect(docsReferences.list(from(), `site:${id}`)).rejects.toThrow(/React aren't on this device/);
    await expect(docsReferences.read(from(), `site:${id}:react.dev/learn`)).rejects.toThrow(/aren't on this device/);
    stored.set(archived.url, blob);
    expect(await docsReferences.list(from(), `site:${id}`)).toHaveLength(3);
  });

  it("gives each page once, however it was written", async () => {
    const twice = [page("a.dev/x", "One"), page("a.dev/x", "Two"), { title: "", parent: 0 }];
    const id = await addSite(api, 1, react, store(archive(twice, {})));
    expect(drawn(await docsReferences.list(from(), `site:${id}`))).toEqual([
      `- site:${id}:a.dev/x One (0)`, `- site:${id}:#1 Two`, `site:${id}:a.dev/x site:${id}:#2 Untitled`,
    ]);
  });
});
