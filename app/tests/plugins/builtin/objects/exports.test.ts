import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";
import type { ClientPlugin } from "../../../../src/plugins/types";
import manifest from "../../../../src/plugins/builtin/objects/manifest.json";
import { addObject, addType, loadCatalog, readWith } from "../../../../src/plugins/builtin/objects/data";
import { objectExports } from "../../../../src/plugins/builtin/objects/model";

function setup() {
  const declared = declaredManifestFromRow({ manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) });
  const backend = new MockBackend();
  backend.load(declaredPlugin(declared!));
  return new ApiClient(new MockTransport(backend)).plugin("objects");
}

describe("objects exports", () => {
  it("offers every object of the channel as an image export", async () => {
    const api = setup();
    const item = (await addType(api, 1, "Item")).id;
    const sword = await addObject(api, item, "Iron Sword");
    await addObject(api, (await addType(api, 2, "Other")).id, "Elsewhere");
    expect(objectExports(await loadCatalog(readWith(api), 1))).toEqual([{ id: sword.id, name: "Iron Sword", kinds: ["image"] }]);
  });
});
