import { beforeEach, describe, expect, it } from "vitest";
import { ApiClient, type PluginClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import type { ClientPlugin, ShareContext, StoredFile } from "../../../../src/plugins/types";
import manifest from "../../../../src/plugins/builtin/socials/manifest.json";
import { loadSocials, readWith } from "../../../../src/plugins/builtin/socials/model";
import { socialsShare } from "../../../../src/plugins/builtin/socials/share";

const channel = 5;
let api: PluginClient;
let cancelled: string;
const context = () => ({
  api, channel: { id: channel, name: "socials" }, users: { me: () => 1 },
  files: {
    upload: async (file: File, post: (stored: StoredFile) => Promise<unknown>) =>
      file.name === cancelled ? null : post({ url: `mwfile:${file.name}`, name: file.name, mime: file.type, size: file.size, thumb: null, width: 1080, height: 1920 }),
  },
}) as unknown as ShareContext;
const posts = async () => (await loadSocials(readWith(api), channel, () => false)).posts;
const file = (name: string, type: string) => ({ file: new File(["x"], name, { type }) });

describe("Send to socials", () => {
  beforeEach(() => {
    cancelled = "";
    const backend = new MockBackend();
    backend.load(declaredPlugin(declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) })!));
    api = new ApiClient(new MockTransport(backend)).plugin("socials");
  });

  it("starts a draft with a video from another channel", async () => {
    await socialsShare.receive({ kind: "files", files: [file("Trailer.mp4", "video/mp4")], title: "Trailer" }, context());
    const [post] = await posts();
    expect(post).toMatchObject({ title: "Trailer", text: "", targets: [] });
    expect(post!.media).toMatchObject([{ name: "Trailer.mp4", mime: "video/mp4", width: 1080, height: 1920 }]);
  });

  it("keeps the order of several pictures", async () => {
    await socialsShare.receive({ kind: "files", files: [file("a.png", "image/png"), file("b.jpg", "image/jpeg")] }, context());
    expect((await posts())[0]!.media.map((m) => m.name)).toEqual(["a.png", "b.jpg"]);
  });

  it("saves nothing for other files or a cancelled one", async () => {
    await expect(socialsShare.receive({ kind: "files", files: [file("a.svg", "image/svg+xml")] }, context())).rejects.toThrow("pictures and videos only");
    cancelled = "b.png";
    await expect(socialsShare.receive({ kind: "files", files: [file("a.png", "image/png"), file("b.png", "image/png")] }, context())).rejects.toThrow("Cancelled");
    expect(await posts()).toEqual([]);
  });

  it("still takes text and links", async () => {
    await socialsShare.receive({ kind: "link", url: "https://example.com", title: "Site" }, context());
    expect((await posts())[0]!.text).toBe("Site\nhttps://example.com");
  });
});
