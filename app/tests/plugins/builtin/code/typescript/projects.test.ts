import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { Projects, canonical, inferredOptions, type Loaded, type LoadRequest, type OpenFile } from "../../../../../src/plugins/builtin/code/typescript/projects";

const fixtures = path.resolve(__dirname, "../../../../../scripts/code-compare/projects");
const libFolder = path.dirname(require.resolve("typescript/lib/lib.d.ts"));
const temporary: string[] = [];
afterAll(() => temporary.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

// A fixture project placed in a folder of its own, its fake packages in node_modules (as scripts/code-compare does).
function place(language: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), "makework-ts-"));
  temporary.push(dir);
  cpSync(path.join(fixtures, language, "project"), dir, { recursive: true });
  cpSync(path.join(fixtures, language, "installed"), path.join(dir, "node_modules"), { recursive: true });
  return dir;
}

const uriOf = (file: string) => `file://${file.replaceAll("\\", "/")}`;
const fileOf = (name: string) => name.slice("file://".length);

// The page's side, reading the real folder; `reads` keeps what was asked for.
function diskSource(reads: LoadRequest[] = []) {
  const entries = (dir: string) => {
    try {
      return readdirSync(dir, { withFileTypes: true }).map((entry) => ({ name: entry.name, dir: entry.isDirectory() }));
    } catch {
      return null;
    }
  };
  return {
    async load(request: LoadRequest): Promise<Loaded> {
      reads.push(request);
      const lists: Loaded["lists"] = {};
      const files: Loaded["files"] = {};
      for (const name of request.list) lists[name] = entries(fileOf(name));
      for (const name of request.deep) {
        const walk = (dir: string) => {
          const found = entries(dir);
          lists[uriOf(dir)] = found;
          for (const entry of found ?? []) if (entry.dir && entry.name !== "node_modules" && entry.name !== ".git") walk(path.join(dir, entry.name));
        };
        walk(fileOf(name));
      }
      for (const name of request.read) {
        try {
          files[name] = statSync(fileOf(name)).isFile() ? readFileSync(fileOf(name), "utf8") : null;
        } catch {
          files[name] = null;
        }
      }
      return { lists, files };
    },
    lib: async (name: string) => {
      try {
        return readFileSync(path.join(libFolder, name), "utf8");
      } catch {
        return null;
      }
    },
  };
}

function open(file: string): OpenFile {
  const text = readFileSync(file, "utf8");
  return { fileName: uriOf(file), version: 1, text: () => text };
}

// TypeScript itself over the real folder, as an editor with file system access has it.
function realService(dir: string, configName: string | null, openFile: string) {
  let options: ts.CompilerOptions = inferredOptions(ts);
  let fileNames = [openFile];
  if (configName) {
    const config = ts.readConfigFile(path.join(dir, configName), ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dir, undefined, path.join(dir, configName));
    options = parsed.options;
    fileNames = parsed.fileNames;
  }
  return ts.createLanguageService({
    getCompilationSettings: () => options,
    getScriptFileNames: () => fileNames,
    getScriptVersion: () => "1",
    getScriptSnapshot: (name) => (ts.sys.fileExists(name) ? ts.ScriptSnapshot.fromString(ts.sys.readFile(name)!) : undefined),
    getCurrentDirectory: () => dir,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: ts.sys.fileExists, readFile: ts.sys.readFile, readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists, getDirectories: ts.sys.getDirectories,
  });
}

type Found = { code: number; line: number }[];
const errorsOf = (service: ts.LanguageService, file: string): Found => {
  const source = service.getProgram()!.getSourceFile(file)!;
  return [...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file)]
    .map((d) => ({ code: d.code, line: source.getLineAndCharacterOfPosition(d.start ?? 0).line + 1 }));
};
// Where go to definition leads from the first place `find` occurs: a path in the project, and a line.
const definitionOf = (service: ts.LanguageService, file: string, text: string, find: string, root: string) => {
  const definition = service.getDefinitionAtPosition(file, text.indexOf(find))?.[0];
  if (!definition) return null;
  const target = service.getProgram()!.getSourceFile(definition.fileName)!;
  const relative = path.relative(root, definition.fileName.startsWith("file://") ? fileOf(definition.fileName) : definition.fileName).replaceAll("\\", "/");
  return `${relative}:${target.getLineAndCharacterOfPosition(definition.textSpan.start).line + 1}`;
};

