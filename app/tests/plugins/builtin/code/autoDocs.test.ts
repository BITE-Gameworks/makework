// Documentation the AI finds by itself in the code view (code/autoDocs.ts): what goes along with which line, what it learns
// from use, and when the model and the web are asked.
import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAutoDocs, type AutoDocs } from "../../../../src/plugins/builtin/code/autoDocs";
import { clearBuffer } from "../../../../src/plugins/builtin/code/docsBuffer";
import { changeDocs, leaveOut } from "../../../../src/plugins/builtin/code/docsChoice";
import type { CodeAround, OpenCode } from "../../../../src/plugins/builtin/code/docsSpot";
import type { ChannelContext, ReferenceItem, ReferenceText } from "../../../../src/plugins/types";
import { own, program, widgets } from "./fakeDocs";

const mocks = vi.hoisted(() => ({ json: vi.fn(), search: vi.fn(), read: vi.fn() }));
vi.mock("../../../../src/plugins/builtin/code/settings", () => ({ codeSetting: () => undefined }));
vi.mock("../../../../src/core/ai", async (original) => ({ ...await original<object>(), aiJson: mocks.json }));
vi.mock("../../../../src/core/webSearch", () => ({ webSearch: mocks.search, webRead: mocks.read }));

const at = (around: CodeAround, more: Partial<OpenCode> = {}): OpenCode => ({ name: "main.cpp", path: ["main.cpp"], ...around, ...more });
const button = at(program("// create a button\n  |")), slider = at(program("// create a slider\n  |"));
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const settle = () => after(0);

// Channel 5 has pages of its own and the library as a saved site.
let pages: Record<string, ReferenceText>;
let changed: () => void;
let dispose: () => void;
let place = "";
let places = 0;
const list = vi.fn();
const load = vi.fn();
const [enabled, setEnabled] = createSignal(true);
const [linked, setLinked] = createSignal<number[]>([5]);
let busy = false;

async function open(known = place): Promise<AutoDocs> {
  place = known;
  const references = { list, read: async (_channel: number, id: string) => pages[id] ?? widgets[id] ?? null, watch: (_id: number, refresh: () => void) => ((changed = refresh), () => {}) } as unknown as ChannelContext["references"];
  const docs = createRoot((stop) => {
    dispose = stop;
    return createAutoDocs({ workspaceId: "w", place, references, files: () => ({ load }), linked, enabled, busy: () => busy });
  });
  await vi.waitFor(() => expect(docs.state()).toBe("idle"));
  return docs;
}
const sent = (docs: AutoDocs) => docs.sent().map(({ passage }) => passage.from.replace("Kit 1.4: ", "").replace(" Class Reference", ""));
const topics = (docs: AutoDocs) => docs.topics().map(({ name }) => name);
const asked = async (docs: AutoDocs, code: OpenCode) => {
  await docs.asked(code);
  return sent(docs);
};
const verdicts = (answer: (excerpt: string) => boolean) => mocks.json.mockImplementation(async (_target, messages) => {
  const excerpts = messages[1].content.split(/\n(?=\d+\. )/).slice(1);
  return { value: Object.fromEntries(excerpts.map((excerpt: string, i: number) => [i + 1, answer(excerpt) ? "yes" : "no"])) };
});
const checkedTopics = () => mocks.json.mock.calls.map(([, messages]) => /^They look for: (.*)$/m.exec(messages[1].content)![1]);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  await clearBuffer();
  place = `auto:${++places}`;
  pages = { ...own };
  busy = false;
  list.mockReset().mockImplementation(async (_channel: number, inside?: string): Promise<ReferenceItem[]> => {
    const item = (id: string, title: string): ReferenceItem => ({ id, parentId: null, title, icon: "docs-page", text: true, size: 100 });
    if (inside) return Object.entries(widgets).map(([id, { title }]) => item(id, title));
    return [...Object.entries(pages).map(([id, { title }]) => item(id, title)), { id: "site:7", parentId: null, title: "Kit 1.4", icon: "globe", text: false, more: true }];
  });
  load.mockReset().mockImplementation(async ({ read }: { read: string[][] }) => ({ lists: {}, files: Object.fromEntries(read.map((path) => [path.join("/"), path.join("/") === "package.json" ? '{"dependencies":{"solid-js":"^1"}}' : null])) }));
  mocks.json.mockReset();
  verdicts(() => true);
  mocks.search.mockReset().mockResolvedValue({ results: [{ title: "solid-js createResource", url: "https://solid.dev/x", snippet: "" }], answers: [], suggestions: [] });
  mocks.read.mockReset().mockResolvedValue({ url: "", text: "createResource loads something and keeps it as a signal.", truncated: false });
  setEnabled(true);
  setLinked([5]);
});
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

