// TypeScript's view of the code channels, as VS Code's TypeScript server has it: a language service per project (a
// tsconfig.json or jsconfig.json, or a channel's loose files) over the open files, the channel's files, its
// node_modules and TypeScript's own libraries. TypeScript asks for files synchronously, so a file it asks for that
// isn't here yet counts as missing and is noted; `run` loads what was noted and asks again, until the answer needed
// no file that wasn't loaded. Nothing is read before a TypeScript or JavaScript file is open.
//
// File names are URIs with their paths decoded (file:///home/me/my project/src/main.ts): Monaco's models encode
// them (my%20project) while TypeScript joins plain names, and one file must have one name.
import type * as TS from "typescript";

export interface Entry {
  name: string;
  dir: boolean;
}

export interface LoadRequest {
  // Folders to list; `deep` ones with every folder below them except node_modules and .git.
  list: string[];
  deep: string[];
  read: string[];
}

export interface Loaded {
  // Null for a folder or file that isn't there.
  lists: Record<string, Entry[] | null>;
  files: Record<string, string | null>;
}

export interface Source {
  load(request: LoadRequest): Promise<Loaded>;
  // One of TypeScript's library files (lib.es2024.d.ts), or null.
  lib(name: string): Promise<string | null>;
}

export interface OpenFile {
  fileName: string;
  version: number;
  text(): string;
}

export interface ProjectOptions {
  // The files and bytes read for one channel before the rest count as missing.
  limits?: { files: number; bytes: number };
  caseSensitive?: boolean;
  // How a file without a known extension is read: the language of the worker asking.
  language?: "typescript" | "javascript";
}

// TypeScript's libraries are not files of any channel.
export const libRoot = "typescript:///lib";
const maxRounds = 64;
// Tries at loading one of TypeScript's libraries before it counts as missing.
const maxLibTries = 2;
const defaultLimits = { files: 2000, bytes: 20 * 1024 * 1024 };
const configNames = ["tsconfig.json", "jsconfig.json"];

// What VS Code gives files outside any tsconfig.json or jsconfig.json (its "inferred projects", with the defaults of
// its js/ts.implicitProjectConfig settings).
export function inferredOptions(ts: typeof TS): TS.CompilerOptions {
  return {
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2024,
    jsx: ts.JsxEmit.ReactJSX, allowImportingTsExtensions: true, checkJs: false, experimentalDecorators: false,
    strictNullChecks: true, strictFunctionTypes: true, strict: true, sourceMap: true, allowJs: true,
    allowSyntheticDefaultImports: true, allowNonTsExtensions: true, resolveJsonModule: true, noEmit: true,
  };
}

// A Monaco model's address as a file name here.
export function canonical(uri: string): string {
  // Monaco writes an address with no authority without its "//" ("typescript:/lib/lib.d.ts"). A scheme has two
  // letters at least, so a Windows drive ("c:/") is never taken for one.
  const bare = /^([a-z][\w+.-]+:)\/(?!\/)/i.exec(uri)?.[1];
  const full = bare ? `${bare}//${uri.slice(bare.length)}` : uri;
  const scheme = /^[a-z][\w+.-]*:\/\//i.exec(full)?.[0];
  if (!scheme) return full;
  try {
    return scheme + decodeURIComponent(full.slice(scheme.length));
  } catch {
    return full;
  }
}

export const dirOf = (name: string) => {
  const at = name.lastIndexOf("/");
  return at > name.indexOf("://") + 3 ? name.slice(0, at) : name;
};
const baseOf = (name: string) => name.slice(name.lastIndexOf("/") + 1);

interface Project {
  key: string;
  dir: string;
  root: string;
  configFile?: string;
  options: TS.CompilerOptions;
  // The config's files; null for a channel's loose files, which are its open files.
  fileNames: Set<string> | null;
  references?: readonly TS.ProjectReference[];
  service: TS.LanguageService;
  // The load count its config was read at; it is read again after anything loads or changes.
  readAt: number;
  // Resolutions made before the last load may have missed files that are here now.
  resolvedAt: number;
}