describe("TypeScript projects read through the page", () => {
  it("resolves a tsconfig project's imports, paths and packages as TypeScript reading the folder does", async () => {
    const dir = place("typescript");
    const main = path.join(dir, "src", "main.ts");
    const text = readFileSync(main, "utf8");
    const projects = new Projects(ts, diskSource(), () => [open(main)]);
    projects.setRoots([uriOf(dir)]);
    const ours = await projects.run(uriOf(main), (service, file) => ({
      errors: errorsOf(service, file),
      definitions: ["greet(", "formatName(", "add(", "shout(", "legacy(", "Shape ="].map((find) => definitionOf(service, file, text, find, dir)),
    }), null);
    const real = realService(dir, "tsconfig.json", main);
    expect(ours?.errors).toEqual(errorsOf(real, main));
    expect(ours?.errors.map((error) => error.code).sort()).toEqual([2307, 2322]);
    expect(ours?.definitions).toEqual(["greet(", "formatName(", "add(", "shout(", "legacy(", "Shape ="].map((find) => definitionOf(real, main, text, find, dir)));
    expect(ours?.definitions).toEqual([
      "src/util.ts:1", "src/text/format.ts:1", "node_modules/fake-lib/lib/index.d.ts:1", "node_modules/fake-lib/lib/extra.d.ts:1",
      "node_modules/@types/fake-untyped/index.d.ts:1", "src/shapes/index.ts:1",
    ]);
  });

  it("checks JavaScript as its jsconfig says (checkJs, nodenext)", async () => {
    const dir = place("javascript");
    const main = path.join(dir, "src", "main.js");
    const projects = new Projects(ts, diskSource(), () => [open(main)], { language: "javascript" });
    projects.setRoots([uriOf(dir)]);
    const ours = await projects.run(uriOf(main), (service, file) => errorsOf(service, file), []);
    expect(ours).toEqual(errorsOf(realService(dir, "jsconfig.json", main), main));
    expect(ours.map((error) => error.code).sort()).toEqual([2307, 2322]);
  });

  it("gives files outside any config VS Code's inferred project, reading only what they import", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "makework-ts-"));
    temporary.push(dir);
    writeFileSync(path.join(dir, "main.ts"), "import { two } from \"./two\";\nconst text: string = two;\n");
    writeFileSync(path.join(dir, "two.ts"), "export const two = 2;\n");
    writeFileSync(path.join(dir, "unrelated.ts"), "export const nobody = 0;\n");
    const main = path.join(dir, "main.ts");
    const reads: LoadRequest[] = [];
    const projects = new Projects(ts, diskSource(reads), () => [open(main)]);
    projects.setRoots([uriOf(dir)]);
    const ours = await projects.run(uriOf(main), (service, file) => errorsOf(service, file), []);
    expect(ours).toEqual(errorsOf(realService(dir, null, main), main));
    expect(ours.map((error) => error.code)).toEqual([2322]);
    const read = reads.flatMap((request) => request.read);
    expect(read).toContain(uriOf(path.join(dir, "two.ts")));
    expect(read).not.toContain(uriOf(path.join(dir, "unrelated.ts")));
  });

  it("reads a changed file again, and finds a file that came after it was missed", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "makework-ts-"));
    temporary.push(dir);
    const main = path.join(dir, "main.ts");
    writeFileSync(main, "import { later } from \"./later\";\nexport const value: number = later;\n");
    const projects = new Projects(ts, diskSource(), () => [open(main)]);
    projects.setRoots([uriOf(dir)]);
    const codes = () => projects.run(uriOf(main), (service, file) => errorsOf(service, file).map((error) => error.code), []);
    expect(await codes()).toEqual([2307]);
    writeFileSync(path.join(dir, "later.ts"), "export const later = \"text\";\n");
    projects.changed([uriOf(path.join(dir, "later.ts"))]);
    expect(await codes()).toEqual([2322]);
    writeFileSync(path.join(dir, "later.ts"), "export const later = 1;\n");
    projects.changed([uriOf(path.join(dir, "later.ts"))]);
    expect(await codes()).toEqual([]);
  });

  it("stops reading a channel's files at its limit and says so", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "makework-ts-"));
    temporary.push(dir);
    const main = path.join(dir, "main.ts");
    writeFileSync(main, "import { a } from \"./a\";\nimport { b } from \"./b\";\nexport const sum = a + b;\n");
    writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
    writeFileSync(path.join(dir, "b.ts"), "export const b = 2;\n");
    const projects = new Projects(ts, diskSource(), () => [open(main)], { limits: { files: 1, bytes: 1024 } });
    projects.setRoots([uriOf(dir)]);
    const codes = await projects.run(uriOf(main), (service, file) => errorsOf(service, file).map((error) => error.code), []);
    expect(codes).toEqual([2307]);
    expect(projects.limited(uriOf(main))).toMatch(/More than 1 files/);
  });

  it("answers what is asked while a library loads only once it has, as libraries load at their own pace", async () => {
    const dir = place("typescript");
    const main = path.join(dir, "src", "main.ts");
    const disk = diskSource();
    const slowDom = { ...disk, lib: async (name: string) => {
      await new Promise((resolve) => setTimeout(resolve, name === "lib.dom.d.ts" ? 300 : 5));
      return disk.lib(name);
    } };
    const projects = new Projects(ts, slowDom, () => [open(main)]);
    projects.setRoots([uriOf(dir)]);
    const codes = () => projects.run(uriOf(main), (service, file) => errorsOf(service, file).map((error) => error.code).sort(), [] as number[]);
    const outline = () => projects.run(uriOf(main), (service, file) => service.getNavigationTree(file).childItems?.length ?? 0, 0);
    const [first, , second] = await Promise.all([codes(), outline(), codes()]);
    // console is in the DOM library: without it, "Cannot find name 'console'" (2584).
    expect(first).toEqual([2307, 2322]);
    expect(second).toEqual([2307, 2322]);
  });

  it("gives the same answers however reads interleave, as concurrent questions share them", async () => {
    for (const [language, mainFile] of [["typescript", "main.ts"], ["javascript", "main.js"]]) {
      const answersFor = async (jitterMs: number) => {
        const dir = place(language);
        const main = path.join(dir, "src", mainFile);
        const text = readFileSync(main, "utf8");
        const disk = diskSource();
        const wait = () => new Promise((resolve) => setTimeout(resolve, Math.random() * jitterMs));
        const jittery = { load: async (request: LoadRequest) => (await wait(), disk.load(request)), lib: async (name: string) => (await wait(), disk.lib(name)) };
        const projects = new Projects(ts, jittery, () => [open(main)], { language: language as "typescript" | "javascript" });
        projects.setRoots([uriOf(dir)]);
        const errors = () => projects.run(uriOf(main), (service, file) => errorsOf(service, file).map((error) => `${error.code}:${error.line}`).join(" "), "");
        const definition = () => projects.run(uriOf(main), (service, file) => definitionOf(service, file, text, "add(", dir), null);
        return Promise.all([errors(), definition(), errors(), definition(), errors(), definition()]);
      };
      const calm = await answersFor(0);
      for (let attempt = 0; attempt < 3; attempt++) expect(await answersFor(30)).toEqual(calm);
    }
  }, 60_000);

  it("names files by their decoded addresses, as Monaco's encoded ones and TypeScript's joined ones meet", () => {
    expect(canonical("file:///home/me/my%20project/a.ts")).toBe("file:///home/me/my project/a.ts");
    expect(canonical("file:///c%3A/code/a.ts")).toBe("file:///c:/code/a.ts");
    expect(canonical("typescript:/lib/lib.dom.d.ts")).toBe("typescript:///lib/lib.dom.d.ts");
    expect(canonical("c:/code/a.ts")).toBe("c:/code/a.ts");
  });
});
