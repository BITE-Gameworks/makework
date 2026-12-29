import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import { docs } from "../../../../src/system/docs";
import type { ClientPlugin } from "../../../../src/plugins/types";
import manifest from "../../../../src/plugins/builtin/docs/manifest.json";
import { addPage, listPages } from "../../../../src/plugins/builtin/docs/data";
import { addSite, listSites, removeSite, replaceSite, restoreSite, siteTarget, targetSite } from "../../../../src/plugins/builtin/docs/sites";

const ref = (letter: string) => `mwc:${letter.repeat(64)}`;
const react = { url: "https://react.dev/learn", title: "React", scope: "section" as const, pages: 90 };

function setup() {
  const declared = declaredManifestFromRow({ plugin_id: "docs", manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) });
  const backend = new MockBackend();
  backend.load(declaredPlugin(declared!));
  return new ApiClient(new MockTransport(backend, 0)).plugin("docs");
}

describe("saved sites", () => {
  it("keeps one row for a site beside the channel's pages", async () => {
    const api = setup();
    await addPage(api, 1, 1, null, "Guide");
    const id = await addSite(api, 1, react, { url: ref("a"), size: 5_000_000 });
    await addSite(api, 1, { ...react, url: "https://vite.dev/guide/", title: "Vite" }, { url: ref("b"), size: 10 });
    expect(await listPages(api, 1)).toHaveLength(1);
    expect((await listSites(api, 1))!.map((s) => s.title)).toEqual(["React", "Vite"]);
    expect((await listSites(api, 1))![0]).toMatchObject({ id, ...react, archive: ref("a"), size: 5_000_000 });
    expect(await listSites(api, 2)).toEqual([]);

    await replaceSite(api, id, { ...react, pages: 95 }, { url: ref("c"), size: 6 });
    expect((await listSites(api, 1))![0]).toMatchObject({ id, pages: 95, archive: ref("c") });
  });

  it("keeps a deleted site's content for a month, and brings it back whole", async () => {
    const api = setup();
    const id = await addSite(api, 1, react, { url: ref("a"), size: 1 });
    await removeSite(api, id);
    expect(await listSites(api, 1)).toEqual([]);
    const [row] = await api.read("docs_sites", { id });
    expect(Date.parse(String(row.content_until)) - Date.now()).toBeGreaterThan(29 * 24 * 60 * 60 * 1000);
    await expect(replaceSite(api, id, react, { url: ref("b"), size: 1 })).rejects.toThrow(/deleted/);
    await restoreSite(api, id);
    expect(await listSites(api, 1)).toHaveLength(1);
    expect((await api.read("docs_sites", { id }))[0].content_until).toBeNull();
  });

  it("says when the workspace's plugin is from before them", async () => {
    const backend = new MockBackend();
    backend.load(docs);
    const api = new ApiClient(new MockTransport(backend, 0)).plugin("docs");
    expect(await listSites(api, 1)).toBeNull();
    await expect(addSite(api, 1, react, { url: ref("a"), size: 1 })).rejects.toThrow(/older version/);
  });

  it("links to a site and to its pages", () => {
    expect(targetSite(siteTarget(7))).toEqual({ id: 7, key: null });
    expect(targetSite(siteTarget(7, "react.dev/learn"))).toEqual({ id: 7, key: "react.dev/learn" });
    expect(targetSite({ kind: "page", id: 7 })).toBeNull();
    expect(targetSite({ kind: "site", id: "x" })).toBeNull();
  });

  it("gives no address that isn't on the web", async () => {
    const api = setup();
    await addSite(api, 1, react, { url: ref("a"), size: 1 });
    const [site] = (await listSites(api, 1))!;
    await api.update("docs_sites", { url: "javascript:alert(1)" }, { id: site.id });
    expect((await listSites(api, 1))![0]).toMatchObject({ title: "React", url: "" });
  });
});
