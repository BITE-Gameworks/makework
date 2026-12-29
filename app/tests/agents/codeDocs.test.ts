// Documentation ticked in a code channel for the coding agents in its terminals (plugins/builtin/code/agentDocs.ts),
// through the connector they are served by.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serveConnector } from "../../src/agents/connector";
import type { ApiClient } from "../../src/api/client";
import { setAiEnabled } from "../../src/core/ai";
import { changeDocs, docsChoice, type Tick } from "../../src/plugins/builtin/code/docsChoice";
import { addPage, removePages, updatePage } from "../../src/plugins/builtin/docs/data";
import type { BotContext } from "../../src/plugins/types";
import { docsApi } from "../plugins/builtin/docs/docsApi";
import { installAgentSource } from "./source";

const { onRequest, closed } = vi.hoisted(() => ({ onRequest: vi.fn(), closed: [] as ((place: string, item: { key: number }) => void)[] }));
vi.mock("../../src/core/desktop", () => ({ desktop: { connector: { onRequest, stop: async () => {} } } }));
vi.mock("../../src/agents/skills", () => ({ skillsFor: async () => [], allSkills: () => [] }));
// Terminals by their process: two of code channel 4, a sub agent there, and one of the console.
const terminals = { 1: { place: "w:4", key: 11 }, 2: { place: "w:4", key: 12 }, 3: { place: "w:4", key: 13, parent: 11 }, 4: { place: "w:0", key: 14 } } as Record<number, { place: string; key: number; parent?: number }>;
vi.mock("../../src/plugins/builtin/code/terminals", () => ({
  terminalByProcess: (process: number) => (terminals[process] ? { place: terminals[process].place, key: terminals[process].key } : null),
  terminalItem: (_place: string, key: number) => Object.values(terminals).find((t) => t.key === key), childTerminals: () => [], setCoder: () => {},
  onTerminalClosed: (listener: (typeof closed)[number]) => closed.push(listener), terminals: {}, savedTerminals: () => [],
}));

let api: ReturnType<ApiClient["plugin"]>;
let granted: string[];
let seen: { id: number; name: string; type: string }[];
let stop: () => void;
let guide: number;
const context = {
  workspaceId: "w", userId: 1, bot: { id: 7, nickname: "Coder", config: { _temporary: true } }, leave: () => {},
  granted: (permission: string) => granted.includes(permission), channels: async () => seen,
  member: () => ({ displayName: "Sam", username: "sam" }),
  read: async (plugin: string, table: string, where: Record<string, number>) => {
    if (!granted.includes(`read:${plugin}`)) throw new Error("Not allowed.");
    return api.read(table, where);
  },
} as unknown as BotContext;

const request = (kind: string, terminalId: number, params: object = {}) => onRequest.mock.calls[0][0]("w", kind, { coderId: 7, terminalId, params });
const toolsOf = async (terminalId: number) => (await request("list", terminalId)).tools as { name: string; description: string }[];
async function call(terminalId: number, name: string, args: object = {}) {
  const answer = await request("call", terminalId, { name, arguments: args });
  return { text: answer.content[0].text as string, news: answer.content.slice(1).map((c: { text: string }) => c.text).join("\n"), isError: !!answer.isError };
}
const read = async (passage = "", terminalId = 1) => (await call(terminalId, "code_docs", { passage })).text;
const tick = (item: string, title: string, section: string | null = null): Tick => ({ channel: 5, item, section, title });

beforeEach(async () => {
  onRequest.mockClear();
  setAiEnabled(true);
  installAgentSource();
  api = docsApi();
  granted = ["read:docs"];
  seen = [{ id: 5, name: "handbook", type: "docs" }];
  guide = await addPage(api, 1, 5, null, "Guide", "# Guide\n\n## Setup\n\nRun it.\n\n## Usage\n\nCall it.");
  changeDocs("w:4", { channels: [5], ticks: [tick(`page:${guide}`, "Guide", "Setup")], limit: null, paused: false });
  stop = serveConnector(context);
});
afterEach(() => {
  stop();
  for (const { place, key } of Object.values(terminals)) closed.forEach((listener) => listener(place, { key }));
});

