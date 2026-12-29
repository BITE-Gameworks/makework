import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { edited } from "../../../../../src/plugins/builtin/code/fixes";
import type { ProjectWorker } from "../../../../../src/plugins/builtin/code/typescript/worker";
import type { Loaded, LoadRequest } from "../../../../../src/plugins/builtin/code/typescript/projects";

// The worker itself, started as Monaco starts it, with a page that hands it the files of a small channel.
let create: ((ctx: object, data: object) => ProjectWorker) | undefined;
vi.mock("monaco-editor/internal/common/initialize", () => ({ initialize: (make: typeof create) => (create = make) }));
const root = "file:///run/w/1";
const files: Record<string, string> = {
  "tsconfig.json": '{ "compilerOptions": { "strict": true, "target": "ES2022", "module": "ESNext", "moduleResolution": "bundler", "noEmit": true }, "include": ["src"] }',
  "src/shapes.ts": "export interface Shape {\n  area(): number;\n}\n\nexport class Grid {\n  width = 1;\n}\n\nexport const helper = 4;\n",
  "src/main.ts": 'import { Grid, type Shape } from "./shapes";\n\nclass Circle implements Shape {}\nclass Square implements Shape {}\n\nnew Grid().resize(3, "a");\nconst total = compute(2, new Circle());\nconsole.log(total, helper, new Square());\n',
};
const under = (dir: string) => [...new Set(Object.keys(files).filter((name) => !dir || name.startsWith(`${dir}/`)).map((name) => name.slice(dir ? dir.length + 1 : 0).split("/")[0]))];
const load = (request: LoadRequest): Loaded => {
  const short = (name: string) => name.slice(root.length + 1);
  const lists: Loaded["lists"] = {};
  const list = (name: string) => (lists[name] = name === root || name.startsWith(`${root}/`) ? under(short(name)).map((entry) => ({ name: entry, dir: !entry.includes(".") })) : null);
  for (const name of [...request.list, ...request.deep]) list(name);
  if (request.deep.length) list(`${root}/src`);
  return { lists, files: Object.fromEntries(request.read.map((name) => [name, files[short(name)] ?? null])) };
};

const main = `${root}/src/main.ts`;
let page: BroadcastChannel;
let worker: ProjectWorker;
beforeAll(async () => {
  vi.stubGlobal("self", Object.assign(Object.create(globalThis), { name: "test:typescript" }));
  vi.stubGlobal("navigator", { userAgent: "Linux" });
  page = new BroadcastChannel("test:typescript");
  page.onmessage = ({ data }: MessageEvent) => {
    if (data.type === "load") page.postMessage({ type: "loaded", id: data.id, ...load(data) });
  };
  await import("../../../../../src/plugins/builtin/code/typescript/worker");
  (globalThis.self as unknown as { onmessage(): void }).onmessage();
  worker = create!({ getMirrorModels: () => [{ uri: { toString: () => main }, version: 1, getValue: () => files["src/main.ts"] }] }, {});
  page.postMessage({ type: "state", roots: [root], off: [], paused: false });
}, 60_000);
afterAll(() => {
  page.close();
  vi.unstubAllGlobals();
});

const format = { convertTabsToSpaces: true, indentSize: 2, tabSize: 2 };
const fixesAt = async (find: string) => {
  const start = files["src/main.ts"].indexOf(find);
  const error = (await worker.diagnostics(main)).find((each) => each.start! >= start && each.start! < start + find.length);
  if (!error) throw new Error(`No error at "${find}".`);
  return worker.codeFixes(main, error.start!, error.start! + error.length!, [error.code], format);
};
const after = (fixed: { fileName: string; base: string; edits: { start: any; end: any; newText: string }[] }[]) =>
  Object.fromEntries(fixed.map(({ fileName, base, edits }) => [fileName.slice(root.length + 1), edited(base, edits.map(({ start, end, newText }) => ({ range: { start, end }, newText })))]));

describe("TypeScript's fixes", () => {
  it("implement an interface, for one class or for all of the file", async () => {
    const [fix] = await fixesAt("Circle implements");
    expect(fix).toMatchObject({ name: "fixClassIncorrectlyImplementsInterface", title: "Implement interface 'Shape'", all: { title: "Implement all unimplemented interfaces" } });
    expect(after(fix.files)["src/main.ts"]).toContain("class Circle implements Shape {\n  area(): number {\n    throw new Error(\"Method not implemented.\");\n  }\n}\nclass Square implements Shape {}");
    const every = after((await worker.allFixed(main, fix.all!.id, format))!)["src/main.ts"];
    expect(every.match(/area\(\): number/g)).toHaveLength(2);
  }, 60_000);

  it("name the file they belong in, with the text they were made for", async () => {
    const fix = (await fixesAt("resize(3")).find((each) => each.title === "Declare method 'resize'")!;
    expect(fix.files.map(({ fileName, base }) => [fileName, base])).toEqual([[`${root}/src/shapes.ts`, files["src/shapes.ts"]]]);
    expect(after(fix.files)["src/shapes.ts"]).toContain("export class Grid {\n  resize(arg0: number, arg1: string) {\n");
  }, 60_000);

  it("write missing functions and imports", async () => {
    const missing = (await fixesAt("compute(2")).find((each) => /missing function/i.test(each.title))!;
    expect(after(missing.files)["src/main.ts"]).toMatch(/function compute\(arg0: number, arg1: Circle\)/);
    const [imported] = await fixesAt("helper, new");
    expect(imported.name).toBe("import");
    expect(after(imported.files)["src/main.ts"]).toContain('import { Grid, helper, type Shape } from "./shapes";');
  }, 60_000);
});
