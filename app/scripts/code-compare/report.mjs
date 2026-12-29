// The comparison: for each project, what each editor answered and whether MakeWork's answer is VS Code's.
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const real = (file) => {
  try {
    return existsSync(file) ? realpathSync(file) : file;
  } catch {
    return file;
  }
};

// A file an answer points at, relative to the project; files elsewhere (libraries, the standard library) by name.
function shownPath(uri, root) {
  let file = uri;
  try {
    if (uri.startsWith("file:")) file = fileURLToPath(uri);
    else if (/^[a-z][\w+.-]*:/i.test(uri)) return `(${uri.split(":")[0]}) ${decodeURIComponent(uri.split("/").pop() ?? uri)}`;
  } catch {
    return uri;
  }
  const relative = path.relative(real(root), real(file));
  const inside = relative && !relative.startsWith("..") && !path.isAbsolute(relative);
  return (inside ? relative.split(path.sep).join("/") : `(outside) ${path.basename(file)}`).replace(/python3\.\d+/g, "python3.x");
}

const firstLine = (text) => String(text ?? "").split("\n").map((line) => line.trim())
  .find((line) => line && !line.startsWith("```") && line !== "---")?.replace(/\s+/g, " ") ?? "";
const quote = (text, length = 90) => {
  const line = String(text).replace(/\s+/g, " ").trim();
  return `"${line.length > length ? `${line.slice(0, length - 1)}...` : line}"`;
};
// A completion's name as it reads: servers mark labels (clangd puts a space or a dot before them for an include it
// would add) and add signatures ("value() const").
const nameOf = (label) => String(label).replace(/^[\s\u2022]+/, "").split(/[\s(<]/)[0];
const offers = (value, label) => value.labels.some((each) => nameOf(each) === label);
const failedAnswer = (value) => value && typeof value === "object" && !Array.isArray(value) && "error" in value;

function describe(kind, value, root, probe) {
  if (value === undefined) return "(not run)";
  if (failedAnswer(value)) return `failed: ${value.error}`;
  if (kind === "definition") return value.length ? [...new Set(value.map((link) => `${shownPath(link.uri, root)}:${link.line + 1}`))].join(", ") : "nothing";
  if (kind === "hover") return value ? quote(firstLine(value)) : "nothing";
  const has = (probe.expect ?? []).filter((label) => offers(value, label));
  return `${value.count} items${probe.expect ? `, has ${has.length ? has.join(", ") : "none"} of ${probe.expect.join(", ")}` : ""}`;
}

function sameAnswer(kind, a, b, rootA, rootB, probe) {
  if (a === undefined || b === undefined || failedAnswer(a) || failedAnswer(b)) return "differs";
  if (kind === "definition") {
    const set = (value, root) => [...new Set(value.map((link) => `${shownPath(link.uri, root)}:${link.line + 1}`))].sort().join(",");
    return set(a, rootA) === set(b, rootB) ? "same" : "differs";
  }
  if (kind === "hover") {
    if (!a && !b) return "same";
    if (!a || !b) return "differs";
    return firstLine(a) === firstLine(b) ? "same" : "both answer";
  }
  const has = (value) => (probe.expect ?? []).filter((label) => offers(value, label)).join(",");
  return has(a) === has(b) && (a.count > 0) === (b.count > 0) ? "same" : "differs";
}

const fixesAt = (answers, line) => {
  const titles = answers?.fixes?.find((each) => each.line === line)?.titles;
  return Array.isArray(titles) ? titles : [];
};
// Fixes have other names in each editor, so offering some counts as a match.
const sameFixes = (reference, own) => {
  if (!reference.length !== !own.length) return own.length ? "only MakeWork has one" : "differs";
  return reference.join() === own.join() ? "same" : "both answer";
};

const flagged = (diagnostics, line) => (Array.isArray(diagnostics) ? diagnostics : [])
  .filter((d) => d.line === line && (d.severity === "error" || d.severity === "warning"));
const diagnosticText = (d) => `${d.severity}${d.code ? ` ${d.source ? `${d.source} ` : ""}${d.code}` : ""} ${quote(d.message, 80)}`;

function tokenSummary(tokens) {
  if (!Array.isArray(tokens)) return "none";
  const counts = {};
  for (const token of tokens) counts[token.type] = (counts[token.type] ?? 0) + 1;
  return `${tokens.length} (${Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([type, n]) => `${type} ${n}`).join(", ")})`;
}

// MakeWork gives Monaco the modifiers that change a color as part of the type ("variable.readonly", decision 0095),
// where VS Code has the type "variable" with the modifier "readonly".
const sameKind = (reference, own) => {
  const [type, ...modifiers] = own.type.split(".");
  return type === reference.type && modifiers.every((modifier) => reference.modifiers?.includes(modifier));
};

function tokenAgreement(reference, other) {
  if (!Array.isArray(reference) || !reference.length) return Array.isArray(other) && other.length ? "differs" : "same";
  if (!Array.isArray(other)) return "differs";
  const at = new Map(other.map((token) => [`${token.line}:${token.character}`, token]));
  const placed = reference.filter((token) => at.has(`${token.line}:${token.character}`));
  const typed = placed.filter((token) => sameKind(token, at.get(`${token.line}:${token.character}`)));
  return `${placed.length} of ${reference.length} at the same place, ${typed.length} of the same kind`;
}

const symbolNames = (symbols) => (Array.isArray(symbols) ? symbols.map((s) => `${"  ".repeat(s.depth)}${s.name} (${s.kind})`) : []);

const phaseNames = { coding: "Coding", idle: "Waiting", off: "Language features off" };

// What each editor used while coding and waiting (`--measure`), with its largest kinds of processes.
function resourceLines(editors) {
  const measured = editors.filter((editor) => editor.result?.resources);
  if (!measured.length) return [];
  const lines = ["", "### Processes, memory and CPU", "", "Memory is PSS; CPU is a percent of one core.", ""];
  for (const editor of measured) {
    lines.push(`- ${editor.name}`);
    for (const [phase, summary] of Object.entries(editor.result.resources)) {
      const name = phaseNames[phase] ?? phase;
      if (!summary) {
        lines.push(`  - ${name}: not measured`);
        continue;
      }
      const largest = summary.kinds.slice(0, 6)
        .map((kind) => `${kind.kind}${kind.count > 1 ? ` x${kind.count}` : ""} ${kind.memoryMB} MB${kind.cpu >= 0.5 ? `, ${kind.cpu}%` : ""}`);
      lines.push(`  - ${name} for ${summary.seconds} s: ${summary.processes} processes, ${summary.memoryMB} MB, ${summary.cpu}% CPU (${largest.join("; ")})`);
    }
  }
  return lines;
}

// `entry`: { project, makework, web, vscode: { [profile]: result } }, a result being an editor's answers or { error };
// `web` is there only for the languages the web app handles in the page.
function projectSection(entry, tally) {
  const { project, makework } = entry;
  const editors = [
    ...Object.entries(entry.vscode).map(([profile, result]) => ({ name: profile === "default" ? "VS Code" : "VS Code with MakeWork's servers", result, reference: true })),
    { name: "MakeWork", result: makework, reference: false },
    ...("web" in entry ? [{ name: "MakeWork on the web", result: entry.web, reference: false }] : []),
  ];
  const lines = [`## ${project.name}`, ""];
  for (const editor of editors) {
    const result = editor.result;
    if (!result) lines.push(`- ${editor.name}: not run`);
    else if (result.error) lines.push(`- ${editor.name}: failed, ${result.error}`);
    else lines.push(`- ${editor.name}: ${result.editor}${result.typescript ? `, TypeScript ${result.typescript}` : ""}${result.extensions?.length ? `; ${result.extensions.join(", ")}` : ""}`);
  }
  // Each MakeWork that answered is compared with every VS Code profile that answered.
  const answered = (editor) => editor.result && !editor.result.error;
  const references = editors.filter((editor) => editor.reference && answered(editor));
  const pairs = editors.filter((editor) => !editor.reference && answered(editor))
    .flatMap((own) => references.map((reference) => ({ own, reference, same: 0, total: 0 })));
  const compare = (verdictOf, counted = true) => pairs.map((pair) => {
    const verdict = verdictOf(pair.reference.result, pair.own.result);
    if (counted) {
      pair.total++;
      if (verdict === "same" || verdict === "both answer") pair.same++;
    }
    return `  - ${pair.own.name} against ${pair.reference.name}: ${verdict}`;
  });
  for (const file of project.files) {
    const fileOf = (result) => result?.files?.find((each) => each.path === file.path);
    lines.push("", `### ${file.path}`, "");
    lines.push(`Ready: ${editors.map((editor) => {
      const answers = fileOf(editor.result);
      return `${editor.name} ${!answers ? "-" : answers.ready ? `${(answers.readyMs / 1000).toFixed(1)} s` : answers.failed ? `failed (${answers.failed})` : "never"}`;
    }).join(", ")}`, "");
    for (const error of file.errors) {
      lines.push(`- Error expected on line ${error.line + 1}, ${error.about}`);
      for (const editor of editors) {
        const found = flagged(fileOf(editor.result)?.diagnostics, error.line);
        lines.push(`  - ${editor.name}: ${found.length ? found.map(diagnosticText).join("; ") : "nothing"}`);
      }
      lines.push(...compare((reference, own) => ((flagged(fileOf(reference)?.diagnostics, error.line).length > 0) === (flagged(fileOf(own)?.diagnostics, error.line).length > 0) ? "same" : "differs")));
    }
    for (const error of file.errors.filter((each) => each.fix)) {
      lines.push(`- Quick fixes on line ${error.line + 1}, ${error.about}`);
      for (const editor of editors) {
        const titles = fixesAt(fileOf(editor.result), error.line);
        lines.push(`  - ${editor.name}: ${titles.length ? titles.slice(0, 6).map((title) => quote(title)).join(", ") : "none"}`);
      }
      lines.push(...compare((reference, own) => sameFixes(fixesAt(fileOf(reference), error.line), fixesAt(fileOf(own), error.line))));
    }
    for (const probe of file.probes) {
      const where = `line ${probe.position.line + 1}, \`${probe.find}\``;
      lines.push(`- ${probe.kind}, ${probe.about ?? ""} (${where})${probe.kind === "definition" && probe.expect ? `, expected ${probe.expect.join(" or ")}` : ""}`);
      const answerOf = (result) => fileOf(result)?.probes.find((each) => each.id === probe.id)?.result;
      for (const editor of editors) lines.push(`  - ${editor.name}: ${describe(probe.kind, answerOf(editor.result), editor.result?.root, probe)}`);
      lines.push(...compare((reference, own) => sameAnswer(probe.kind, answerOf(reference), answerOf(own), reference.root, own.root, probe)));
    }
    const expectedLines = new Set(file.errors.map((error) => error.line));
    const othersOf = (result) => (Array.isArray(fileOf(result)?.diagnostics) ? fileOf(result).diagnostics : [])
      .filter((d) => !expectedLines.has(d.line) && (d.severity === "error" || d.severity === "warning"));
    lines.push("- Other errors and warnings");
    for (const editor of editors) {
      const others = othersOf(editor.result);
      lines.push(`  - ${editor.name}: ${others.length ? others.map((d) => `line ${d.line + 1} ${diagnosticText(d)}`).join("; ") : "none"}`);
    }
    // The lines flagged beyond the expected errors: servers word and number their errors differently.
    const flaggedLines = (result) => [...new Set(othersOf(result).map((d) => d.line))].sort((a, b) => a - b).join(",");
    lines.push(...compare((reference, own) => (flaggedLines(reference) === flaggedLines(own) ? "same" : "differs")));
    lines.push("- Outline");
    for (const editor of editors) {
      const names = symbolNames(fileOf(editor.result)?.symbols);
      lines.push(`  - ${editor.name}: ${names.length ? names.map((name) => name.trim()).join(", ") : "nothing"}`);
    }
    const outlineNames = (result) => symbolNames(fileOf(result)?.symbols).map((n) => n.trim().split(" (")[0]).sort().join(",");
    lines.push(...compare((reference, own) => (outlineNames(reference) === outlineNames(own) ? "same" : "differs")));
    lines.push("- Semantic tokens");
    for (const editor of editors) lines.push(`  - ${editor.name}: ${tokenSummary(fileOf(editor.result)?.tokens)}`);
    lines.push(...compare((reference, own) => tokenAgreement(fileOf(reference)?.tokens, fileOf(own)?.tokens), false));
  }
  lines.push(...resourceLines(editors));
  const ours = editors.filter((editor) => !editor.reference);
  const scoresOf = (own) => pairs.filter((pair) => pair.own === own).map((pair) => `${pair.same} of ${pair.total} like ${pair.reference.name}`);
  const standing = (own) => (answered(own) ? scoresOf(own).join(", ") || "no VS Code answers to compare" : own.result?.error ? `failed (${own.result.error})` : "not run");
  tally.push(`${project.name}: ${ours.length > 1 ? ours.map((own) => `${own.name} ${standing(own)}`).join("; ") : standing(ours[0])}`);
  lines.splice(1, 0, "", ...ours.filter(answered).map((own) => `${own.name} answers ${scoresOf(own).join(" and ") || "-"}.`));
  return lines.join("\n");
}

export function writeReport({ entries, skipped, started, notes }) {
  const tally = [];
  const sections = entries.map((entry) => projectSection(entry, tally));
  const text = [
    "# The code view next to VS Code",
    "",
    `Run ${started.toISOString().slice(0, 16).replace("T", " ")} by scripts/code-compare. Each probe asks both editors the same question at the`,
    "same place: errors, quick fixes, go to definition, hover, completion, outline and semantic tokens. \"both answer\"",
    "means both answered with different words (servers word hovers and fixes differently) and counts as a match.",
    "",
    "## Summary",
    "",
    ...tally.map((line) => `- ${line}`),
    ...(skipped.length ? ["", "Skipped:", ...skipped.map((line) => `- ${line}`)] : []),
    ...(notes.length ? ["", "Notes:", ...notes.map((line) => `- ${line}`)] : []),
    "",
    ...sections.flatMap((section) => [section, ""]),
  ].join("\n");
  return { text, tally };
}
