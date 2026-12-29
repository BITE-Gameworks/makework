import { afterEach, describe, expect, it, vi } from "vitest";

async function mode(phone: boolean, stored: string | null) {
  vi.resetModules();
  vi.stubGlobal("localStorage", { getItem: () => stored });
  vi.stubGlobal("matchMedia", () => ({ matches: phone }));
  vi.stubGlobal("screen", phone ? { width: 412, height: 915 } : { width: 1920, height: 1080 });
  return import("../../src/core/lightMode");
}

describe("lightweight mode", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is on by default on phones only, and the member's choice wins", async () => {
    expect((await mode(true, null)).lightMode()).toBe(true);
    expect((await mode(false, null)).lightMode()).toBe(false);
    expect((await mode(true, "false")).lightMode()).toBe(false);
    expect((await mode(false, "true")).lightMode()).toBe(true);
  });

  it("loads chat, voice and tasks and leaves the rest out", async () => {
    const { typeLoads } = await mode(true, null);
    expect(["chat", "voice", "tasks", "docs", "design", "files"].filter(typeLoads)).toEqual(["chat", "voice", "tasks"]);
    expect((await mode(false, null)).typeLoads("docs")).toBe(true);
  });
});
