// Libraries the person linked for code channels, by the language server whose list they are in. They give one path each;
// what is there is looked for again each time (libraryFinders.js), since a library can be built anew, and told to the
// language's server and to terminals. No Electron imports, so tests can load this.
import { mkdirSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { finders } from "./libraryFinders.js";

// Folder names that say nothing about which library it is.
const plainNames = /^(builds?|cmake-build-.*|install(ed)?|include|out|dist|debug|release|bin|lib|lib64|src|target|\.?v?env|python[\d.]*|(site|dist)-packages|net\d[\w.-]*|net(standard|coreapp)[\d.]*)$/i;
// How many of the names found in a library are shown.
const namesShown = 3;

// The path someone typed or pasted, as a whole path.
export function typedPath(typed, home = os.homedir()) {
  const text = String(typed ?? "").trim().replace(/^(["'])(.*)\1$/, "$2");
  const file = /^~(?=$|[\\/])/.test(text) ? home + text.slice(1) : text;
  if (!path.isAbsolute(file)) throw new Error(`Give the library's whole path, like ${path.join(home, "libs", "opencv")}.`);
  return path.join(path.dirname(file), path.basename(file));
}

export function libraryName(root, home = os.homedir()) {
  for (let at = root; at !== home && at !== path.dirname(at); at = path.dirname(at)) {
    if (!plainNames.test(path.basename(at))) return path.basename(at);
  }
  return path.basename(root) || root;
}

// Variables that hold lists of folders, after what the program would get anyway when it `inherits` the app's own.
export function pathVariables(lists, inherits, separator = path.delimiter) {
  return Object.fromEntries(Object.entries(lists).filter(([, folders]) => folders.length)
    .map(([name, folders]) => [name, [inherits && process.env[name], ...folders].filter(Boolean).join(separator)]));
}

// Text as MSBuild takes it literally: these characters mean something in its values.
export const msbuildText = (text) => text.replace(/[%$@'();?*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
const xml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
export const msbuildXml = (text) => xml(msbuildText(text));

// MSBuild has no variable for folders with .dll files, but reads a file that one names before its own. Projects in the
// current style look in AssemblySearchPaths, older ones in ReferencePath too. A path in the project itself goes first.
export function csharpTargets(folders) {
  const list = folders.map(msbuildXml).join(";");
  return `<Project>
  <!-- Written by MakeWork: where the libraries linked for C# are. -->
  <PropertyGroup>
    <ReferencePath>$(ReferencePath);${list}</ReferencePath>
    <AssemblySearchPaths Condition="'$(AssemblySearchPaths)' != ''">$(AssemblySearchPaths);${list}</AssemblySearchPaths>
  </PropertyGroup>
</Project>
`;
}

// `file`: where the list is kept (null: only while the app runs). `hostHas(places)`: inside Flatpak, the first of these
// that the host has, or null when it has none.
export function createCodeLibraries({ file = null, hostHas = null, home = os.homedir() } = {}) {
  let state = {};
  try {
    if (file) state = JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch {
    // Nothing was linked yet.
  }
  // Whole or not at all, one after the other: programs may be reading.
  let saving = Promise.resolve();
  const save = (at, textOf) => (saving = saving.catch(() => {}).then(async () => {
    mkdirSync(path.dirname(at), { recursive: true });
    await fs.writeFile(`${at}.part`, textOf());
    await fs.rename(`${at}.part`, at);
  }));

  const linked = (language) => (Array.isArray(state[language]?.linked) ? state[language].linked : []);
  const change = async (language, next) => {
    state[language] = { ...state[language], ...next };
    if (file) await save(file, () => JSON.stringify(state));
  };

  // The sandbox has a /usr of its own, which isn't the computer's.
  const seen = async (root) => !(hostHas && /^\/(usr|app|etc)(\/|$)/.test(root)) && !!(await fs.stat(root).catch(() => null));
  // Null when nothing is there. `unseen`: only the host can look at it.
  async function find(language, root) {
    const finder = finders[language];
    if (await seen(root)) return finder.find(root);
    const at = await hostHas?.(finder.places(root)).catch(() => null);
    return at ? { ...finder.unseen(root, at.replace(/(.)\/$/, "$1")), unseen: true } : null;
  }
  // What all of them bring, in the order they were linked.
  async function gather(language) {
    const all = (await Promise.all(linked(language).map((root) => find(language, root)))).filter(Boolean);
    return (kind) => [...new Set(all.flatMap(({ lists }) => lists[kind]))];
  }

  const targetsFile = file && path.join(path.dirname(file), "code-libraries.targets");
  let targets = "";
  async function writeTargets(folders) {
    const text = csharpTargets(folders);
    if (text === targets) return;
    await save(targetsFile, () => text);
    targets = text;
  }

  // What a language's tools are told of its linked libraries. `env`: variables for its server and for terminals.
  // `settings`: for a server that takes them as settings of the editor, by section.
  const tell = {
    // LIBRARY_PATH isn't among them: CMake takes its folders for the system's own, and programs it builds then don't
    // find the library as they start.
    async c(inherits) {
      const each = await gather("c");
      const headers = each("headers");
      return { headers, env: pathVariables({ CMAKE_PREFIX_PATH: each("packages"), CPLUS_INCLUDE_PATH: headers, C_INCLUDE_PATH: headers, PKG_CONFIG_PATH: each("pkgConfig") }, inherits) };
    },
    async python(inherits) {
      const folders = (await gather("python"))("folders");
      // Pyright asks a Python on the computer for the variable's folders, so without one it needs the setting.
      return { env: pathVariables({ PYTHONPATH: folders }, inherits), ...(folders.length && { settings: { python: { analysis: { extraPaths: folders } } } }) };
    },
    async csharp(inherits) {
      const each = await gather("csharp");
      const folders = targetsFile ? each("folders") : [];
      // MSBuild passes over a file that isn't there.
      if (folders.length) await writeTargets(folders).catch(() => {});
      return {
        references: each("references"),
        env: { ...(folders.length && { CustomBeforeMicrosoftCommonTargets: targetsFile }), ...pathVariables({ RestoreAdditionalProjectSources: each("feeds").map(msbuildText) }, inherits, ";") },
      };
    },
    async java(inherits) {
      const jars = (await gather("java"))("jars");
      // Without the variable Java looks in the folder it runs in, so that stays first. The server's own list is "lib/**":
      // this one means the same but isn't equal, so it takes away what was linked before also when nothing is left.
      return {
        env: pathVariables({ CLASSPATH: jars.length ? [".", ...jars] : [] }, inherits),
        settings: { java: { project: { referencedLibraries: ["lib/**/*.jar", ...jars.map((jar) => (jar.endsWith("*") ? `${jar}.jar` : jar))] } } },
      };
    },
  };

  return {
    // Whether libraries can be linked for it.
    has: (language) => Object.hasOwn(finders, language),
    // The path to keep of a typed one; throws when no library is there.
    async check(language, typed) {
      const root = await finders[language].root(typedPath(typed, home));
      if (await find(language, root)) return root;
      throw new Error((await seen(root)) ? finders[language].lacks(root) : `There is no file or folder ${root}.`);
    },
    link: async (language, root) => {
      if (!linked(language).includes(root)) await change(language, { linked: [...linked(language), root] });
    },
    unlink: (language, root) => change(language, { linked: linked(language).filter((each) => each !== root) }),
    // `holds`: how many header folders it has, or the names code can use of it; null when it isn't there any more.
    list: (language) => Promise.all(linked(language).map(async (root) => {
      const library = await find(language, root);
      const holds = !library ? null : library.folders !== undefined ? { folders: library.folders }
        : library.unseen && !library.names ? "unseen" : { names: library.names.slice(0, namesShown), more: Math.max(0, library.names.length - namesShown) };
      return { path: root, name: libraryName(root, home), holds };
    })),
    tell: (language, inherits) => tell[language](inherits),
    // The variables of all languages together, for a terminal.
    variables: async (inherits) => Object.assign({}, ...(await Promise.all(Object.values(tell).map((each) => each(inherits)))).map(({ env }) => env)),
    // Whether the person removed the standard library the app had downloaded, so it doesn't come back by itself.
    standardRemoved: (language) => state[language]?.standardRemoved === true,
    setStandardRemoved: (language, removed) => change(language, { standardRemoved: removed }),
  };
}
