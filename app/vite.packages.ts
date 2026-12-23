// Built-in plugins that a workspace keeps as a declared plugin ship a .mwp too: members on older apps install it from
// the workspace (ADR 0048). `import("virtual:mwp/<name>")` builds src/plugins/builtin/<name>/package.ts with its
// manifest.json into a package and gives its URL: an asset in builds, a data URL while developing. The package is
// a module of its own (installed plugins can't import the app's), so it brings its own copy of what it uses.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { build, normalizePath, type Plugin } from "vite";
import solid from "vite-plugin-solid";
import { packageKeys, signatureFile, signPackageFiles, verifyPackageSignature, type PackageSignature } from "./src/plugins/packageSignature.ts";

const prefix = "virtual:mwp/";
const resolved = "\0mwp:";
const source = join(import.meta.dirname, "src");
const builtinDir = join(source, "plugins/builtin");
// Modules that stand in for app modules inside a package.
const swaps: Record<string, string> = {
  [normalizePath(join(source, "theme/icons.tsx"))]: join(source, "plugins/packageIcon.tsx"),
  [normalizePath(join(source, "core/ffmpegCore.ts"))]: join(source, "plugins/packageFfmpegCore.ts"),
};
// App state a package must never carry a second copy of: it would start its own sync, calls or theme beside the app's.
const appState = /\/src\/(shell|p2p|voice|dm|core\/(workspaces|serverless|navigation|members|account|bots|content)|theme\/store)[./]/;

function swapModules(): Plugin {
  return {
    name: "makework-package-swaps",
    enforce: "pre",
    async resolveId(id, importer, options) {
      const resolvedId = await this.resolve(id, importer, { ...options, skipSelf: true });
      return resolvedId && swaps[resolvedId.id] ? swaps[resolvedId.id] : null;
    },
  };
}

async function packageOf(name: string, define: Record<string, string>): Promise<{ bytes: Uint8Array; modules: string[]; signature: PackageSignature | null }> {
  const folder = join(builtinDir, name);
  const output = await build({
    configFile: false,
    logLevel: "warn",
    plugins: [swapModules(), solid()],
    define,
    build: {
      write: false,
      emptyOutDir: false,
      minify: true,
      lib: { entry: join(folder, "package.ts"), formats: ["es"], fileName: "client" },
      rollupOptions: { output: { codeSplitting: false } },
    },
  });
  const results = Array.isArray(output) ? output : [output];
  const chunk = results.flatMap((r) => ("output" in r ? r.output : [])).find((o) => o.type === "chunk" && o.isEntry);
  if (!chunk || chunk.type !== "chunk") throw new Error(`The ${name} package built no module.`);
  const stateful = Object.keys(chunk.modules).filter((id) => appState.test(id));
  if (stateful.length) throw new Error(`The ${name} package would carry app state: ${stateful.map((id) => id.slice(source.length + 1)).join(", ")}.`);
  const files: Record<string, Uint8Array> = {
    "manifest.json": strToU8(wholeVersion(folder, readFileSync(join(folder, "manifest.json"), "utf8"))),
    "client.js": strToU8(chunk.code),
  };
  try { files["icon.svg"] = readFileSync(join(folder, "icon.svg")); }
  catch { /* the package icon is optional */ }
  const signature = signatureFor(name, files);
  if (signature) files[signatureFile] = strToU8(JSON.stringify(signature));
  return { bytes: zipSync(files, { level: 6 }), modules: Object.keys(chunk.modules), signature };
}

// Release builds sign with MAKEWORK_PACKAGE_KEY. A build without the key (the hosted web app, built from a release's
// source) takes the release's signatures from the file MAKEWORK_PACKAGE_SIGNATURES names; the build is reproducible,
// so they match its files, and one that doesn't fails the build instead of shipping a package no app takes.
function signatureFor(name: string, files: Record<string, Uint8Array>): PackageSignature | null {
  const key = process.env.MAKEWORK_PACKAGE_KEY;
  if (key) return signPackageFiles(files, key);
  const from = process.env.MAKEWORK_PACKAGE_SIGNATURES;
  if (!from) return null;
  const signature = (JSON.parse(readFileSync(from, "utf8")) as Record<string, PackageSignature>)[name];
  if (!signature) throw new Error(`${from} has no signature for the ${name} package.`);
  if (!verifyPackageSignature(files, signature, packageKeys))
    throw new Error(`The release's signature doesn't match the ${name} package built here.`);
  return signature;
}

export function builtinPackages(define: Record<string, string>): Plugin {
  let serving = false;
  const signatures: Record<string, PackageSignature> = {};
  return {
    name: "makework-builtin-packages",
    configResolved(config) {
      serving = config.command === "serve";
    },
    // The signatures a release publishes beside its files, for builds without the key.
    generateBundle() {
      if (process.env.MAKEWORK_PACKAGE_KEY && Object.keys(signatures).length)
        this.emitFile({ type: "asset", fileName: "package-signatures.json", source: JSON.stringify(signatures, null, 2) });
    },
    resolveId(id) {
      return id.startsWith(prefix) ? resolved + id.slice(prefix.length) : null;
    },
    async load(id) {
      if (!id.startsWith(resolved)) return null;
      const name = id.slice(resolved.length);
      if (!/^[a-z]+$/.test(name)) this.error(`Unknown built-in package '${name}'.`);
      const { bytes, modules, signature } = await packageOf(name, define);
      if (signature) signatures[name] = signature;
      for (const module of modules) if (!module.startsWith("\0")) this.addWatchFile(module);
      // Read into the package directly, not imported: watched too, so a new version rebuilds it while developing.
      // Only files that exist: the dev server resolves every watched file as an import of the package.
      for (const file of ["manifest.json", "icon.svg"].map((f) => join(builtinDir, name, f)).filter((f) => existsSync(f))) this.addWatchFile(file);
      if (serving) return `export default ${JSON.stringify(`data:application/zip;base64,${Buffer.from(bytes).toString("base64")}`)};`;
      const ref = this.emitFile({ type: "asset", name: `${name}.mwp`, source: bytes });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
  };
}

// Plugin versions are one whole number, raised by one for each change.
function wholeVersion(folder: string, text: string) {
  if (!/^[1-9]\d*$/.test(String(JSON.parse(text).version)))
    throw new Error(`${folder}: manifest.json's version must be one whole number, such as "3".`);
  return text;
}