describe("documentation for a coding agent", () => {
  it("is offered in a code channel's terminals, sub agents' too, naming what is ticked", async () => {
    const offered = async (terminal: number) => (await toolsOf(terminal)).find((t) => t.name === "code_docs")?.description;
    expect(await offered(1)).toMatch(/Picked now: "Guide > Setup"\.$/);
    expect(await offered(3)).toContain("Guide > Setup");
    expect(await offered(4)).toBeUndefined();
    changeDocs("w:4", { paused: true });
    expect(await offered(1)).not.toContain("Guide");
  });

  it("is listed with sizes and read by number, by name or whole, as it is now", async () => {
    const notes = await addPage(api, 1, 5, null, "Notes", "Remember.");
    changeDocs("w:4", { ticks: [...docsChoice("w:4").ticks, tick(`page:${notes}`, "Notes")] });
    expect(await read()).toMatch(/\n1\. Guide > Setup \(about 5 tokens\)\n2\. Notes \(about 3 tokens\)$/);
    expect(await read("1")).toBe('<documentation>\n<passage from="Guide > Setup">\n## Setup\n\nRun it.\n</passage>\n</documentation>');
    expect(await read("notes")).toContain("Remember.");
    expect(await read("2, 1")).toMatch(/Remember\.[\s\S]+Run it\./);
    expect(await read("all")).toMatch(/Run it\.[\s\S]+Remember\./);
    expect(await call(1, "code_docs", { passage: "3" })).toMatchObject({ isError: true, text: expect.stringMatching(/no passage 3/) });
    for (const passage of ["nothing like it", ",", "0"])
      expect(await call(1, "code_docs", { passage })).toMatchObject({ isError: true, text: expect.stringContaining(`no passage ${passage}`) });

    await updatePage(api, 1, guide, { body: "# Guide\n\n## Setup\n\nRun it twice." });
    expect(await read("1")).toContain("Run it twice.");
  });

  it("says what can't be read and why", async () => {
    const notes = await addPage(api, 1, 5, null, "Notes", "x".repeat(400));
    changeDocs("w:4", { ticks: [tick(`page:${guide}`, "Guide", "Setup"), tick(`page:${guide}`, "Guide", "Old part"), tick(`page:${notes}`, "Notes")], limit: 50 });
    const list = await read();
    expect(list).toContain("1. Guide > Setup (about 5 tokens)\nCan't be read:");
    expect(list).toMatch(/- Guide > Old part: no longer there/);
    expect(list).toContain("- Notes: its 100 tokens don't fit the member's limit of 50");
    expect(await read("all")).not.toContain("xxx");
    await removePages(api, [guide]);
    expect(await read()).not.toMatch(/\n1\./);
  });

  it("gives a bot nothing it may not see", async () => {
    granted = [];
    expect(await read()).toMatch(/You lack read:docs/);
    expect(await call(1, "code_docs", { passage: "all" })).toMatchObject({ isError: true, text: expect.stringMatching(/read:docs/) });
    granted = ["read:docs"];
    seen = [];
    expect(await read()).toMatch(/Guide > Setup: no longer there, or in a channel you can't see/);
    expect((await call(1, "code_docs", { passage: "all" })).text).not.toContain("Run it");
  });

  it("is held back while paused or when nothing is ticked", async () => {
    changeDocs("w:4", { paused: true });
    expect(await read("all")).toMatch(/paused/);
    changeDocs("w:4", { paused: false, ticks: [] });
    expect(await read()).toMatch(/no documentation/);
  });

  it("is gone while the member has AI off, and said to be", async () => {
    await toolsOf(1);
    setAiEnabled(false);
    expect((await toolsOf(2)).some((t) => t.name === "code_docs")).toBe(false);
    const after = await call(1, "code_docs", { passage: "all" });
    expect(after).toMatchObject({ isError: true, news: "The member took back the documentation picked for you." });
    expect(after.text).not.toContain("Run it");
    setAiEnabled(true);
    expect((await call(1, "workspace_info")).news).toMatch(/Now: "Guide > Setup"/);
  });

  it("tells each agent of a change once, with its next answer", async () => {
    await toolsOf(1);
    const news = async (terminal: number) => (await call(terminal, "workspace_info")).news;
    expect(await news(1)).toBe("");
    // An agent that never saw the list hears of what was ticked before.
    expect(await news(2)).toMatch(/Now: "Guide > Setup"\. Read it with code_docs/);
    changeDocs("w:4", { ticks: [tick(`page:${guide}`, 'A "big"\nGuide')] });
    expect(await news(1)).toMatch(/Now: "A big Guide"\./);
    expect(await news(1)).toBe("");
    changeDocs("w:4", { limit: 9 });
    expect(await news(1)).toBe("");
    changeDocs("w:4", { ticks: [] });
    expect(await news(1)).toBe("The member took back the documentation picked for you.");
    expect(await news(4)).toBe("");
    changeDocs("w:4", { ticks: Array.from({ length: 12 }, (_, i) => tick(`page:${i + 100}`, `P${i}`)) });
    expect(await news(2)).toMatch(/"P9" and 2 more\./);
    // Reading the list counts as hearing of it.
    await read("", 1);
    expect(await news(1)).toBe("");
  });
});
