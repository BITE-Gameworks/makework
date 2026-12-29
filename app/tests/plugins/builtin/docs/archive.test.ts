import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { ArchiveWriter, SiteArchive } from "../../../../src/plugins/builtin/docs/clone/archive";
import { Outline } from "../../../../src/plugins/builtin/docs/clone/outline";

const p = (key: string) => ({ key, title: `T ${key}` });
// The rows as an indented list.
const drawn = (rows: ReturnType<Outline["rows"]>) => rows.map((row) => {
  let depth = 0;
  for (let at = row.parent; at !== null; at = rows[at].parent) depth++;
  return `${"  ".repeat(depth)}${row.title}${row.key === null ? ":" : ""}`;
});

describe("the page list", () => {
  it("follows the site's menu, with its labels, and drops what wasn't cloned", () => {
    const outline = new Outline();
    outline.addMenu([
      { key: null, title: "Start", parent: null }, { key: "a/one", title: "One", parent: 0 }, { key: "a/two", title: "Two", parent: 1 },
      { key: null, title: "Empty", parent: null }, { key: "a/gone", title: "Gone", parent: 3 },
    ]);
    expect(drawn(outline.rows([p("a"), p("a/one"), p("a/two")], "a"))).toEqual(["T a", "Start:", "  One", "    Two"]);
  });

  it("adds what later pages' menus unfold", () => {
    const outline = new Outline();
    outline.addMenu([{ key: "a/b", title: "B", parent: null }, { key: "a/c", title: "C", parent: null }]);
    outline.addMenu([{ key: "a/b", title: "B", parent: null }, { key: "a/b/x", title: "X", parent: 0 }, { key: "a/c", title: "C", parent: null }]);
    expect(drawn(outline.rows([p("a/c"), p("a/b/x"), p("a/b")], "a/b"))).toEqual(["B", "  X", "C"]);
  });

  it("puts pages no menu names under the page their address is below", () => {
    expect(drawn(new Outline().rows([p("a.dev"), p("a.dev/x"), p("a.dev/x/y/z"), p("a.dev/w")], "a.dev")))
      .toEqual(["T a.dev", "T a.dev/x", "  T a.dev/x/y/z", "T a.dev/w"]);
  });
});

describe("the archive", () => {
  const info = { url: "https://a.dev/", title: "A", scope: "site" as const, made: "2026-12-29T00:00:00.000Z", moved: { "a.dev/old": "a.dev" } };

  it("gives back the pages and files it was given", async () => {
    const writer = new ArchiveWriter();
    writer.add("pages/index.md", "# Hé");
    writer.add("pages/index.html", "<h1>Hé</h1>");
    writer.add("assets/p1.png", new Uint8Array([1, 2, 3]), true);
    writer.add("assets/p1.png", new Uint8Array([9]), true);
    expect(writer.size).toBeGreaterThan(0);
    const blob = writer.finish({ ...info, pages: [{ title: "Home", parent: null, key: "a.dev", url: "https://a.dev/", file: "pages/index", html: true, styles: [{ file: "assets/s1.css", media: "screen" }] }] });
    const site = await SiteArchive.open(blob);
    expect(site.info).toMatchObject({ ...info, pages: [{ title: "Home", file: "pages/index", styles: [{ file: "assets/s1.css", media: "screen" }] }] });
    expect(site.text("pages/index.html")).toBe("<h1>Hé</h1>");
    expect(site.file("assets/p1.png")).toEqual(new Uint8Array([1, 2, 3]));
    expect(site.file("assets/none.png")).toBeNull();
    expect([...site.texts()]).toEqual([["pages/index", "# Hé"]]);
    expect(site.pageAt("a.dev/old")?.title).toBe("Home");
    expect(site.pageAt("a.dev/nowhere")).toBeNull();
  });

  it("refuses what isn't a site, and one from a newer app", async () => {
    const zip = (files: Record<string, string>) => new Blob([zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))) as BlobPart]);
    await expect(SiteArchive.open(new Blob(["hello"]))).rejects.toThrow(/can't be read/);
    await expect(SiteArchive.open(zip({ "a.txt": "" }))).rejects.toThrow(/can't be read/);
    await expect(SiteArchive.open(zip({ "site.json": JSON.stringify({ format: 99, url: "https://a.dev", pages: [] }) }))).rejects.toThrow(/newer version/);
  });

  it("takes only addresses on the web", async () => {
    const zip = (url: string, page: string) => new Blob([zipSync({ "site.json": strToU8(JSON.stringify({ format: 1, url, pages: [{ title: "A", parent: null, key: "a", url: page, file: "pages/a" }] })) }) as BlobPart]);
    await expect(SiteArchive.open(zip("javascript:alert(1)", "https://a.dev"))).rejects.toThrow(/can't be read/);
    const site = await SiteArchive.open(zip("https://a.dev", "file:///etc/passwd"));
    expect(site.info.pages).toEqual([{ title: "A", parent: null }]);
    expect(site.pageAt("a")).toBeNull();
  });

  it("takes no page from under itself or a later one", async () => {
    const pages = [{ title: "A", parent: 0 }, { title: "B", parent: 5 }, { title: "C", parent: 0 }, { title: 4, parent: "x" }];
    const zip = new Blob([zipSync({ "site.json": strToU8(JSON.stringify({ format: 1, url: "https://a.dev", pages })) }) as BlobPart]);
    expect((await SiteArchive.open(zip)).info.pages.map((page) => page.parent)).toEqual([null, null, 0, null]);
  });
});
