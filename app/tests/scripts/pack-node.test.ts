import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS script without types
import { nodePackage } from "../../scripts/node-package.mjs";
// @ts-expect-error plain JS script without types
import { expectedHash, newestRuntime, pinnedPackage, runtimeFile, runtimeMajor } from "../../scripts/pack-node.mjs";

const appFile = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"));

describe("packing the node", () => {
  it("installs the locked versions, so mediasoup's JavaScript matches the worker built from the lock", () => {
    const lock = appFile("package-lock.json");
    const pkg = pinnedPackage(nodePackage(appFile("package.json")), lock);
    expect(pkg.dependencies.mediasoup).toBe(lock.packages["node_modules/mediasoup"].version);
    expect(pkg.dependencies.maxmind).toBe(lock.packages["node_modules/maxmind"].version);
    expect(pkg.dependencies["node-domexception"]).toBe("file:vendor/node-domexception");
  });

  it("takes the newest release of the chosen Node.js major", () => {
    const index = [{ version: "v25.1.0" }, { version: "v24.9.0" }, { version: "v24.11.1" }, { version: "v24.11.0" }, { version: "v22.20.0" }];
    expect(newestRuntime(index, 24)).toBe("v24.11.1");
  });

  it("refuses an index without that major", () => {
    expect(() => newestRuntime([{ version: "v22.1.0" }], 24)).toThrow("no Node.js 24");
  });

  it("carries a Node.js the node runs on", () => {
    const least = Number(/\d+/.exec(nodePackage(appFile("package.json")).engines.node)?.[0]);
    expect(runtimeMajor).toBeGreaterThanOrEqual(least);
  });

  it("finds a file's hash in SHASUMS256.txt, and only that file's", () => {
    const hash = "a".repeat(64);
    const shasums = [
      `${"b".repeat(64)}  node-v24.11.1-linux-x64.tar.gz`,
      `${hash}  ${runtimeFile("v24.11.1", "x64")}`,
      `${"c".repeat(64)}  node-v24.11.1-linux-arm64.tar.xz`,
    ].join("\n");
    expect(expectedHash(shasums, "node-v24.11.1-linux-x64.tar.xz")).toBe(hash);
    expect(() => expectedHash(shasums, "node-v24.11.1-linux-s390x.tar.xz")).toThrow("no hash");
  });
});
