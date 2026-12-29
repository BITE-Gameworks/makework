// Run by VS Code as its extension tests (--extensionTestsPath): opens each file of the job, waits for its language
// features and asks them what probing.cjs asks, through VS Code's API commands. The job file names where the
// answers go; VS Code quits when `run` returns.
const fs = require("node:fs");
const path = require("node:path");
const vscode = require("vscode");
const { probeFile, decodeTokens, flattenSymbols, measureUse, sleep } = require("../probing.cjs");

// How long the runner waits for the harness to say VS Code went quiet, in ms (the harness gives up after two minutes).
const goWait = 150_000;

const severities = ["error", "warning", "info", "hint"];
const endOf = (document) => document.lineAt(document.lineCount - 1).range.end;
const textOf = (content) => (typeof content === "string" ? content : content.value);

function apiFor(uri) {
  const at = (position) => new vscode.Position(position.line, position.character);
  const run = (command, ...args) => vscode.commands.executeCommand(command, uri, ...args);
  return {
    async diagnostics() {
      return vscode.languages.getDiagnostics(uri).map((d) => ({
        line: d.range.start.line, character: d.range.start.character, severity: severities[d.severity], message: d.message,
        code: String((typeof d.code === "object" ? d.code.value : d.code) ?? ""), source: d.source ?? "",
      }));
    },
    async definition(position) {
      const links = (await run("vscode.executeDefinitionProvider", at(position))) ?? [];
      return links.map((link) => ({ uri: (link.targetUri ?? link.uri).toString(), line: (link.targetSelectionRange ?? link.range ?? link.targetRange).start.line }));
    },
    async hover(position) {
      const hovers = (await run("vscode.executeHoverProvider", at(position))) ?? [];
      return hovers.flatMap((hover) => hover.contents.map(textOf)).join("\n\n");
    },
    async completion(position, trigger) {
      const list = await run("vscode.executeCompletionItemProvider", at(position), trigger);
      const labels = (list?.items ?? []).map((item) => (typeof item.label === "string" ? item.label : item.label.label));
      return { labels: labels.slice(0, 400), count: labels.length };
    },
    async fixes(position) {
      const actions = (await run("vscode.executeCodeActionProvider", new vscode.Range(at(position), at(position)), "quickfix")) ?? [];
      return actions.map((action) => action.title);
    },
    // Typing at the end of the file (measuring VS Code's use); `truncate` takes it out again and saves the file as it was.
    async end() {
      const end = endOf(vscode.window.activeTextEditor.document);
      return { line: end.line, character: end.character };
    },
    async append(text) {
      const editor = vscode.window.activeTextEditor;
      const end = endOf(editor.document);
      editor.selection = new vscode.Selection(end, end);
      await vscode.commands.executeCommand("type", { text });
      const after = endOf(editor.document);
      return { line: after.line, character: after.character };
    },
    async truncate(from) {
      const editor = vscode.window.activeTextEditor;
      await editor.edit((edit) => edit.delete(new vscode.Range(at(from), endOf(editor.document))));
      await editor.document.save();
    },
    async symbols() {
      return flattenSymbols((await run("vscode.executeDocumentSymbolProvider")) ?? [], (kind) => vscode.SymbolKind[kind] ?? String(kind));
    },
    async tokens() {
      const legend = await run("vscode.provideDocumentSemanticTokensLegend");
      const tokens = legend && (await run("vscode.provideDocumentSemanticTokens"));
      return tokens ? decodeTokens([...tokens.data], legend) : null;
    },
  };
}

exports.run = async function run() {
  const job = JSON.parse(fs.readFileSync(process.env.CODE_COMPARE_JOB, "utf8"));
  const log = (text) => fs.appendFileSync(job.log, `${text}\n`);
  const files = [];
  try {
    for (const file of job.files) {
      const uri = vscode.Uri.file(path.join(job.root, file.path));
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false });
      files.push(await probeFile(apiFor(uri), file, { ...job.options, log }));
    }
  } catch (e) {
    log(`failed: ${e?.stack ?? e}`);
  }
  // Measured with the first file open again, as the MakeWork side does, once the harness saw VS Code go quiet.
  let phases;
  if (job.options.measure && job.files.length) {
    try {
      const uri = vscode.Uri.file(path.join(job.root, job.files[0].path));
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: false });
      fs.writeFileSync(job.ready, "");
      const asked = Date.now();
      while (!fs.existsSync(job.go) && Date.now() - asked < goWait) await sleep(250);
      phases = await measureUse(apiFor(uri), job.options.measure.seconds);
    } catch (e) {
      log(`measuring failed: ${e?.stack ?? e}`);
    }
  }
  const extensions = vscode.extensions.all
    .filter((extension) => !extension.packageJSON.isBuiltin || extension.id === "vscode.typescript-language-features")
    .filter((extension) => extension.id !== "makework.code-compare-probe")
    .map((extension) => `${extension.id} ${extension.packageJSON.version}`);
  fs.writeFileSync(job.out, JSON.stringify({ editor: `VS Code ${vscode.version}`, extensions, root: job.root, files, phases }, null, 1));
};
