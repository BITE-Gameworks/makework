// The docs plugin of a workspace that has it as its package registers it, with every table of its manifest.
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import manifest from "../../../../src/plugins/builtin/docs/manifest.json";
import type { ClientPlugin } from "../../../../src/plugins/types";
import { MockBackend } from "../../../../src/system/backend";
import { declaredManifestFromRow, declaredPlugin, resolveDeclared } from "../../../../src/system/declared";

export function docsApi() {
  const declared = declaredManifestFromRow({ plugin_id: "docs", manifest: JSON.stringify(resolveDeclared({ manifest } as unknown as ClientPlugin)) });
  const backend = new MockBackend();
  backend.load(declaredPlugin(declared!));
  return new ApiClient(new MockTransport(backend, 0)).plugin("docs");
}
