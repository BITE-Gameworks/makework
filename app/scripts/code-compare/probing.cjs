// What both editors are asked about each file of a project, and how long they get to be ready. CommonJS, so VS Code's
// extension host (vscode-probe/runner.cjs) loads it as well as the MakeWork driver (makework.mjs).
//
// `api` answers in shared shapes, from VS Code's API commands or from MakeWork's editor (src/plugins/builtin/code/probe.ts):
//   diagnostics(): [{ line, character, severity: "error" | "warning" | "info" | "hint", message, code, source }]
//   definition(position): [{ uri, line }]
//   hover(position): string, the hover's contents joined
//   completion(position, trigger): { labels: string[], count }
//   symbols(): [{ name, kind, line, depth }]
//   tokens(): [{ line, character, length, type, modifiers }] or null when nothing gives semantic tokens
//   fixes(position): [title], the quick fixes at a place, in the menu's order
//   failed(): why the file's language features won't come up, or "" (optional)
// Lines and characters count from 0.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const symbolKinds = ["File", "Module", "Namespace", "Package", "Class", "Method", "Property", "Field", "Constructor", "Enum",
  "Interface", "Function", "Variable", "Constant", "String", "Number", "Boolean", "Array", "Object", "Key", "Null",
  "EnumMember", "Struct", "Event", "Operator", "TypeParameter"];

// Where a probe's anchor is: the `nth` (from 1) occurrence of `find` in the text, moved `at` characters into it.
function positionOf(text, probe) {
  let index = -1;
  for (let n = 0; n < (probe.nth ?? 1); n++) {
    index = text.indexOf(probe.find, index + 1);
    if (index < 0) throw new Error(`"${probe.find}" isn't in the file ${probe.nth ?? 1} time(s).`);
  }
  const offset = index + (probe.at ?? 0);
  const before = text.slice(0, offset);
  const line = before.split("\n").length - 1;
  return { line, character: offset - (before.lastIndexOf("\n") + 1) };
}

// VS Code asks for members with the character just typed; the probe does the same after a dot.
const triggerOf = (text, position) => {
  const lineText = text.split("\n")[position.line] ?? "";
  return lineText[position.character - 1] === "." ? "." : undefined;
};

// A project file's probes with their positions, for a driver to send to an editor.
function planFile(text, file) {
  const probes = (file.probes ?? []).map((probe, index) => {
    const position = positionOf(text, probe);
    return { ...probe, id: `${probe.kind}-${index + 1}`, position, trigger: probe.kind === "completion" ? triggerOf(text, position) : undefined };
  });
  const errors = (file.errors ?? []).map((error) => {
    const position = positionOf(text, error);
    return { ...error, line: position.line, position };
  });
  return { path: file.path, probes, errors };
}

// The probe that says the file's language features are up: the one marked `ready`, else the first definition, as it
// needs the project loaded, else the first hover.
const readyProbe = (file) => file.probes.find((probe) => probe.ready) ?? file.probes.find((probe) => probe.kind === "definition")
  ?? file.probes.find((probe) => probe.kind === "hover");

async function answered(api, probe) {
  if (!probe) return false;
  if (probe.kind === "definition") return (await api.definition(probe.position)).length > 0;
  return (await api.hover(probe.position)).trim() !== "";
}