interface Notes {
  list: Set<string>;
  deep: Set<string>;
  read: Set<string>;
  libs: Set<string>;
}
const noNotes = (): Notes => ({ list: new Set(), deep: new Set(), read: new Set(), libs: new Set() });
const noted = (notes: Notes) => notes.list.size + notes.deep.size + notes.read.size + notes.libs.size > 0;

export class Projects {
  private lists = new Map<string, Entry[] | null>();
  private deepListed = new Set<string>();
  private texts = new Map<string, { text: string | null; version: number }>();
  // TypeScript's libraries that arrived (null: there is none by that name). One still loading isn't here, so asking
  // for it notes it again and the round waits for it.
  private libs = new Map<string, string | null>();
  private libLoads = new Map<string, Promise<string | null>>();
  private libTries = new Map<string, number>();
  private projects = new Map<string, Project>();
  private roots: string[] = [];
  private notes = noNotes();
  // The open files of the round being answered.
  private open: Map<string, OpenFile> | null = null;
  private loading = new Map<string, Promise<void>>();
  // Counts loads and changes: projects read their config again and resolve imports again after one.
  private loads = 0;
  private fileVersion = 0;
  private used = new Map<string, { files: number; bytes: number }>();
  private capped = new Set<string>();
  private registry: TS.DocumentRegistry;
  private limits: { files: number; bytes: number };
  private caseSensitive: boolean;

  constructor(private ts: typeof TS, private source: Source, private openFiles: () => OpenFile[], private options: ProjectOptions = {}) {
    this.limits = options.limits ?? defaultLimits;
    this.caseSensitive = options.caseSensitive ?? true;
    this.registry = ts.createDocumentRegistry(this.caseSensitive);
  }

  // The channels' folders, as file names; only files below them are read. What was read from a folder that comes
  // back is read again: nobody watched it in between.
  setRoots(roots: string[]) {
    const next = [...new Set(roots.map(canonical))].sort((a, b) => b.length - a.length);
    if (next.length === this.roots.length && next.every((root, i) => root === this.roots[i])) return;
    const added = next.filter((root) => !this.roots.includes(root));
    this.roots = next;
    this.forget(added);
    for (const root of added) {
      this.used.delete(root);
      this.capped.delete(root);
    }
    this.forgetProjects();
    this.loads++;
  }

  // Files that changed, came or went: they and their folders are read again when TypeScript next asks; `below`,
  // everything under them too.
  changed(fileNames: string[], below = false) {
    const names = fileNames.map(canonical);
    for (const name of names) {
      this.dropText(name);
      this.lists.delete(name);
      this.lists.delete(dirOf(name));
      this.deepListed.delete(name);
    }
    if (below) this.forget(names);
    this.loads++;
  }

  private forget(folders: string[]) {
    if (!folders.length) return;
    const under = (name: string) => folders.some((folder) => name === folder || name.startsWith(`${folder}/`));
    for (const name of [...this.lists.keys()]) if (under(name)) this.lists.delete(name);
    for (const name of [...this.deepListed]) if (under(name)) this.deepListed.delete(name);
    for (const name of [...this.texts.keys()]) if (under(name)) this.dropText(name);
  }

  // Everything loaded is dropped; projects start again from the open files.
  reset() {
    this.lists.clear();
    this.deepListed.clear();
    this.texts.clear();
    this.used.clear();
    this.capped.clear();
    this.forgetProjects();
    this.loads++;
  }

  // Why some files of a channel weren't read, or "".
  limited(fileName: string): string {
    const root = this.rootOf(canonical(fileName));
    return root && this.capped.has(root) ? `More than ${this.limits.files} files or ${Math.round(this.limits.bytes / 1024 / 1024)} MB: the rest isn't read.` : "";
  }

