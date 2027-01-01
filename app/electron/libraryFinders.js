// How a library is recognized on the disk, by the language it is for: from one path, what that language's tools need of it.
// A folder it was built in works as well as one it was installed in. No Electron imports, so tests can load this.
import fs from "node:fs/promises";
import path from "node:path";

const maxDepth = 6;
const maxEntries = 20_000;
// How deep links to folders are followed, and an "include" folder counts for a library that doesn't name its folders.
const nearDepth = 3;
// Folders with other libraries, or with nothing that a program using the library takes.
const skipped = new Set([
  ".git", "node_modules", "cmakefiles", "_deps", "3rdparty", "third_party", "thirdparty", "deps", "external", "vendor",
  "sample", "samples", "example", "examples", "test", "tests", "doc", "docs", "platforms",
]);

const statOf = (file) => fs.stat(file).catch(() => null);
const isFolder = async (file) => !!(await statOf(file))?.isDirectory();
const isFile = async (file) => !!(await statOf(file))?.isFile();
// A folder's one real path, or null when it isn't there: links (/home on some systems) would make it count twice.
const realFolder = async (file) => ((await isFolder(file)) ? fs.realpath(file).catch(() => null) : null);
const stem = (file) => path.basename(file).replace(/\.[^.]+$/, "");

// What is in `root`, the nearest first, so what lies deep in a big tree is what gets left out.
async function scan(root, skip = () => false) {
  const found = [];
  let left = maxEntries;
  let level = [root];
  for (let depth = 0; depth < maxDepth && level.length; depth++) {
    const next = [];
    for (const dir of level) {
      if (left <= 0) break;
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      left -= entries.length;
      for (const entry of entries) {
        const { name } = entry;
        const at = path.join(dir, name);
        const isDir = entry.isDirectory() || (entry.isSymbolicLink() && depth < nearDepth && await isFolder(at));
        if (isDir && (skipped.has(name.toLowerCase()) || skip(name))) continue;
        found.push({ at, dir, name, depth, isDir });
        if (isDir) next.push(at);
      }
    }
    level = next;
  }
  return found;
}

// The folders these files are in, the one written to last first: of several builds that is the one wanted.
async function foldersOf(files) {
  const times = new Map();
  await Promise.all(files.map(async ({ at, dir }) => {
    const time = (await statOf(at))?.mtimeMs ?? 0;
    times.set(dir, Math.max(times.get(dir) ?? 0, time));
  }));
  return [...times.keys()].sort((a, b) => times.get(b) - times.get(a));
}

// --- C and C++ ---

// Compilers search these by themselves, after their own headers. Named again they come first, which breaks the C++
// library's way to C's headers.
const usual = ["/usr/include", "/usr/local/include"];
const searchedAnyway = async () => new Set([...usual, ...await Promise.all(usual.map(realFolder))]);

