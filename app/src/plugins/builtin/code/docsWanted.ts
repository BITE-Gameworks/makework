// What documentation a file wants when the AI finds its own (autoDocs.ts): what its `docs:` comments ask for, else the
// libraries it imports. No names but those of public libraries go to a web search by themselves (publicLibraries).
import { compareText } from "../../../core/text";
import { commentOpener } from "./comments";

export interface WantedDocs {
  // Tells two of them apart. An import's has only the library, so using one more name of it starts no new search.
  key: string;
  words: string[];
  // What is asked on the web.
  query: string;
  // The library, for what an import wants. What a comment asks for goes to the web as it is.
  library?: string;
}

const mostComments = 5;
const mostLibraries = 4;
const mostNames = 5;
const mostWords = 12;
const longestComment = 200;
// Imports and comments past this are left out: a file this long is made by a program.
const mostText = 400_000;

const commentPattern = (language: string) => new RegExp(String.raw`(?:^|\s|;|\})(?:${commentOpener(language)})[ \t]*docs:[ \t]*([^\n]+)`, "gim");
const cleanComment = (text: string) => text.replace(/\*\/.*|-->.*/, "").trim().slice(0, longestComment);

function commentsOf(text: string, language: string): WantedDocs[] {
  const found = new Map<string, WantedDocs>();
  for (const [, written] of text.matchAll(commentPattern(language))) {
    const words = cleanComment(written).split(/[\s,;]+/).filter(Boolean).slice(0, mostWords);
    const query = words.join(" "), key = query.toLowerCase();
    if (query && !found.has(key) && found.size < mostComments) found.set(key, { key, words, query });
  }
  return [...found.values()];
}

// `names`: what is taken from the library. `local`: what the file calls those, and the library itself.
interface Imported { library: string; names: string[]; local: string[] }

// "a, b as c" and "{ a, b: c }" as what is taken and what it is called here.
function namesIn(list: string): Pick<Imported, "names" | "local"> {
  const pairs = list.split(",").map((part) => part.replaceAll(/[{}()]|\btype\b/g, "").trim().split(/\s+as\s+|\s*:\s*/)).filter(([name]) => /^[\w$]+$/.test(name));
  return { names: pairs.map(([name]) => name).filter((name) => name !== "default"), local: pairs.map((pair) => pair.at(-1)!) };
}

const words = (text: string) => new Set(text.split(" "));
// Every model knows these, and they come with the language.
const nodeOwn = words("assert buffer child_process crypto events fs http https module net os path process querystring readline stream timers tls tty url util vm worker_threads zlib");
const pythonOwn = words("__future__ abc argparse array ast asyncio base64 bisect builtins calendar collections concurrent configparser contextlib copy csv ctypes dataclasses "
  + "datetime decimal difflib email enum errno fnmatch fractions functools gc getpass glob gzip hashlib heapq hmac html http importlib inspect io ipaddress itertools "
  + "json keyword logging math mimetypes multiprocessing numbers operator os pathlib pickle pkgutil platform pprint queue random re secrets select shlex shutil signal "
  + "socket sqlite3 ssl stat statistics string struct subprocess sys tempfile textwrap threading time timeit tkinter tokenize traceback types typing unicodedata unittest "
  + "urllib uuid venv warnings weakref xml zipfile zlib zoneinfo");
const rustOwn = words("std core alloc crate self super");

// "solid-js/web" is part of solid-js, "@tanstack/solid-query/x" of @tanstack/solid-query.
const packageOf = (path: string) => path.split("/").slice(0, path.startsWith("@") ? 2 : 1).join("/");

