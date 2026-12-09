import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import type { ClientPlugin } from "../../../../src/plugins/types";
import manifest from "../../../../src/plugins/builtin/bookmarks/manifest.json";
import {
  addLink, addList, addNote, addTag, editBookmark, loadLibrary, removeBookmarks, removeTag, restoreBookmarks, setInList, setPreview,
  setTags, tagByNames,
} from "../../../../src/plugins/builtin/bookmarks/data";
import { linkFrom, matcher } from "../../../../src/plugins/builtin/bookmarks/model";

// The tables as every member's app serves them: from the workspace's registration of the plugin, without its code.
function setup() {
  const declared = declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) });
  const backend = new MockBackend();
  backend.load(declaredPlugin(declared!));
  return new ApiClient(new MockTransport(backend)).plugin("bookmarks");
}

describe("bookmarks data", () => {
  it("keeps links and notes, with previews, tags and lists, and finds them", async () => {
    const api = setup();
    const link = (await addLink(api, 1, "example.com/game-feel")).id;
    await expect(addLink(api, 1, "https://example.com/game-feel")).rejects.toThrow(/already saved/);
    const note = (await addNote(api, 1, "Try **coyote time** for jumps")).id;
    await setPreview(api, link, { title: "Game feel", description: "Juice it", excerpt: "Screen shake and hit stop", site: "Example", image: "", icon: "" });
    const art = (await addTag(api, 1, "#Art")).id;
    await setTags(api, link, [art], true);
    expect(await tagByNames(api, note, ["platformer", "art", "not a tag!"], { create: true, auto: true })).toEqual(["platformer", "art"]);
    const later = (await addList(api, 1, "Read later")).id;
    await setInList(api, later, [link], true);
    await editBookmark(api, note, { favorite: true });

    let library = await loadLibrary(api, 1);
    const byTitle = (q: string) => library.items.filter(matcher(library, q)).map((b) => b.id);
    expect(library.items.find((b) => b.id === link)).toMatchObject({ url: "https://example.com/game-feel", title: "Game feel", fetched: "ok", listIds: [later] });
    expect(library.items.find((b) => b.id === note)).toMatchObject({ autoTagIds: library.items.find((b) => b.id === note)!.tagIds });
    expect(byTitle("#art")).toEqual([note, link]);
    expect(byTitle("#art -is:starred")).toEqual([link]);
    expect(byTitle("shake")).toEqual([link]);
    expect(byTitle("site:example.com coyote")).toEqual([]);

    await removeTag(api, art);
    await removeBookmarks(api, [note]);
    library = await loadLibrary(api, 1);
    expect(library.items.map((b) => b.id)).toEqual([link]);
    expect(library.items[0].tagIds).toEqual([]);
    await restoreBookmarks(api, [note]);
    expect((await loadLibrary(api, 1)).items).toHaveLength(2);
  });

  it("takes web addresses only", () => {
    expect(linkFrom("example.com")).toBe("https://example.com/");
    expect(linkFrom("http://a.io/x?y=1")).toBe("http://a.io/x?y=1");
    expect(linkFrom("javascript:alert(1)")).toBeNull();
    expect(linkFrom("just some words")).toBeNull();
  });
});