  // Asks the language service of the file's project, loading what the answer needs first.
  async run<T>(fileName: string, ask: (service: TS.LanguageService, fileName: string, project: { options: TS.CompilerOptions }) => T, fallback: T): Promise<T> {
    const name = canonical(fileName);
    let result = fallback;
    for (let round = 0; round < maxRounds; round++) {
      this.notes = noNotes();
      this.open = null;
      const project = this.projectFor(name);
      if (project) {
        try {
          result = ask(project.service, name, project);
        } catch (e) {
          console.warn("TypeScript:", e);
          result = fallback;
        }
        project.resolvedAt = this.loads;
      }
      const notes = this.notes;
      this.notes = noNotes();
      if (!noted(notes)) return result;
      // It resolved imports while files they lead to were missing: whoever asks before they load resolves again,
      // notes the same files and waits for them, instead of keeping what failed.
      if (project) project.resolvedAt = -1;
      await this.load(notes);
    }
    return result;
  }

  // The project a file belongs to; undefined while what decides it is loading.
  projectOf(fileName: string): string | undefined {
    return this.projectFor(canonical(fileName))?.key;
  }

  private forgetProjects() {
    for (const project of this.projects.values()) project.service.dispose();
    this.projects.clear();
  }

  private rootOf(name: string): string | undefined {
    return this.roots.find((root) => name === root || name.startsWith(`${root}/`));
  }

  private openFile(name: string): OpenFile | undefined {
    this.open ??= new Map(this.openFiles().map((file) => [canonical(file.fileName), file]));
    return this.open.get(name);
  }

  private dropText(name: string) {
    const known = this.texts.get(name);
    const root = this.rootOf(name);
    if (known?.text && root) {
      const used = this.used.get(root);
      if (used) {
        used.files--;
        used.bytes -= known.text.length;
      }
    }
    this.texts.delete(name);
  }

  // A folder's entries: null when it isn't there, undefined while unknown (then it is noted).
  private entriesOf(dir: string): Entry[] | null | undefined {
    if (!this.rootOf(dir)) return null;
    if (!this.lists.has(dir)) {
      this.notes.list.add(dir);
      return undefined;
    }
    return this.lists.get(dir)!;
  }

  private same(a: string, b: string) {
    return this.caseSensitive ? a === b : a.toLowerCase() === b.toLowerCase();
  }

  private fileExists(name: string): boolean {
    if (name.startsWith(`${libRoot}/`)) return this.libExists(baseOf(name));
    if (this.openFile(name)) return true;
    if (this.texts.has(name)) return this.texts.get(name)!.text !== null;
    const root = this.rootOf(name);
    if (root && this.capped.has(root)) return false;
    const entries = this.entriesOf(dirOf(name));
    const base = baseOf(name);
    return !!entries?.some((entry) => !entry.dir && this.same(entry.name, base));
  }

  private directoryExists(name: string): boolean {
    const root = this.rootOf(name);
    if (!root) return name === libRoot || this.roots.some((each) => each.startsWith(`${name}/`));
    if (name === root) return true;
    if (this.lists.has(name)) return this.lists.get(name) !== null;
    const entries = this.entriesOf(dirOf(name));
    const base = baseOf(name);
    return !!entries?.some((entry) => entry.dir && this.same(entry.name, base));
  }

  private getDirectories(name: string): string[] {
    return (this.entriesOf(name) ?? []).filter((entry) => entry.dir).map((entry) => entry.name);
  }

  private libExists(base: string): boolean {
    if (this.libs.has(base)) return this.libs.get(base) !== null;
    this.notes.libs.add(base);
    return /^lib\.[\w.-]+\.d\.ts$/.test(base) || base === "lib.d.ts";
  }

  private readFile(name: string): string | undefined {
    const open = this.openFile(name);
    if (open) return open.text();
    if (name.startsWith(`${libRoot}/`)) {
      const base = baseOf(name);
      if (!this.libs.has(base)) {
        this.notes.libs.add(base);
        return undefined;
      }
      return this.libs.get(base) ?? undefined;
    }
    const known = this.texts.get(name);
    if (known) return known.text ?? undefined;
    if (this.fileExists(name)) this.notes.read.add(name);
    return undefined;
  }

