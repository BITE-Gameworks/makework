import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createAiNodeHost, createNodeHost, nodeScript } from "../../electron/nodeHost.js";

// Stands in for a node's program: says it is up and what it has, tells back what it hears, and leaves when asked.
function fakeScript() {
  const file = join(mkdtempSync(join(tmpdir(), "node-host-")), "fake.mjs");
  writeFileSync(file, `console.log("Code: ABCD " + process.argv.slice(2).join(" ")); process.send({ code: "ABCD" });
    process.on("message", (m) => (m === "stop" ? process.exit(0) : process.send({ heard: m, own: process.env.OWN }))); setInterval(() => {}, 1000);`);
  return file;
}
const hostOf = (changes: Partial<Parameters<typeof createNodeHost>[0]> = {}) => createNodeHost({
  script: fakeScript(), ready: /Code:/, missing: "This build has no node.", elsewhere: async () => false,
  folder: async () => ({ dir: "/data", here: true }), ...changes,
});

describe("nodes the app runs", () => {
  it("starts the app's AI Node locally and switches its listener in both directions", async () => {
    const host = createAiNodeHost({
      script: fakeScript(), ready: /Code:/, missing: "No AI Node.", folder: async () => ({ dir: "/data", here: true }),
    });
    try {
      await host.setHosting(true);
      await vi.waitFor(() => expect(host.status().log.at(-1)).toBe("Code: ABCD start --data /data"));
      await host.setHosting(true, true);
      await vi.waitFor(() => expect(host.status().log.at(-1)).toBe("Code: ABCD start --data /data --lan"));
      await host.setHosting(true, false);
      await vi.waitFor(() => expect(host.status().log.at(-1)).toBe("Code: ABCD start --data /data --no-lan"));
    } finally {
      await host.setHosting(false);
    }
  });

  it("start in their folder, are known to be up, and stop", async () => {
    const host = hostOf({ args: async () => ["--port", "1"] });
    await host.start();
    await vi.waitFor(() => expect(host.status()).toMatchObject({ running: true, starting: false, info: { code: "ABCD" } }));
    expect(host.status().log[0]).toBe("Code: ABCD start --data /data --port 1");
    await host.stop();
    await vi.waitFor(() => expect(host.status()).toMatchObject({ running: false, error: null }));
  });

  it("take another command and an environment of their own, and hear what the app tells them", async () => {
    const host = hostOf({ command: "search", env: async () => ({ OWN: "yes" }) });
    await host.start();
    await vi.waitFor(() => expect(host.status().running).toBe(true));
    expect(host.status().log[0]).toBe("Code: ABCD search --data /data");
    host.tell({ search: "update" });
    await vi.waitFor(() => expect(host.status().info).toMatchObject({ heard: { search: "update" }, own: "yes" }));
    await host.stop();
    host.tell({ search: "nobody is there" });
  });

  it("leave one started by hand alone", async () => {
    expect(await hostOf({ elsewhere: async () => true }).start()).toMatchObject({ running: false, external: true });
  });

  it("say when the app has none", async () => {
    expect(await hostOf({ script: "/nowhere/node.mjs" }).start()).toMatchObject({ error: "This build has no node." });
  });

  it("wait for their drive, and start when it is connected", async () => {
    let here = false;
    const host = hostOf({ folder: async () => ({ dir: "/data", here }) });
    expect(await host.start()).toMatchObject({ running: false, unreachable: true, error: null });
    here = true;
    await vi.waitFor(() => expect(host.status()).toMatchObject({ running: true, unreachable: false }), { timeout: 8000 });
    await host.stop();
  }, 10_000);

  it("run the copy unpacked beside the app's archive", () => {
    expect(nodeScript("/opt/MakeWork/resources/app.asar", "dist-ainode", "makework-ai.mjs"))
      .toBe("/opt/MakeWork/resources/app.asar.unpacked/dist-ainode/makework-ai.mjs");
  });
});