describe("what goes along", () => {
  it("follows the line, and is nothing where nothing fits", async () => {
    const docs = await open();
    expect(sent(docs)).toEqual([]);
    expect(await asked(docs, button)).toEqual(["Fl_Button > Fl_Button()"]);
    expect(await asked(docs, slider)).toEqual(["Fl_Slider"]);
    expect(await asked(docs, at(program("int total = first + second;\n  |")))).toEqual([]);
  });

  it("stays while the line is written, and is picked ahead where the caret rests", async () => {
    const docs = await open();
    await asked(docs, button);
    const before = docs.sent();
    await asked(docs, at(program("// create a button\n  Fl_Button* ok = |")));
    expect(docs.sent()).toBe(before);
    docs.rests(slider);
    await vi.waitFor(() => expect(sent(docs)).toEqual(["Fl_Slider"]));
    // Resting is no use.
    expect(topics(docs)).toEqual(["Fl_Button"]);
  });

  it("is less than what the member left out, and what is ticked goes first", async () => {
    const docs = await open();
    await asked(docs, button);
    const [{ passage }] = docs.sent();
    leaveOut(place, passage.key, true);
    await vi.waitFor(() => expect(sent(docs)).toEqual([expect.not.stringContaining("Fl_Button()")]));
    leaveOut(place, passage.key, false);
    await vi.waitFor(() => expect(sent(docs)).toEqual(["Fl_Button > Fl_Button()"]));
    // A tick makes the site count in a file that shows no sign of using it.
    const other = at({ language: "cpp", before: "// create a button\n", after: "" });
    expect(await asked(docs, other)).toEqual([]);
    changeDocs(place, { ticks: [{ channel: 5, item: "button", section: null, title: "Fl_Button" }] });
    await vi.waitFor(() => expect(sent(docs)[0]).toBe("Fl_Button > Fl_Button()"));
  });

  it("is nothing while it is off or paused, and comes back", async () => {
    setEnabled(false);
    const docs = await open();
    expect(await asked(docs, button)).toEqual([]);
    docs.rests(button);
    await after(10_000);
    expect(list).not.toHaveBeenCalled();
    expect(mocks.json).not.toHaveBeenCalled();
    setEnabled(true);
    await vi.waitFor(() => expect(docs.state()).toBe("idle"));
    expect(await asked(docs, button)).toHaveLength(1);
    setEnabled(false);
    expect(docs.sent()).toEqual([]);
    setEnabled(true);
    await vi.waitFor(() => expect(docs.sent()).toHaveLength(1));
  });
});