  private versionOf(name: string): string {
    const open = this.openFile(name);
    if (open) return `open ${open.version}`;
    if (name.startsWith(`${libRoot}/`)) return "lib";
    const known = this.texts.get(name);
    return known ? `file ${known.version}` : "";
  }

  private snapshotOf(name: string): TS.IScriptSnapshot | undefined {
    const text = this.readFile(name);
    return text === undefined ? undefined : this.ts.ScriptSnapshot.fromString(text);
  }

  private fileSystemEntries(dir: string): { files: string[]; directories: string[] } {
    const entries = this.entriesOf(dir) ?? [];
    return { files: entries.filter((entry) => !entry.dir).map((entry) => entry.name), directories: entries.filter((entry) => entry.dir).map((entry) => entry.name) };
  }

  private readDirectory(dir: string, extensions?: readonly string[], excludes?: readonly string[], includes?: readonly string[], depth?: number): string[] {
    // matchFiles is what TypeScript's own file system uses for "include"; it isn't in the published API.
    const matchFiles = (this.ts as unknown as { matchFiles: (...args: unknown[]) => string[] }).matchFiles;
    return matchFiles(dir, extensions, excludes, includes, this.caseSensitive, dir, depth, (path: string) => this.fileSystemEntries(path), (path: string) => path);
  }

  private scriptKind(name: string): TS.ScriptKind {
    const { ScriptKind } = this.ts;
    const extension = /\.([cm]?[jt]sx?|json)$/i.exec(name)?.[1].toLowerCase();
    if (!extension) return this.options.language === "javascript" ? ScriptKind.JS : ScriptKind.TS;
    if (extension === "json") return ScriptKind.JSON;
    if (extension.endsWith("tsx")) return ScriptKind.TSX;
    if (extension.endsWith("jsx")) return ScriptKind.JSX;
    return extension.endsWith("ts") ? ScriptKind.TS : ScriptKind.JS;
  }

  private projectFor(name: string): Project | undefined {
    const root = this.rootOf(name);
    if (!root) return this.loose(name);
    const config = this.findConfig(name, root);
    if (config === undefined) return undefined;
    if (config) {
      const project = this.configured(config, root);
      if (!project) return undefined;
      if (project.fileNames?.has(name)) return project;
      // A solution config (Vite's templates: "files": [] and references) holds the file in a referenced project.
      let pending = false;
      for (const reference of project.references ?? []) {
        const path = canonical(reference.path.endsWith(".json") ? reference.path : `${reference.path}/tsconfig.json`);
        if (!this.rootOf(path)) continue;
        const referenced = this.configured(path, root);
        if (!referenced) pending = true;
        else if (referenced.fileNames?.has(name)) return referenced;
      }
      if (pending) return undefined;
    }
    return this.inferred(root);
  }

  // The nearest tsconfig.json or jsconfig.json from the file's folder up to the channel's; null for none,
  // undefined while folders on the way are loading.
  private findConfig(name: string, root: string): string | null | undefined {
    let pending = false;
    for (let dir = dirOf(name); ; dir = dirOf(dir)) {
      const entries = this.entriesOf(dir);
      if (entries === undefined) pending = true;
      const found = configNames.find((config) => entries?.some((entry) => !entry.dir && entry.name === config));
      if (found && !pending) return `${dir}/${found}`;
      if (dir === root || dirOf(dir) === dir) break;
    }
    return pending ? undefined : null;
  }

  private parseHost(): TS.ParseConfigHost {
    return {
      useCaseSensitiveFileNames: this.caseSensitive,
      readDirectory: (dir, extensions, excludes, includes, depth) => this.readDirectory(dir, extensions, excludes, includes, depth),
      fileExists: (path) => this.fileExists(path),
      readFile: (path) => this.readFile(path),
    };
  }

