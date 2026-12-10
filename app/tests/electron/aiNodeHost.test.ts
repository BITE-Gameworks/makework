import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({ running: false }));
vi.mock("../../electron/aiNode.js", () => ({ localAiNode: async () => (local.running ? { url: "http://localhost:41434", name: "x", token: "t" } : null) }));
import { aiNodeScript, createAiNodeHost } from "../../electron/aiNodeHost.js";

// Stands in for makework-ai.mjs: says it is up, and leaves when asked.
function fakeScript() {
  const file = join(mkdtempSync(join(tmpdir(), "ainode-host-")), "fake.mjs");
  writeFileSync(file, `console.log("Pairing code: ABCD"); process.on("message", (m) => m === "stop" && process.exit(0)); setInterval(() => {}, 1000);`);
  return file;
}

describe("AI Node host", () => {
  it("starts it, knows when it is up, and stops it", async () => {
    const host = createAiNodeHost({ script: fakeScript() });
    await host.start();
    await vi.waitFor(() => expect(host.status()).toMatchObject({ running: true, starting: false }));
    await host.stop();
    expect(host.status()).toMatchObject({ running: false, error: null });
  });

  it("leaves one started by hand alone", async () => {
    local.running = true;
    const host = createAiNodeHost({ script: fakeScript() });
    expect(await host.start()).toMatchObject({ running: false, external: true });
    local.running = false;
  });

  it("says when the app has no AI Node", async () => {
    expect(await createAiNodeHost({ script: "/nowhere/makework-ai.mjs" }).start()).toMatchObject({ error: expect.stringMatching(/no AI Node/) });
  });

  it("runs the copy unpacked beside the app's archive", () => {
    expect(aiNodeScript("/opt/MakeWork/resources/app.asar")).toBe("/opt/MakeWork/resources/app.asar.unpacked/dist-ainode/makework-ai.mjs");
  });
});