describe("a topic", () => {
  const lines = (n: number) => at(program(`${"int other = 1;\n  ".repeat(n)}// create a button\n  |`));

  it("is opened deeper the more it is used, once for each line", async () => {
    const docs = await open();
    await asked(docs, button);
    await asked(docs, at(program("// create a button\n  Fl|")));
    expect(docs.topics()).toMatchObject([{ key: "button", used: 1 }]);
    const depths = [docs.sent().length];
    for (const n of [1, 2, 3]) {
      await asked(docs, lines(n));
      depths.push(docs.sent().length);
    }
    expect(depths).toEqual([1, 3, 3, 5]);
    expect(docs.topics()).toMatchObject([{ key: "button", used: 4 }]);
  });

  it("is remembered after a restart, and forgotten when it is told to", async () => {
    await asked(await open(), button);
    dispose();
    const docs = await open();
    expect(topics(docs)).toEqual(["button"]);
    expect(await asked(docs, lines(1))).toHaveLength(3);
    const back = docs.forget("button");
    expect(topics(docs)).toEqual([]);
    back();
    expect(topics(docs)).toEqual(["button"]);
    docs.forget();
    expect(topics(docs)).toEqual([]);
  });

  it("lists what there is on it by itself", async () => {
    const docs = await open();
    await asked(docs, button);
    const found = await docs.passagesOf("button");
    expect(found[0].from).toContain("Fl_Button()");
    expect(found.every(({ from }) => from.includes("Fl_Button"))).toBe(true);
  });

  it("has its passages also when only the text of a page names it", async () => {
    const docs = await open();
    expect(await asked(docs, at({ language: "typescript", before: "const users = useRemote(", after: ")" }, { name: "users.ts", path: ["users.ts"] }))).toEqual(["Loading data"]);
    const [{ key, name }] = docs.topics();
    expect(name).toBe("useRemote");
    expect((await docs.passagesOf(key)).map(({ from }) => from)).toEqual(["Loading data"]);
  });
});

describe("the model's check", () => {
  it("comes once no one writes, one topic after another, and only once", async () => {
    const docs = await open();
    await asked(docs, button);
    await asked(docs, slider);
    await after(2000);
    expect(mocks.json).not.toHaveBeenCalled();
    await after(600);
    await vi.waitFor(() => expect(mocks.json).toHaveBeenCalledTimes(2));
    expect(checkedTopics().sort()).toEqual(["button", "slider"]);
    await vi.waitFor(() => expect(docs.state()).toBe("idle"));
    await asked(docs, button);
    await after(5000);
    dispose();
    await asked(await open(), button);
    await after(5000);
    expect(mocks.json).toHaveBeenCalledTimes(2);
  });

  it("takes out what doesn't help, unless the member ticked it", async () => {
    verdicts((excerpt) => !excerpt.includes("Fl_Button()"));
    const docs = await open();
    await asked(docs, button);
    await after(2600);
    await vi.waitFor(() => expect(sent(docs)).toEqual([expect.not.stringContaining("Fl_Button()")]));
    changeDocs(place, { ticks: [{ channel: 5, item: "button", section: null, title: "Fl_Button" }] });
    await vi.waitFor(() => expect(sent(docs)).toEqual(["Fl_Button > Fl_Button()"]));
  });

  it("stops for a suggestion, and waits while the model is at one", async () => {
    let signal!: AbortSignal;
    mocks.json.mockImplementationOnce((_target, _messages, _schema, options) => {
      ({ signal } = options);
      return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    });
    const docs = await open();
    await asked(docs, button);
    await after(2600);
    await vi.waitFor(() => expect(docs.state()).toBe("checking"));
    await asked(docs, slider);
    expect([signal.aborted, docs.state()]).toEqual([true, "idle"]);
    busy = true;
    await after(20_000);
    expect(mocks.json).toHaveBeenCalledTimes(1);
    busy = false;
    await after(2600);
    await vi.waitFor(() => expect(mocks.json).toHaveBeenCalledTimes(3));
  });

  it("is tried again after a while when no model answers", async () => {
    mocks.json.mockRejectedValue(new Error("The model is away."));
    const docs = await open();
    await asked(docs, button);
    await after(2600);
    await vi.waitFor(() => expect(mocks.json).toHaveBeenCalledTimes(1));
    await settle();
    await asked(docs, slider);
    await after(30_000);
    expect(mocks.json).toHaveBeenCalledTimes(1);
    expect(sent(docs)).toHaveLength(1);
    await after(35_000);
    await vi.waitFor(() => expect(mocks.json).toHaveBeenCalledTimes(2));
  });
});