  private configured(configFile: string, root: string): Project | undefined {
    const known = this.projects.get(configFile);
    if (known && known.readAt === this.loads) return known;
    const dir = dirOf(configFile);
    if (!this.deepListed.has(dir)) {
      this.notes.deep.add(dir);
      return known;
    }
    const text = this.readFile(configFile);
    if (text === undefined) return known;
    const before = noted(this.notes);
    const json = this.ts.parseJsonText(configFile, text);
    const parsed = this.ts.parseJsonSourceFileConfigFileContent(json, this.parseHost(), dir, undefined, configFile);
    // A config extending one not loaded yet is read again once it is.
    if (!before && noted(this.notes)) return known;
    const options = parsed.options;
    const fileNames = new Set(parsed.fileNames.map(canonical));
    if (known && JSON.stringify(known.options) === JSON.stringify(options) && known.fileNames && sameSet(known.fileNames, fileNames)) {
      known.readAt = this.loads;
      return known;
    }
    known?.service.dispose();
    const project = this.createProject(configFile, dir, root, options, fileNames, configFile, parsed.projectReferences);
    this.projects.set(configFile, project);
    return project;
  }

  private inferred(root: string): Project {
    const key = `inferred ${root}`;
    return this.projects.get(key) ?? this.remember(this.createProject(key, root, root, inferredOptions(this.ts), null));
  }

  // A file outside every channel (a file opened alone) reads nothing else.
  private loose(name: string): Project {
    const key = `loose ${name}`;
    return this.projects.get(key) ?? this.remember(this.createProject(key, dirOf(name), dirOf(name), inferredOptions(this.ts), new Set([name])));
  }

  private remember(project: Project): Project {
    this.projects.set(project.key, project);
    return project;
  }

  private rootNames(project: Project): string[] {
    if (project.fileNames) return [...project.fileNames];
    // A channel's loose files: its open files that no config takes.
    const configured = [...this.projects.values()].filter((other) => other.configFile);
    return this.openFiles().map((file) => canonical(file.fileName))
      .filter((name) => this.rootOf(name) === project.root && !configured.some((other) => other.fileNames?.has(name)));
  }

  private createProject(key: string, dir: string, root: string, options: TS.CompilerOptions, fileNames: Set<string> | null, configFile?: string, references?: readonly TS.ProjectReference[]): Project {
    const project = { key, dir, root, configFile, options, fileNames, references, readAt: this.loads, resolvedAt: -1 } as Project;
    // The hooks below are read by TypeScript's language service but missing from its published types: they make it
    // resolve imports again once files they looked for have loaded.
    const host: TS.LanguageServiceHost & { hasInvalidatedResolutions(): boolean; hasInvalidatedLibResolutions(): boolean; hasChangedAutomaticTypeDirectiveNames(): boolean } = {
      getCompilationSettings: () => project.options,
      getProjectReferences: () => project.references,
      getScriptFileNames: () => this.rootNames(project),
      getScriptVersion: (name) => this.versionOf(name),
      getScriptSnapshot: (name) => this.snapshotOf(name),
      getScriptKind: (name) => this.scriptKind(name),
      getCurrentDirectory: () => project.dir,
      getDefaultLibFileName: (o) => `${libRoot}/${this.ts.getDefaultLibFileName(o)}`,
      fileExists: (name) => this.fileExists(name),
      readFile: (name) => this.readFile(name),
      directoryExists: (name) => this.directoryExists(name),
      getDirectories: (name) => this.getDirectories(name),
      readDirectory: (name, extensions, excludes, includes, depth) => this.readDirectory(name, extensions, excludes, includes, depth),
      realpath: (name) => name,
      useCaseSensitiveFileNames: () => this.caseSensitive,
      hasInvalidatedResolutions: () => project.resolvedAt < this.loads,
      hasInvalidatedLibResolutions: () => project.resolvedAt < this.loads,
      hasChangedAutomaticTypeDirectiveNames: () => project.resolvedAt < this.loads,
    };
    project.service = this.ts.createLanguageService(host, this.registry);
    return project;
  }

