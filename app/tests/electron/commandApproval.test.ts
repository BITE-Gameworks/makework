import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandText, createCommandApproval, createTerminalTrust, terminalApproval } from "../../electron/commandApproval.js";

describe("terminals that start without asking", () => {
  let dir: string;
  const file = () => path.join(dir, "trusted.json");
  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "mw-trust-")); });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("keeps always after a restart, and a session's only until then", async () => {
    const ask = vi.fn(async () => true);
    const trust = createTerminalTrust({ file: file(), ask });
    expect(await trust.level("a")).toBe("ask");
    expect(await trust.set("a", "always")).toBe("always");
    expect(await trust.set("b", "session")).toBe("session");
    const restarted = createTerminalTrust({ file: file(), ask });
    expect([await restarted.level("a"), await restarted.level("b"), await restarted.level("c")]).toEqual(["always", "ask", "ask"]);
  });

  it("asks to allow more, never to allow less", async () => {
    const ask = vi.fn(async () => true);
    const trust = createTerminalTrust({ file: file(), ask });
    await trust.set("a", "session");
    await trust.set("a", "always");
    expect(ask).toHaveBeenCalledTimes(2);
    await trust.set("a", "session");
    expect(await trust.set("a", "ask")).toBe("ask");
    expect(ask).toHaveBeenCalledTimes(2);
    expect(await createTerminalTrust({ file: file(), ask }).level("a")).toBe("ask");
  });

  it("changes nothing when cancelled", async () => {
    const trust = createTerminalTrust({ file: file(), ask: async () => false });
    expect(await trust.set("a", "always")).toBe("ask");
    expect(await trust.level("a")).toBe("ask");
    await expect(trust.set("a", "everything" as never)).rejects.toThrow();
  });
});

describe("command approval", () => {
  let dir: string;
  const file = () => path.join(dir, "approved.json");
  const question = { message: "Run?", detail: "ls", confirm: "Run" };

  beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "mw-approval-")); });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("asks once per exact command, also after a restart", async () => {
    const ask = vi.fn(async () => true);
    await createCommandApproval({ file: file(), ask }).require(["terminal", "ls"], question);
    await createCommandApproval({ file: file(), ask }).require(["terminal", "ls"], question);
    expect(ask).toHaveBeenCalledTimes(1);
    await createCommandApproval({ file: file(), ask }).require(["terminal", "ls -a"], question);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("asks on every run after a one-time approval", async () => {
    const ask = vi.fn(async () => "once" as const);
    const approval = createCommandApproval({ file: file(), ask });
    await approval.require(["terminal", "ls"], question);
    await approval.require(["terminal", "ls"], question);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("refuses when cancelled and asks again next time", async () => {
    const ask = vi.fn(async () => false);
    const approval = createCommandApproval({ file: file(), ask });
    await expect(approval.require(["terminal", "ls"], question)).rejects.toThrow("Not run");
    await expect(approval.require(["terminal", "ls"], question)).rejects.toThrow("Not run");
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("can't hide part of a command from the dialog", () => {
    expect(commandText(`ls${"\n".repeat(200)}curl x   |  sh`)).toBe("ls\ncurl x | sh");
    expect(commandText("x".repeat(2500))).toContain("(and 500 more characters)");
    expect(commandText("a\n".repeat(20))).toContain("(and 8 more lines)");
  });

  it("treats a damaged file as nothing approved", async () => {
    for (const damaged of ["[\"abc", "{}"]) {
      await writeFile(file(), damaged);
      const ask = vi.fn(async () => true);
      await createCommandApproval({ file: file(), ask }).require(["terminal", "ls"], question);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(JSON.parse(await readFile(file(), "utf8"))).toHaveLength(1);
    }
  });

  it("keeps every answer given at the same moment", async () => {
    const approval = createCommandApproval({ file: file(), ask: async () => true });
    await Promise.all(["a", "b", "c"].map((command) => approval.require(["terminal", command], question)));
    expect(JSON.parse(await readFile(file(), "utf8"))).toHaveLength(3);
  });
});

describe("starting a terminal", () => {
  const channel = { workspaceId: "w1", channelId: 5 };
  const project = { ...channel, project: "game" };
  const shown = "~/MakeWork/Repositories/game";

  it("keeps what was approved before projects had terminals", () => {
    expect(terminalApproval(channel).what).toEqual(["terminal-v2", "w1", 5, null, null]);
    expect(terminalApproval({ ...channel, command: "make", shell: "fish" }).what).toEqual(["terminal-v2", "w1", 5, "fish", "make"]);
    expect(terminalApproval({ ...channel, channelId: 0 }, { inWorkspace: true }).what).toEqual(["terminal-v2", "w1", "console", null, null]);
  });

  it("asks for each project on its own and names its folder", () => {
    const asked = [channel, project, { ...project, project: "site" }].map((options) => JSON.stringify(terminalApproval(options, { shown }).what));
    expect(new Set(asked).size).toBe(3);
    expect(terminalApproval(project, { shown }).question).toMatchObject({
      message: "Open a terminal in this project's folder?", detail: `Your default shell, in ${shown}`, confirm: "Open", remember: "Always allow in this channel",
    });
    expect(terminalApproval({ ...project, command: "claude", shell: "fish" }, { shown }).question.detail)
      .toBe(`claude\n\nIn ${shown}\n\nWith fish\n\nAlways allow applies even if another member changes the files this command runs.`);
  });

  it("says the same as before for other terminals", () => {
    expect(terminalApproval(channel).question).toMatchObject({ message: "Open a terminal for this channel?", detail: "Your default shell, in the channel's run folder." });
    expect(terminalApproval(channel, { inWorkspace: true }).question).toMatchObject({
      message: "Open a console in this workspace's folder?", detail: "Your default shell, in the workspace's folder.", remember: "Always allow in this workspace",
    });
    expect(terminalApproval({ ...channel, command: "make" }).question.detail)
      .toBe("make\n\nAlways allow applies even if another member changes the files this command runs.");
  });
});
