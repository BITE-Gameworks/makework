// What the AI's search for documentation keeps on this device (code/docsBuffer.ts).
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeCaches } from "./fakeCaches";

type Buffer = typeof import("../../../../src/plugins/builtin/code/docsBuffer");
let buffer: Buffer;
// As after a restart: only what is on disk is left.
async function restart() {
  vi.resetModules();
  buffer = await import("../../../../src/plugins/builtin/code/docsBuffer");
}
const day = 24 * 60 * 60_000;
const offline = () => Promise.reject(new Error("offline"));
const never = () => Promise.reject(new Error("asked again"));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("caches", fakeCaches());
  await restart();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("gives what it has, also after a restart", async () => {
  expect(await buffer.kept("page", "https://a.dev/x?y=1", async () => "text")).toBe("text");
  expect(await buffer.kept("page", "https://a.dev/x?y=1", never)).toBe("text");
  await restart();
  expect(await buffer.kept("page", "https://a.dev/x?y=1", never)).toBe("text");
  // Another kind under the same name is something else.
  expect(await buffer.kept("search", "https://a.dev/x?y=1", async () => ["b"])).toEqual(["b"]);
});

it("reads again what is old, and uses the old one without a connection", async () => {
  await buffer.kept("page", "a", async () => "old");
  vi.setSystemTime(Date.now() + 8 * day);
  await restart();
  expect(await buffer.kept("page", "a", offline)).toBe("old");
  expect(await buffer.kept("page", "a", async () => "new")).toBe("new");
  expect(await buffer.kept("page", "a", never)).toBe("new");
  await expect(buffer.kept("page", "b", offline)).rejects.toThrow("offline");
});

it("lets go of what wasn't used for the longest time", async () => {
  await buffer.keep("page", "first", "1");
  await buffer.keep("page", "second", "2");
  await restart();
  await buffer.kept("page", "first", never);
  for (let i = 0; i < buffer.mostKept - 1; i++) await buffer.keep("page", `more ${i}`, "x");
  await restart();
  expect(await buffer.kept("page", "first", never)).toBe("1");
  await expect(buffer.kept("page", "second", offline)).rejects.toThrow("offline");
  expect((await buffer.bufferSize()).pages).toBeLessThanOrEqual(buffer.mostKept);
});

it("tells its size and can be emptied", async () => {
  await buffer.keep("page", "a", "x".repeat(1000));
  await buffer.keep("search", "a", []);
  const { pages, bytes } = await buffer.bufferSize();
  expect(pages).toBe(1);
  expect(bytes).toBeGreaterThan(1000);
  await buffer.clearBuffer();
  expect(await buffer.bufferSize()).toEqual({ pages: 0, bytes: 0 });
  await expect(buffer.kept("page", "a", offline)).rejects.toThrow("offline");
});

it("keeps things for the session where nothing can be stored", async () => {
  for (const missing of [undefined, { open: async () => { throw new Error("blocked"); }, delete: async () => { throw new Error("blocked"); } }]) {
    vi.stubGlobal("caches", missing);
    await restart();
    await buffer.kept("page", "a", async () => "text");
    expect(await buffer.kept("page", "a", never)).toBe("text");
    expect((await buffer.bufferSize()).pages).toBe(1);
    await buffer.clearBuffer();
    expect((await buffer.bufferSize()).pages).toBe(0);
  }
});