  private async load(notes: Notes) {
    const keys = [...notes.list].map((dir) => `list ${dir}`).concat([...notes.deep].map((dir) => `deep ${dir}`), [...notes.read].map((name) => `read ${name}`));
    const waiting = keys.map((key) => this.loading.get(key)).filter((promise): promise is Promise<void> => !!promise);
    const request: LoadRequest = {
      list: [...notes.list].filter((dir) => !this.loading.has(`list ${dir}`)),
      deep: [...notes.deep].filter((dir) => !this.loading.has(`deep ${dir}`)),
      read: [...notes.read].filter((name) => !this.loading.has(`read ${name}`) && this.allowed(name)),
    };
    for (const name of notes.read) if (!request.read.includes(name) && !this.loading.has(`read ${name}`)) this.texts.set(name, { text: null, version: ++this.fileVersion });
    const work: Promise<void>[] = [];
    if (request.list.length || request.deep.length || request.read.length) {
      const promise = this.source.load(request).then((loaded) => this.store(request, loaded), (e) => {
        console.warn("TypeScript: files didn't load:", e);
        this.store(request, { lists: {}, files: {} });
      });
      for (const dir of request.list) this.loading.set(`list ${dir}`, promise);
      for (const dir of request.deep) this.loading.set(`deep ${dir}`, promise);
      for (const name of request.read) this.loading.set(`read ${name}`, promise);
      work.push(promise.finally(() => {
        for (const dir of request.list) this.loading.delete(`list ${dir}`);
        for (const dir of request.deep) this.loading.delete(`deep ${dir}`);
        for (const name of request.read) this.loading.delete(`read ${name}`);
      }));
    }
    for (const name of notes.libs) work.push(this.loadLib(name));
    await Promise.all([...work, ...waiting]);
    this.loads++;
  }

  // Whether another file of its channel may be read; a file allowed counts until it turns out not to be there.
  private allowed(name: string): boolean {
    const root = this.rootOf(name);
    if (!root) return false;
    const used = this.used.get(root) ?? { files: 0, bytes: 0 };
    this.used.set(root, used);
    if (used.files < this.limits.files && used.bytes < this.limits.bytes) {
      used.files++;
      return true;
    }
    this.capped.add(root);
    return false;
  }

  private store(request: LoadRequest, loaded: Loaded) {
    for (const dir of [...request.list, ...request.deep]) if (!(dir in loaded.lists)) this.lists.set(dir, null);
    for (const [dir, entries] of Object.entries(loaded.lists)) this.lists.set(canonical(dir), entries);
    for (const dir of request.deep) this.deepListed.add(dir);
    for (const name of request.read) {
      const text = loaded.files[name] ?? null;
      this.dropText(name);
      this.texts.set(name, { text, version: ++this.fileVersion });
      const used = this.used.get(this.rootOf(name) ?? "");
      if (!used) continue;
      if (text === null) used.files--;
      else used.bytes += text.length;
    }
  }

  // A library with every library it references, so one round brings the whole chain.
  private async loadLib(name: string, seen = new Set<string>()): Promise<void> {
    if (seen.has(name)) return;
    seen.add(name);
    const text = await this.libText(name);
    if (!text) return;
    const references = [...text.matchAll(/^\/\/\/\s*<reference\s+lib="([^"]+)"/gm)].map((match) => `lib.${match[1].toLowerCase()}.d.ts`);
    await Promise.all(references.map((reference) => this.loadLib(reference, seen)));
  }

  // One library's text, loaded once for every round that waits for it; one that failed is tried again later.
  private libText(name: string): Promise<string | null> {
    if (this.libs.has(name)) return Promise.resolve(this.libs.get(name)!);
    const loading = this.libLoads.get(name) ?? this.source.lib(name).then((text) => {
      this.libs.set(name, text);
      return text;
    }, (e) => {
      const tries = (this.libTries.get(name) ?? 0) + 1;
      this.libTries.set(name, tries);
      console.warn(`TypeScript: ${name} didn't load:`, e);
      if (tries >= maxLibTries) this.libs.set(name, null);
      return null;
    }).finally(() => this.libLoads.delete(name));
    this.libLoads.set(name, loading);
    return loading;
  }
}

function sameSet(a: Set<string>, b: Set<string>) {
  if (a.size !== b.size) return false;
  for (const item of a) if (!b.has(item)) return false;
  return true;
}
