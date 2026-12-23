import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings: Record<string, unknown> = {};
const stored = new Map<string, unknown>();
vi.mock("../../../../src/plugins/builtin/code/settings", () => ({ codeSetting: (key: string) => settings[key] }));
vi.mock("../../../../src/core/storage", () => ({
  readJson: (key: string, fallback: unknown) => (stored.has(key) ? stored.get(key) : fallback),
  writeJson: (key: string, value: unknown) => stored.set(key, value),
}));

describe("language features while coding", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    for (const key of Object.keys(settings)) delete settings[key];
  });
  afterEach(() => vi.useRealTimers());

  it("stop after the idle time without coding and start with the next key", async () => {
    settings.idle = "5";
    const { codingIdle, noteActivity } = await import("../../../../src/plugins/builtin/code/activity");
    noteActivity("w:1");
    vi.advanceTimersByTime(4 * 60_000);
    expect(codingIdle()).toBe(false);
    noteActivity("w:1");
    vi.advanceTimersByTime(4 * 60_000);
    expect(codingIdle()).toBe(false);
    vi.advanceTimersByTime(60_000 + 1000);
    expect(codingIdle()).toBe(true);
    noteActivity("w:1");
    expect(codingIdle()).toBe(false);
  });

  it("stop a channel's servers once nobody codes in it, while coding goes on elsewhere", async () => {
    settings.idle = "5";
    const { channelIdle, codingIdle, forgetChannel, noteActivity } = await import("../../../../src/plugins/builtin/code/activity");
    noteActivity("w:1");
    for (let minute = 0; minute < 6; minute++) {
      vi.advanceTimersByTime(60_000);
      noteActivity("w:2");
    }
    vi.advanceTimersByTime(1000);
    expect(channelIdle("w:1")).toBe(true);
    expect(channelIdle("w:2")).toBe(false);
    expect(codingIdle()).toBe(false);
    noteActivity("w:1");
    expect(channelIdle("w:1")).toBe(false);
    vi.advanceTimersByTime(6 * 60_000);
    expect(channelIdle("w:1")).toBe(true);
    expect(channelIdle("w:2")).toBe(true);
    expect(codingIdle()).toBe(true);
    forgetChannel("w:1");
    expect(channelIdle("w:1")).toBe(false);
  });

  it("follow a new idle time in every channel", async () => {
    settings.idle = "5";
    const { channelIdle, idleTimeChanged, noteActivity } = await import("../../../../src/plugins/builtin/code/activity");
    noteActivity("w:1");
    vi.advanceTimersByTime(60_000);
    settings.idle = "2";
    idleTimeChanged();
    vi.advanceTimersByTime(60_000 + 1000);
    expect(channelIdle("w:1")).toBe(true);
  });

  it("never stop when the setting says never, and default to ten minutes", async () => {
    const { idleTime } = await import("../../../../src/plugins/builtin/code/activity");
    expect(idleTime("never")).toBeNull();
    expect(idleTime(undefined)).toBe(10 * 60_000);
    expect(idleTime("30")).toBe(30 * 60_000);
    settings.idle = "never";
    const { codingIdle, noteActivity } = await import("../../../../src/plugins/builtin/code/activity");
    noteActivity("w:1");
    vi.advanceTimersByTime(24 * 60 * 60_000);
    expect(codingIdle()).toBe(false);
  });

  it("keep each channel's switch on this device", async () => {
    const { featuresOn, setFeaturesOn } = await import("../../../../src/plugins/builtin/code/activity");
    expect(featuresOn("w:1")).toBe(true);
    setFeaturesOn("w:1", false);
    expect(featuresOn("w:1")).toBe(false);
    expect(featuresOn("w:2")).toBe(true);
    vi.resetModules();
    const again = await import("../../../../src/plugins/builtin/code/activity");
    expect(again.featuresOn("w:1")).toBe(false);
  });
});
