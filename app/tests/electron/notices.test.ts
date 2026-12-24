import { beforeEach, expect, it, vi } from "vitest";

beforeEach(() => vi.resetModules());
const answering = async (error: object | null) => {
  const { noticesAnswer } = await import("../../electron/notices.js");
  const run = vi.fn((_file: string, _args: string[], _options: object, done: (e: object | null) => void) => done(error));
  return { run, ask: (env = {}, platform = "linux") => noticesAnswer(run as never, platform, env) };
};

it("holds notifications back while the desktop's service doesn't answer", async () => {
  const { run, ask } = await answering(new Error("timeout"));
  expect([await ask(), await ask()]).toEqual([false, false]);
  expect(run).toHaveBeenCalledTimes(1);
});

it("lets them through when it answers, can't be asked, or isn't what shows them", async () => {
  expect(await (await answering(null)).ask()).toBe(true);
  vi.resetModules();
  expect(await (await answering({ code: "ENOENT" })).ask()).toBe(true);
  const { run, ask } = await answering(new Error());
  expect([await ask({}, "win32"), await ask({ FLATPAK_ID: "x" })]).toEqual([true, true]);
  expect(run).not.toHaveBeenCalled();
});