// The include folders a CMake or pkg-config file names, as it writes them.
export function namedFolders(name, text) {
  if (/\.pc$/i.test(name)) return [...text.matchAll(/^(?:includedir\s*=\s*|Cflags:.*?-I\s*)(\S+)/gm)].map((match) => match[1]);
  return [...text.matchAll(/INCLUDE_DIR(?:S|ECTORIES)?((?:\s+"[^"\n]*")+)/g)]
    .flatMap(([, values]) => [...values.matchAll(/"([^"]*)"/g)].flatMap(([, value]) => value.split(";")));
}

// Where a named folder is. One that starts with a variable is below the place the library was installed in, which is
// somewhere above the file that names it.
async function placeOf(named, file) {
  const below = /^\$\{\w+\}[\\/](.+)$/.exec(named)?.[1];
  if (!below) return path.isAbsolute(named) && !named.includes("${") ? realFolder(named) : null;
  if (below.includes("${")) return null;
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const at = await realFolder(path.join(dir, below));
    if (at) return at;
    if (dir === path.dirname(dir)) return null;
  }
}

// `headers`: its header folders. `packages`, `pkgConfig`: where CMake and pkg-config find its files.
async function findC(root) {
  const [all, already] = await Promise.all([scan(root), searchedAnyway()]);
  const headers = new Set(), packages = new Set(), pkgConfig = new Set();
  let known = false;
  for (const { at: file, name, isDir } of all) {
    if (isDir || !/(config|targets)\.cmake$|\.pc$/i.test(name)) continue;
    const text = await fs.readFile(file, "utf8").catch(() => "");
    for (const named of new Set(namedFolders(name, text))) {
      const at = await placeOf(named, file);
      if (!at) continue;
      known = true;
      if (already.has(at)) continue;
      headers.add(at);
      (/\.pc$/i.test(name) ? pkgConfig : packages).add(path.dirname(file));
    }
  }
  const includes = all.filter(({ isDir, name, depth }) => isDir && name === "include" && depth < nearDepth);
  const own = includes.find(({ dir }) => dir === root);
  if (own) headers.add(await fs.realpath(own.at));
  if (!headers.size) {
    const hasHeaders = all.some(({ isDir, name }) => !isDir && /\.(h|hh|hpp|hxx)$/i.test(name));
    for (const folder of [...(hasHeaders ? [root] : []), ...includes.map(({ at }) => at)]) headers.add(await fs.realpath(folder));
  }
  packages.add(root);
  const useful = [...headers].filter((folder) => !already.has(folder));
  if (!useful.length && !known && !includes.length) return null;
  return { lists: { headers: useful, packages: [...packages], pkgConfig: [...pkgConfig] }, folders: useful.length };
}

// --- Python ---

// Modules compiled for Python have its tag in their name (cv2.cpython-313-x86_64-linux-gnu.so). Other .so files are plain
// libraries.
const compiledModule = /^([A-Za-z_]\w*)\.(?:(?:cpython|pypy|abi3)[\w-]*\.so|(?:[\w-]+\.)?pyd)$/;
const moduleName = (name) => /^([A-Za-z_]\w*)\.py$/.exec(name)?.[1] ?? compiledModule.exec(name)?.[1];
const projectFile = /^(pyproject\.toml|setup\.(py|cfg))$/;
const isPackage = async (folder) => (await Promise.all(["__init__.py", "__init__.pyi"].map((name) => isFile(path.join(folder, name))))).some(Boolean);

// The folders packages are installed in, when `root` is an environment or something was installed to it.
async function installedIn(root) {
  if (/^(site|dist)-packages$/.test(path.basename(root))) return [root];
  const libs = (await Promise.all(["lib", "lib64", "Lib"].map(async (name) => {
    const lib = path.join(root, name);
    const versions = (await fs.readdir(lib).catch(() => [])).filter((version) => /^python3/.test(version));
    return [lib, ...versions.map((version) => path.join(lib, version))];
  }))).flat();
  const folders = await Promise.all(libs.flatMap((lib) => ["site-packages", "dist-packages"].map((name) => realFolder(path.join(lib, name)))));
  return [...new Set(folders.filter(Boolean))];
}

async function importableIn(folder) {
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  // Packages can be links to where they are kept.
  const names = await Promise.all(entries.map(async (entry) => (entry.isDirectory() || (entry.isSymbolicLink() && await isFolder(path.join(folder, entry.name)))
    ? entry.name : moduleName(entry.name) ?? "")));
  return names.filter((name) => /^[A-Za-z]\w*$/.test(name));
}

// Where imports start for packages in `dir`. In a project the folders above them are part of their names
// (google/cloud/storage), except one that sources are usually kept in.
function importsStart(dir, projects, root) {
  let project = dir;
  while (!projects.has(project) && project !== root) project = path.dirname(project);
  const [first] = path.relative(project, dir).split(path.sep);
  if (!projects.has(project) || !first) return dir;
  return /^(src|source|lib|py|python)$/i.test(first) ? path.join(project, first) : project;
}

// `folders`: those Python has to look in for the library's packages.
async function findPython(root) {
  const installed = (await Promise.all((await installedIn(root)).map(async (folder) => ({ folder, names: await importableIn(folder) })))).filter(({ names }) => names.length);
  if (installed.length) return { lists: { folders: installed.map(({ folder }) => folder) }, names: installed.flatMap(({ names }) => names) };

  const all = await scan(root, (name) => name.startsWith(".") || name === "__pycache__" || /^docs?[_-]/i.test(name));
  // A project's own environment holds other libraries.
  const environments = all.filter(({ name }) => name === "pyvenv.cfg").map(({ dir }) => dir + path.sep);
  const own = all.filter(({ at }) => !environments.some((dir) => at.startsWith(dir)));
  const foldersWith = (pattern) => new Set(own.filter(({ isDir, name }) => !isDir && pattern.test(name)).map(({ dir }) => dir));
  const packages = foldersWith(/^__init__\.pyi?$/);
  const projects = foldersWith(projectFile);
  // The folders with packages or compiled modules, and those in them.
  const holders = new Map();
  for (const { at, dir, name, depth, isDir } of own) {
    const module = isDir ? packages.has(at) && name : compiledModule.exec(name)?.[1];
    if (!module || packages.has(dir)) continue;
    if (!holders.has(dir)) holders.set(dir, { depth, names: [] });
    holders.get(dir).names.push(module);
  }
  const src = path.join(root, "src");
  const nearest = Math.min(...[...holders.values()].map(({ depth }) => depth));
  let chosen = holders.has(src) ? [src] : [...holders.keys()].filter((dir) => holders.get(dir).depth === nearest);
  if (!chosen.length) {
    // Loose modules, or a project whose packages do without __init__.py.
    const modules = own.filter(({ dir, name, isDir }) => !isDir && moduleName(name) && !/^(setup|conftest|noxfile)\.py$/.test(name) && (dir === root || projects.has(root)));
    if (!modules.length) return null;
    const [{ dir: nearestDir }] = modules;
    chosen = [nearestDir];
    holders.set(nearestDir, { names: modules.filter(({ dir }) => dir === nearestDir).map(({ name }) => moduleName(name)) });
  }
  const folders = new Set(), names = new Set();
  for (const dir of chosen) {
    const start = importsStart(dir, projects, root);
    folders.add(start);
    for (const name of start === dir ? holders.get(dir).names : [path.relative(start, dir).split(path.sep)[0]]) names.add(name);
  }
  return { lists: { folders: [...folders] }, names: [...names] };
}

// A file or package means the folder around it, and an environment's program the environment.
async function rootOfPython(file) {
  let folder = (await isFile(file)) ? path.dirname(file) : file;
  if (/^(bin|scripts)$/i.test(path.basename(folder)) && await isFile(path.join(path.dirname(folder), "pyvenv.cfg"))) return path.dirname(folder);
  while (await isPackage(folder)) folder = path.dirname(folder);
  return folder;
}

// --- C# ---

// .NET's own, which every project has.
const ownOfDotnet = /^(mscorlib|netstandard|WindowsBase|System(\..+)?|Microsoft\.(CSharp|Win32\..+|VisualBasic(\..+)?))$/i;
const notForReferences = /^(obj|ref|refint|runtimes|analyzers|tools)$/i;
// "GodotSharp.4.7.2.nupkg" as a project names it: its name and version.
const packageLabel = (file) => stem(file).replace(/\.(?=\d+\.\d)/, " ");
const isPackageFile = (file) => /\.nupkg$/i.test(file);

function csharpFile(file) {
  const dir = path.dirname(file);
  return isPackageFile(file) ? { lists: { folders: [], feeds: [dir], references: [] }, names: [packageLabel(file)] }
    : { lists: { folders: [dir], feeds: [], references: [stem(file)] }, names: [stem(file)] };
}

// `folders`: those with its .dll files, which are the `references` a project can name. `feeds`: those with its packages.
async function findCSharp(root) {
  if (await isFile(root)) return csharpFile(root);
  const all = (await scan(root, (name) => name.startsWith("."))).filter(({ isDir }) => !isDir);
  const inside = ({ dir }) => path.relative(root, dir).split(path.sep);
  const libraries = all.filter((file) => /\.dll$/i.test(file.name) && !/\.resources\.dll$/i.test(file.name) && !ownOfDotnet.test(stem(file.name))
    && !inside(file).some((name) => notForReferences.test(name)));
  const packages = all.filter((file) => isPackageFile(file.name));
  if (!libraries.length && !packages.length) return null;
  const references = [...new Set(libraries.map(({ name }) => stem(name)))];
  return { lists: { folders: await foldersOf(libraries), feeds: await foldersOf(packages), references }, names: [...references, ...packages.map(({ name }) => packageLabel(name))] };
}

// --- Java ---

// `jars`: entries for a class path, where "folder/*" means every .jar in it.
async function findJava(root) {
  if (await isFile(root)) return { lists: { jars: [root] }, names: [stem(root)] };
  const jars = (await scan(root, (name) => name.startsWith(".") || /^j(re|dk)$/i.test(name)))
    .filter(({ isDir, name }) => !isDir && /\.jar$/i.test(name) && !/(-(sources|javadoc|tests)|^(gradle|maven)-wrapper)\.jar$/i.test(name));
  if (!jars.length) return null;
  return { lists: { jars: (await foldersOf(jars)).map((folder) => path.join(folder, "*")) }, names: [...new Set(jars.map(({ name }) => stem(name)))] };
}

// The file itself where the language links single files, else the folder it is in.
const rootAmong = (kinds) => async (file) => (kinds.test(file) || !(await isFile(file)) ? file : path.dirname(file));

// By the id of the language server whose list it is. `root`: what a given path stands for. `find`: what there is of the
// library there, or null; its `names` are what code can use. `lacks`: said when there is nothing. For a library only the
// Flatpak's host sees: `places` to ask it for (a slash at the end: only a folder), and what the first one there means.
export const finders = {
  c: {
    // A path to its .so, or to the folder of those, means the folder around it.
    async root(file) {
      const folder = (await isFile(file)) ? path.dirname(file) : file;
      return /^(lib|lib64|bin)$/i.test(path.basename(folder)) && await isFolder(folder) ? path.dirname(folder) : folder;
    },
    find: findC,
    lacks: (root) => `No C or C++ headers were found in ${root}. Pick the folder the library was built or installed in.`,
    places: (root) => [`${root}/include/`, `${root}/`],
    unseen(root, at) {
      const headers = usual.includes(at) ? [] : [at];
      return { lists: { headers, packages: [root], pkgConfig: [] }, folders: headers.length };
    },
  },
  python: {
    root: rootOfPython, find: findPython,
    lacks: (root) => `No Python package was found in ${root}. Pick the folder it is in, or a virtual environment.`,
    places: (root) => [`${root}/`],
    unseen: (root, at) => ({ lists: { folders: [at] } }),
  },
  csharp: {
    root: rootAmong(/\.(dll|nupkg)$/i), find: findCSharp,
    lacks: (root) => `No .dll or .nupkg files of a library were found in ${root}. Pick the folder it was built in.`,
    places: (root) => [root],
    unseen: (root, at) => (/\.(dll|nupkg)$/i.test(at) ? csharpFile(at) : { lists: { folders: [at], feeds: [at], references: [] } }),
  },
  java: {
    root: rootAmong(/\.jar$/i), find: findJava,
    lacks: (root) => `No .jar files were found in ${root}. Pick the folder the library was built in.`,
    places: (root) => [root],
    unseen: (root, at) => ({ lists: { jars: [/\.jar$/i.test(at) ? at : path.join(at, "*")] } }),
  },
};