async function probeFile(api, file, { timeout = 120_000, quiet = 6_000, minimum = 3_000, log = () => {} } = {}) {
  const started = Date.now();
  const probe = readyProbe(file);
  let ready = false;
  let failed = "";
  while (Date.now() - started < timeout) {
    failed = (await api.failed?.().catch(() => "")) ?? "";
    if (failed) break;
    if (!probe) {
      ready = Date.now() - started >= minimum;
      if (ready) break;
    } else if (await answered(api, probe).catch(() => false)) {
      ready = true;
      break;
    }
    await sleep(1000);
  }
  const readyMs = Date.now() - started;
  log(`${file.path}: ${ready ? `ready after ${(readyMs / 1000).toFixed(1)} s` : failed ? `failed: ${failed}` : "not ready, probing anyway"}`);
  // Diagnostics settle once nothing has changed them for `quiet` ms (servers check in passes: rust-analyzer runs
  // cargo check after its own analysis).
  let last = JSON.stringify(await api.diagnostics().catch(() => []));
  let since = Date.now();
  const settleBy = Date.now() + timeout;
  while (Date.now() - since < quiet && Date.now() < settleBy) {
    await sleep(500);
    const now = JSON.stringify(await api.diagnostics().catch(() => []));
    if (now !== last) {
      last = now;
      since = Date.now();
    }
  }
  const results = [];
  for (const each of file.probes) {
    let result;
    try {
      if (each.kind === "definition") result = await api.definition(each.position);
      else if (each.kind === "hover") result = await api.hover(each.position);
      else if (each.kind === "completion") result = await api.completion(each.position, each.trigger);
    } catch (e) {
      result = { error: String(e?.message ?? e) };
    }
    results.push({ id: each.id, result });
  }
  // The fixes of the errors that stand for missing code (`fix`), where the editor flags them.
  const diagnostics = JSON.parse(last);
  const fixes = [];
  for (const { fix, line, position } of file.errors ?? []) {
    if (!fix) continue;
    const flagged = Array.isArray(diagnostics) ? diagnostics.find((d) => d.line === line && d.severity === "error") : undefined;
    fixes.push({ line, titles: await api.fixes(flagged ? { line, character: flagged.character } : position).catch((e) => ({ error: String(e?.message ?? e) })) });
  }
  const safely = async (ask, fallback) => {
    try {
      return await ask();
    } catch (e) {
      return { error: String(e?.message ?? e), fallback };
    }
  };
  return {
    path: file.path, ready, readyMs, failed,
    diagnostics, fixes,
    symbols: await safely(() => api.symbols(), []),
    tokens: await safely(() => api.tokens(), null),
    probes: results,
  };
}

// Semantic tokens from their relative encoding (LSP, VS Code and Monaco alike) with the legend's names.
function decodeTokens(data, legend) {
  const tokens = [];
  let line = 0;
  let character = 0;
  for (let i = 0; i + 5 <= data.length; i += 5) {
    line += data[i];
    character = data[i] === 0 ? character + data[i + 1] : data[i + 1];
    const modifiers = [];
    for (let bit = 0; bit < legend.tokenModifiers.length; bit++) if (data[i + 4] & (1 << bit)) modifiers.push(legend.tokenModifiers[bit]);
    tokens.push({ line, character, length: data[i + 2], type: legend.tokenTypes[data[i + 3]] ?? String(data[i + 3]), modifiers });
  }
  return tokens;
}

// Document symbols as one list, children after their parent.
function flattenSymbols(symbols, kindName = (kind) => symbolKinds[kind] ?? String(kind)) {
  const result = [];
  const walk = (list, depth) => {
    for (const symbol of list ?? []) {
      const range = symbol.selectionRange ?? symbol.range ?? symbol.location?.range;
      const start = range?.start ?? (range ? { line: range.startLineNumber - 1 } : { line: -1 });
      result.push({ name: symbol.name, kind: kindName(symbol.kind), line: start.line, depth });
      walk(symbol.children, depth + 1);
    }
  };
  walk(symbols, 0);
  return result;
}

// How an editor's use is measured (`--measure`): `seconds` of coding, a quiet time for what it set off, then `seconds`
// of waiting.
const measuring = { settle: 10_000, every: 1_000 };

// Coding while measured: on a new last line of the file, a key every second with completion asked for where it went,
// as someone writing; then the line goes again. `api` types through the editor, so its language features see keys.
async function typeAndComplete(api, seconds) {
  const word = "total ";
  const start = await api.end();
  await api.append("\n");
  const from = Date.now();
  for (let i = 0; Date.now() - from < seconds * 1000; i++) {
    const at = await api.append(word[i % word.length]);
    await api.completion(at).catch(() => null);
    await sleep(from + (i + 1) * measuring.every - Date.now());
  }
  const to = Date.now();
  await api.truncate(start);
  return { name: "coding", from, to };
}

// The phases both editors go through, as { name, from, to }: coding, then waiting after a quiet time.
async function measureUse(api, seconds) {
  const coding = await typeAndComplete(api, seconds);
  await sleep(measuring.settle);
  const from = Date.now();
  await sleep(seconds * 1000);
  return [coding, { name: "idle", from, to: Date.now() }];
}

module.exports = { planFile, positionOf, probeFile, decodeTokens, flattenSymbols, symbolKinds, sleep, measureUse, measuring };
