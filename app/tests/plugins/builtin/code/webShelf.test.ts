// What the web has on what a file wants (code/webShelf.ts): searched only where that is on, and never for what may be private.
import { createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearBuffer } from "../../../../src/plugins/builtin/code/docsBuffer";
import type { OpenCode } from "../../../../src/plugins/builtin/code/docsSpot";
import { createWebShelf } from "../../../../src/plugins/builtin/code/webShelf";

const web = vi.hoisted(() => ({ search: vi.fn(), read: vi.fn() }));
vi.mock("../../../../src/core/webSearch", () => ({ webSearch: web.search, webRead: web.read }));

const manifest = JSON.stringify({ dependencies: { "solid-js": "^1.9.0", "@acme/ui": "workspace:*" } });
const code = (text: string, more: Partial<OpenCode> = {}): OpenCode => ({ name: "app.tsx", path: ["src", "app.tsx"], language: "typescript", before: `${text}\n`, after: "", ...more });
const solid = 'import { createResource } from "solid-js";';
const load = vi.fn();
const covered = vi.fn(() => false);
let enabled: () => boolean, setEnabled: (on: boolean) => void, dispose: () => void;

const open = () => createRoot((stop) => {
  dispose = stop;
  [enabled, setEnabled] = createSignal(true);
  return createWebShelf({ workspaceId: "w", files: () => ({ load }), enabled, covered });
});
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const searched = () => web.search.mock.calls.map(([{ query }]) => query);
const titles = (shelf: ReturnType<typeof open>) => shelf.shelf()?.pages.map(({ title }) => title) ?? null;

beforeEach(async () => {
  vi.useFakeTimers();
  await clearBuffer();
  covered.mockReset().mockReturnValue(false);
  load.mockReset().mockImplementation(async ({ read }: { read: string[][] }) => ({ lists: {}, files: Object.fromEntries(read.map((path) => [path.join("/"), path.join("/") === "package.json" ? manifest : null])) }));
  web.search.mockReset().mockImplementation(async ({ query }: { query: string }) => ({ results: [{ title: `On ${query}`, url: `https://x.dev/${query}`, snippet: "" }], answers: [], suggestions: [] }));
  web.read.mockReset().mockImplementation(async (url: string) => ({ url, text: `createResource createSignal at ${url}`, truncated: false }));
});
afterEach(() => {
  dispose();
  vi.useRealTimers();
});

it("is searched once what a file wants stays the same for a while", async () => {
  const shelf = open();
  shelf.look(code(solid));
  await after(1000);
  // The same is still wanted, so the wait goes on instead of starting again.
  shelf.look(code(`${solid}\ncreateResource(`));
  await after(600);
  expect(searched()).toEqual(["solid-js createResource documentation"]);
  expect(titles(shelf)).toEqual(["On solid-js createResource documentation"]);
  expect(await shelf.read({ item: "https://x.dev/solid-js createResource documentation" })).toMatchObject({ text: expect.stringContaining("createResource") });
  // Asked once, and the page is read once.
  shelf.look(code(`${solid}\nconst b = 1;`));
  await after(5000);
  expect([web.search, web.read].map((asked) => asked.mock.calls.length)).toEqual([1, 1]);
});

it("gets what a comment asks for, once that is written", async () => {
  const shelf = open();
  shelf.look(code(`${solid}\n// docs: yjs awa`, { before: `${solid}\n// docs: yjs awa` }));
  await after(2000);
  shelf.look(code(`${solid}\n// docs: yjs awareness`));
  await after(1600);
  expect(searched()).toEqual(["yjs awareness documentation"]);
});

it("is never asked for a library that may be private", async () => {
  const shelf = open();
  shelf.look(code('import { Button } from "@acme/ui";\nimport { secret } from "acme-internal";'));
  await after(1600);
  shelf.look(code(solid, { path: null }));
  await after(1600);
  load.mockRejectedValue(new Error("no folder"));
  shelf.look(code('import { createSignal } from "solid-js";\nimport { x } from "other";'));
  await after(1600);
  expect(web.search).not.toHaveBeenCalled();
  expect(shelf.shelf()).toBeNull();
});

it("has only the pages of what the file at hand wants", async () => {
  const shelf = open();
  const stores = "// docs: solid stores", numpy = "# docs: numpy broadcasting";
  shelf.look(code(stores));
  await after(1600);
  expect(titles(shelf)).toEqual(["On solid stores documentation"]);
  // Another file: what the first one wanted is off the shelf at once, not only once its own is found.
  shelf.look(code(numpy, { name: "a.py", path: ["a.py"], language: "python" }));
  expect(titles(shelf)).toBeNull();
  await after(1600);
  expect(titles(shelf)).toEqual(["On numpy broadcasting documentation"]);
  // Back in the first one it is there without another search, and stays while something new is looked for.
  shelf.look(code(stores));
  await after(0);
  expect(titles(shelf)).toEqual(["On solid stores documentation"]);
  shelf.look(code(`${stores}\n// docs: zod unions`));
  expect(titles(shelf)).toEqual(["On solid stores documentation"]);
  await after(1600);
  expect(titles(shelf)).toEqual(["On solid stores documentation", "On zod unions documentation"]);
  expect(searched()).toHaveLength(3);
});

it("isn't asked for what the linked channels have", async () => {
  covered.mockReturnValue(true);
  const shelf = open();
  shelf.look(code(solid));
  await after(5000);
  expect(web.search).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
});

it("does nothing while it is off, and forgets what it had", async () => {
  const shelf = open();
  shelf.look(code(solid));
  await after(1600);
  expect(shelf.shelf()).not.toBeNull();
  setEnabled(false);
  expect(shelf.shelf()).toBeNull();
  // Pages it kept aren't used either.
  expect(await shelf.read({ item: "https://x.dev/solid-js createResource documentation" })).toBeNull();
  shelf.look(code(solid));
  await after(5000);
  expect(web.search).toHaveBeenCalledTimes(1);
  // Turned on again it has them from the last time.
  setEnabled(true);
  shelf.look(code(solid));
  await after(1600);
  expect(titles(shelf)).toHaveLength(1);
  expect(web.search).toHaveBeenCalledTimes(1);
});

it("stops when it is turned off meanwhile", async () => {
  let answer!: () => void;
  web.search.mockImplementation(() => new Promise((resolve) => (answer = () => resolve({ results: [{ title: "solid-js", url: "https://a.dev", snippet: "" }], answers: [], suggestions: [] }))));
  const shelf = open();
  shelf.look(code(solid));
  await after(1600);
  expect(shelf.searching()).toBe(true);
  setEnabled(false);
  expect(shelf.searching()).toBe(false);
  answer();
  await after(100);
  expect(shelf.shelf()).toBeNull();
  expect(web.read).not.toHaveBeenCalled();
});

it("says why it couldn't be asked, and tries again after a while", async () => {
  web.search.mockRejectedValueOnce(new Error("Nothing here can search the web."));
  const shelf = open();
  shelf.look(code(solid));
  await after(1600);
  expect([shelf.problem(), shelf.shelf(), shelf.searching()]).toEqual(["Nothing here can search the web.", null, false]);
  shelf.look(code(solid));
  await after(5000);
  expect(web.search).toHaveBeenCalledTimes(1);
  await after(60_000);
  // A file that wants nothing has no trouble.
  shelf.look(code("const a = 1;"));
  expect(shelf.problem()).toBeNull();
  shelf.look(code(solid));
  expect(shelf.problem()).toBe("Nothing here can search the web.");
  await after(1600);
  expect([shelf.problem(), titles(shelf)?.length]).toEqual([null, 1]);
});