describe("where it looks", () => {
  const solid = at({ language: "typescript", before: 'import { createResource } from "solid-js";\n\nconst [data] = createResource(', after: ");\n" }, { name: "app.tsx", path: ["app.tsx"] });

  it("is only the linked channels, unless the member lets it search the web", async () => {
    const docs = await open();
    expect(await asked(docs, solid)).toEqual([]);
    await after(10_000);
    expect([mocks.search, mocks.read, load].some((ask) => ask.mock.calls.length > 0)).toBe(false);
    changeDocs(place, { web: true });
    await after(1600);
    await vi.waitFor(() => expect(sent(docs)).toEqual(["solid-js createResource"]));
    expect(docs.sent()[0].passage).toMatchObject({ web: "https://solid.dev/x" });
    // What it kept isn't used any more either.
    changeDocs(place, { web: false });
    await vi.waitFor(() => expect(docs.sent()).toEqual([]));
    expect(await asked(docs, solid)).toEqual([]);
    await after(10_000);
    expect([mocks.search, mocks.read].map((ask) => ask.mock.calls.length)).toEqual([1, 1]);
  });

  it("finds the part of a web page the line is about, of the libraries this file has", async () => {
    const parts = { zod: ["Objects", "Discriminated unions", "Numbers"], "solid-js": ["Objects", "Resources"] };
    const filler = "It says what it is for, and what comes back from it. ".repeat(20);
    mocks.search.mockImplementation(async ({ query }: { query: string }) => ({ results: [{ title: `Defining things | ${query.split(" ")[0]}`, url: `https://${query.split(" ")[0]}.dev/`, snippet: "" }], answers: [], suggestions: [] }));
    mocks.read.mockImplementation(async (url: string) => ({ url, text: parts[new URL(url).hostname.slice(0, -4) as keyof typeof parts].map((heading) => `## ${heading}\n\n${filler}`).join("\n\n"), truncated: false }));
    load.mockResolvedValue({ files: { "package.json": '{"dependencies":{"zod":"^4","solid-js":"^1"}}' } });
    changeDocs(place, { web: true });
    const docs = await open();
    const written = (library: string, line: string, name = `${library}.ts`) => at({ language: "typescript", before: `import { z } from "${library}";\n\n${line}`, after: ");\n" }, { name, path: [name] });
    const first = written("zod", "const Event = z.discriminatedUnion(");
    await asked(docs, first);
    await after(1600);
    await vi.waitFor(() => expect(sent(docs)).toEqual(["Defining things | zod > Discriminated unions"]));
    expect(await asked(docs, written("zod", "const User = z.object("))).toEqual(["Defining things | zod > Objects"]);
    // Another file's libraries, whose pages aren't there yet: nothing of zod goes along with it.
    expect(await asked(docs, written("solid-js", "const user = z.object("))).toEqual([]);
    await after(1600);
    await vi.waitFor(() => expect(sent(docs)).toEqual(["Defining things | solid-js > Objects"]));
  });

  it("is the web for what the channels lack alone", async () => {
    changeDocs(place, { web: true });
    const docs = await open();
    await asked(docs, button);
    await after(10_000);
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it("is read again once a channel rests after a change, a saved site only when it changed", async () => {
    const docs = await open();
    const users = at({ language: "typescript", before: "// load the users\n", after: "" });
    expect(await asked(docs, users)).toEqual(["Loading data"]);
    pages = { ...pages, "page:1": { ...pages["page:1"], text: "# Loading data\n\nLoad users with the new `useUsers`." } };
    changed();
    await after(20_000);
    changed();
    await after(20_000);
    expect(docs.sent()[0].passage.text).toContain("useRemote");
    const opened = docs.shelves()[1];
    await after(12_000);
    await vi.waitFor(() => expect(docs.sent()[0].passage.text).toContain("useUsers"));
    expect(docs.shelves()[1]).toBe(opened);
    setLinked([]);
    await vi.waitFor(() => expect(docs.sent()).toEqual([]));
  });

  it("is tried again later where a site isn't on this device yet", async () => {
    const answer = list.getMockImplementation()!;
    list.mockImplementation(async (channel, inside) => {
      if (inside) throw new Error("No member who has it is online.");
      return answer(channel, inside);
    });
    const docs = await open();
    expect(await asked(docs, button)).toEqual([]);
    list.mockImplementation(answer);
    await after(61_000);
    await vi.waitFor(() => expect(sent(docs)).toHaveLength(1));
  });
});