function scriptImports(text: string): Imported[] {
  const found: Imported[] = [];
  const add = (path: string, clause: string) => {
    const library = packageOf(path);
    if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(library) || nodeOwn.has(library)) return;
    const braces = /\{[^}]*\}/.exec(clause)?.[0] ?? "";
    const { names, local } = namesIn(braces);
    const whole = clause.replace(braces, "").replace(/\btype\b|\*\s*as\b/g, "").split(",").map((part) => part.trim()).filter((part) => /^[\w$]+$/.test(part));
    found.push({ library, names, local: [...local, ...whole] });
  };
  for (const [, clause, path] of text.matchAll(/^[ \t]*(?:import|export)\b([^;'"`]{0,2000}?)\bfrom\s*["']([^"'\n]+)["']/gm)) add(path, clause);
  for (const [, path] of text.matchAll(/^[ \t]*import\s*["']([^"'\n]+)["']/gm)) add(path, "");
  for (const [, clause, path] of text.matchAll(/\b(?:const|let|var)\s+([^=;]{1,300}?)=\s*(?:await\s+)?(?:require|import)\(\s*["']([^"'\n]+)["']/g)) add(path, clause);
  return found;
}

function pythonImports(text: string): Imported[] {
  const found: Imported[] = [];
  for (const [, path, list] of text.matchAll(/^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]+)/gm))
    if (!path.startsWith(".")) found.push({ library: path.split(".")[0], ...namesIn(list) });
  for (const [, list] of text.matchAll(/^[ \t]*import[ \t]+([\w., \t]+)/gm))
    for (const part of list.split(",")) {
      const [path, local] = part.trim().split(/\s+as\s+/);
      const library = path.split(".")[0];
      if (library) found.push({ library, names: [], local: [local ?? library] });
    }
  return found.filter(({ library }) => !pythonOwn.has(library));
}

function rustImports(text: string): Imported[] {
  return [...text.matchAll(/^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?use[ \t]+(?:::)?(\w+)((?:::[^;]*)?);/gm)].filter(([, library]) => !rustOwn.has(library)).map(([, library, rest]) => {
    const names = [...rest.matchAll(/(\w+)(?:\s+as\s+(\w+))?\s*(?=[,}]|$)/g)].filter(([, name]) => name !== "self");
    return { library, names: names.map(([, name]) => name), local: names.map(([, name, local]) => local ?? name) };
  });
}

function goImports(text: string): Imported[] {
  const blocks = [...text.matchAll(/^import\s*\(([^)]*)\)/gm)].map(([, block]) => block);
  const single = [...text.matchAll(/^import[ \t]+([^(\n]+)$/gm)].map(([, line]) => line);
  return [...blocks, ...single].flatMap((block) => [...block.matchAll(/(?:^|\n|;)[ \t]*(\w+|\.)?[ \t]*"([^"\n]+)"/g)]).flatMap(([, local, path]) => {
    // The language's own have no domain.
    if (!path.split("/")[0].includes(".")) return [];
    const name = path.split("/").filter((part) => !/^v\d+$/.test(part)).at(-1)!;
    return [{ library: path, names: [], local: [local ?? name] }];
  });
}

// "com.google.gson.Gson" is the class Gson of com.google.gson.
const javaImports = (text: string): Imported[] => [...text.matchAll(/^[ \t]*import[ \t]+(?:static[ \t]+)?([\w.]+?)(?:\.\*)?[ \t]*;/gm)].filter(([, path]) => !/^javax?\./.test(path)).map(([, path]) => {
  const parts = path.split(".");
  const type = parts.findIndex((part) => /^[A-Z]/.test(part));
  const names = type < 0 ? [] : [parts[type]];
  return { library: parts.slice(0, type < 0 ? 3 : Math.min(3, type)).join("."), names, local: names };
});

const usings = (text: string): Imported[] => [...text.matchAll(/^[ \t]*(?:global[ \t]+)?using[ \t]+(?:static[ \t]+)?([\w.]+)[ \t]*;/gm)]
  .filter(([, path]) => !/^System(?:\.|$)/.test(path)).map(([, path]) => ({ library: path.split(".").slice(0, 3).join("."), names: [], local: [] }));

const includes = (text: string): Imported[] => [...text.matchAll(/^[ \t]*#[ \t]*include[ \t]*<([\w.+-]+)\/([\w.+/-]+)>/gm)]
  .filter(([, library]) => !["sys", "bits", "arpa", "net", "netinet", "linux"].includes(library)).map(([, library]) => ({ library, names: [], local: [library] }));

const importsIn: Record<string, (text: string) => Imported[]> = {
  typescript: scriptImports, javascript: scriptImports, python: pythonImports, rust: rustImports, go: goImports, c: includes, cpp: includes,
  java: javaImports, csharp: usings,
};

// The libraries the file uses most, in the order it imports them.
function librariesOf(text: string, language: string): WantedDocs[] {
  const libraries = new Map<string, Imported>();
  for (const { library, names, local } of importsIn[language]?.(text) ?? []) {
    const known = libraries.get(library);
    libraries.set(library, { library, names: [...known?.names ?? [], ...names], local: [...known?.local ?? [], ...local] });
  }
  const times = new Map<string, number>();
  for (const [word] of text.matchAll(/[\w$]+/g)) times.set(word, (times.get(word) ?? 0) + 1);
  const all = [...libraries.values()];
  const usedOf = ({ local }: Imported) => [...new Set(local)].reduce((sum, name) => sum + (times.get(name) ?? 0), 0);
  const used = new Map(all.map((imported) => [imported, usedOf(imported)]));
  const most = new Set(all.toSorted((a, b) => used.get(b)! - used.get(a)! || compareText(a.library, b.library)).slice(0, mostLibraries));
  return all.filter((imported) => most.has(imported)).map(({ library, names }) => {
    const taken = [...new Set(names)].slice(0, mostNames);
    // Pages say "Solid Query", not its scope.
    return { key: `import ${library}`, words: [library.split("/").at(-1)!, ...taken], query: `${library} ${taken.join(" ")}`.trim(), library };
  });
}

// `text`: the whole file.
export function wantedDocs(text: string, language: string): WantedDocs[] {
  const read = text.slice(0, mostText);
  const comments = commentsOf(read, language);
  return comments.length ? comments : librariesOf(read, language);
}

export const inDocsComment = (before: string, language: string): boolean => commentPattern(language).test(before.slice(before.lastIndexOf("\n") + 1));

// Files that say which libraries a project has from where.
export const manifestNames = ["package.json", ".npmrc", "requirements.txt", "pyproject.toml", "Cargo.toml"];
export interface Manifest { name: string; text: string }

const isRelease = (version: unknown) => typeof version === "string" && /^(?:\*|latest|next|[\^~<>=!v\s]*\d[\w.\-+\s|<>=!^~*,]*)$/.test(version.trim());
const plainName = (name: string) => name.toLowerCase().replaceAll(/[-_.]+/g, "-");

// What manifests say of each library, by plainName: whether it comes from a public registry.
type Listed = Map<string, boolean>;
function list(listed: Listed, name: string, isPublic: boolean): void {
  // One manifest that says it is private is enough.
  listed.set(plainName(name), isPublic && listed.get(plainName(name)) !== false);
}

interface NpmRegistries { own: boolean; scopes: Set<string> }
function npmRegistries(manifests: readonly Manifest[]): NpmRegistries {
  const found: NpmRegistries = { own: false, scopes: new Set() };
  for (const { text } of manifests.filter(({ name }) => name === ".npmrc"))
    for (const [, scope, address] of text.matchAll(/^[ \t]*(?:(@[\w.-]+):)?registry[ \t]*=[ \t]*(\S+)/gm)) {
      if (/^["']?https?:\/\/registry\.(?:npmjs\.org|yarnpkg\.com)\/?["']?$/.test(address)) continue;
      if (scope) found.scopes.add(scope.toLowerCase());
      else found.own = true;
    }
  return found;
}

function npmLibraries(text: string, { own, scopes }: NpmRegistries, listed: Listed): void {
  let manifest: Record<string, unknown> | null;
  try { manifest = JSON.parse(text) as Record<string, unknown> | null; } catch { return; }
  for (const kind of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"])
    for (const [name, version] of Object.entries(manifest?.[kind] ?? {}))
      list(listed, name, isRelease(version) && !own && !scopes.has(name.split("/")[0].toLowerCase()));
}

// "name[extra]>=1.0; python_version > '3'", as in requirements.txt and pyproject.toml.
function pythonRequirement(line: string, elsewhere: boolean, listed: Listed): void {
  const [, name, version] = /^([\w.-]+)\s*(?:\[[^\]]*\])?\s*([^;#]*)/.exec(line.trim()) ?? [];
  if (name) list(listed, name, !elsewhere && (!version.trim() || isRelease(version.replaceAll(/[()]/g, ""))));
}

function requirements(text: string, listed: Listed): void {
  const elsewhere = [...text.matchAll(/^[ \t]*(?:-i|--index-url|--extra-index-url|--find-links|-f)[ \t=]+(\S+)/gm)].some(([, address]) => !address.startsWith("https://pypi.org/"));
  for (const line of text.split("\n")) if (/^\s*\w/.test(line)) pythonRequirement(line, elsewhere, listed);
}

// The lines of a TOML file with the table each is in: enough for lists of dependencies.
function* tomlLines(text: string): Generator<{ table: string; line: string }> {
  let table = "";
  for (const written of text.split("\n")) {
    const line = written.trim();
    const header = /^\[+\s*([^\]]+?)\s*\]+/.exec(line);
    if (header && !line.includes("=")) table = header[1].replaceAll(/["'\s]/g, "");
    else if (line && !line.startsWith("#")) yield { table, line };
  }
}

function pyproject(text: string, listed: Listed): void {
  const lines = [...tomlLines(text)];
  const elsewhere = lines.some(({ table }) => /^tool\.(?:uv\.index|poetry\.source|pdm\.source)$/.test(table));
  let inList = false;
  for (const { table, line } of lines) {
    if (/^tool\.poetry\..*dependencies$/.test(table)) {
      const [, name, version] = /^["']?([\w.-]+)["']?\s*=\s*(.+)$/.exec(line) ?? [];
      const release = version && (/^["']([^"']*)["']/.exec(version)?.[1] ?? (/\b(?:git|path|url|source)\b/.test(version) ? "" : /\bversion\s*=\s*["']([^"']*)/.exec(version)?.[1]));
      if (name && name !== "python") list(listed, name, !elsewhere && isRelease(release));
      continue;
    }
    const begins = (table === "project" && /^dependencies\s*=/.test(line)) || (/^(?:project\.optional-dependencies|dependency-groups)$/.test(table) && /^[\w"'.-]+\s*=/.test(line));
    if (begins) inList = true;
    if (inList) for (const [, item] of line.slice(begins ? line.indexOf("=") + 1 : 0).matchAll(/["']([^"']+)["']/g)) pythonRequirement(item, elsewhere, listed);
    if (inList && /\]\s*(?:#.*)?$/.test(line)) inList = false;
  }
  // Said last, so it counts over the list above.
  for (const { table, line } of lines) if (table === "tool.uv.sources" || table.startsWith("tool.uv.sources.")) {
    const name = table.split(".")[3] ?? /^["']?([\w.-]+)["']?\s*=/.exec(line)?.[1];
    if (name) list(listed, name, false);
  }
}

function cargo(text: string, listed: Listed): void {
  const own = new Map<string, string[]>();
  for (const { table, line } of tomlLines(text)) {
    const [, single] = /(?:^|\.)(?:dev-|build-)?dependencies\.([\w-]+)$/.exec(table) ?? [];
    if (single) own.set(single, [...own.get(single) ?? [], line]);
    else if (/(?:^|\.)(?:dev-|build-)?dependencies$/.test(table)) {
      const [, name, rest] = /^([\w-]+)\s*(.*)$/.exec(line) ?? [];
      if (name) own.set(name, [...own.get(name) ?? [], rest]);
    }
  }
  for (const [name, lines] of own) {
    const said = lines.join("\n");
    const version = /^=\s*["']([^"']+)/.exec(said)?.[1] ?? /\bversion\s*=\s*["']([^"']+)/.exec(said)?.[1];
    list(listed, name, isRelease(version) && !/\b(?:path|git|registry|package|workspace)\s*=/.test(said));
  }
}

// Python modules named otherwise than what is installed for them.
const pythonPackages: Record<string, string> = {
  bs4: "beautifulsoup4", cv2: "opencv-python", dateutil: "python-dateutil", dotenv: "python-dotenv", PIL: "pillow", sklearn: "scikit-learn", yaml: "pyyaml",
};

// Whether a library's name may go to a web search: one the project's manifests list with a plain version, from no
// registry or place of its own. All others may be private.
export function publicLibraries(manifests: readonly Manifest[]): (library: string) => boolean {
  const listed: Listed = new Map();
  const registries = npmRegistries(manifests);
  for (const { name, text } of manifests) {
    if (name === "package.json") npmLibraries(text, registries, listed);
    else if (name === "requirements.txt") requirements(text, listed);
    else if (name === "pyproject.toml") pyproject(text, listed);
    else if (name === "Cargo.toml") cargo(text, listed);
  }
  return (library) => listed.get(plainName(pythonPackages[library] ?? library)) === true;
}
