import { describe, expect, it, vi } from "vitest";
import { semanticLegendOf } from "../../../../src/plugins/builtin/code/lsp";

describe("language server capabilities", () => {
  it("reads the semantic token legend of servers that send a whole file's tokens", () => {
    const legend = { tokenTypes: ["class", "function"], tokenModifiers: ["readonly"] };
    expect(semanticLegendOf({ semanticTokensProvider: { legend, full: true } })).toEqual(legend);
    expect(semanticLegendOf({ semanticTokensProvider: { legend: { tokenTypes: ["class"] }, full: { delta: true } } }))
      .toEqual({ tokenTypes: ["class"], tokenModifiers: [] });
    expect(semanticLegendOf({ semanticTokensProvider: { legend, range: true } })).toBeNull();
    expect(semanticLegendOf({})).toBeNull();
    expect(semanticLegendOf(undefined)).toBeNull();
  });
});

// A desktop bridge with one fake server: what the page sends is kept, and `say` delivers what the server sends.
const sent: any[] = [];
let deliver: ((id: number, event: { text?: string; exit?: number | null; errors?: string }) => void) | undefined;
const stopped: number[] = [];
let started = "";
let openInGodot = "";
// What a server says that ends instead of answering "initialize".
let endsWith = "";
let linkedSettings: Record<string, Record<string, unknown>> | undefined;
vi.mock("../../../../src/core/desktop", () => ({
  desktop: {
    code: {
      startServer: async (serverId: string) => ({ ok: !!(started = serverId), id: 7, command: "/usr/bin/fake-server", ...(serverId === "c" && { target: "x86_64-w64-windows-gnu", library: null }), ...(linkedSettings && { settings: linkedSettings }) }),
      sendServer: (_id: number, text: string) => {
        const message = JSON.parse(text);
        sent.push(message);
        if (message.method === "initialize" && endsWith) return queueMicrotask(() => deliver?.(7, { exit: 150, errors: endsWith }));
        // Godot says which project it has open before it answers.
        if (message.method === "initialize" && openInGodot) queueMicrotask(() => say({ method: "gdscript_client/changeWorkspace", params: { path: openInGodot } }));
        if (message.method === "initialize") queueMicrotask(() => say({ id: message.id, result: { capabilities: { completionProvider: { triggerCharacters: ["."] }, ...(started === "c" && { signatureHelpProvider: { triggerCharacters: ["(", ","] } }), ...(started === "gdscript" && { textDocumentSync: { save: { includeText: true } } }) } } }));
        if (message.method === "shutdown") queueMicrotask(() => say({ id: message.id, result: null }));
      },
      stopServer: (id: number) => stopped.push(id),
      onServer: (handler: typeof deliver) => {
        deliver = handler;
        return () => {};
      },
    },
  },
}));
const say = (message: object) => deliver?.(7, { text: JSON.stringify({ jsonrpc: "2.0", ...message }) });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function start(extra: Partial<Parameters<typeof import("../../../../src/plugins/builtin/code/lsp").startLsp>[0]> = {}) {
  const { startLsp } = await import("../../../../src/plugins/builtin/code/lsp");
  sent.length = 0;
  const session = await startLsp({
    serverId: "python", workspaceId: "w", channelId: 1, folder: "/runs/w/1", onDiagnostics: () => {}, onExit: () => {}, ...extra,
  });
  if ("missing" in session) throw new Error("no server");
  return session;
}

describe("the language server client", () => {
  it("lets clangd replace a \".\" with \"->\", and tells whether a server knows signatures", async () => {
    const session = await start({ serverId: "c" });
    expect(sent[0].params.capabilities.textDocument.completion.editsNearCursor).toBe(true);
    expect(sent[0].params.capabilities.textDocument.signatureHelp.signatureInformation.parameterInformation).toEqual({ labelOffsetSupport: true });
    expect(session.signatureTriggers).toEqual(["(", ","]);
    expect((await start()).signatureTriggers).toBeNull();
  });

  it("tells clangd which system to check for, and how to compile a file", async () => {
    const session = await start({ serverId: "c" });
    expect(sent[0].params.initializationOptions).toEqual({ fallbackFlags: ["--target=x86_64-w64-windows-gnu"] });
    session.compileWith({ file: "/runs/w/1/main.cpp", workingDirectory: "/runs/w/1", compilationCommand: ["clang++", "-std=gnu++20", "main.cpp"] });
    expect(sent.at(-1)).toEqual({
      jsonrpc: "2.0", method: "workspace/didChangeConfiguration",
      params: { settings: { compilationDatabaseChanges: { "/runs/w/1/main.cpp": { workingDirectory: "/runs/w/1", compilationCommand: ["clang++", "-std=gnu++20", "main.cpp"] } } } },
    });
    await start();
    expect(sent[0].params).not.toHaveProperty("initializationOptions");
  });

  it("answers workspace/configuration with the settings it was given, null for the rest", async () => {
    await start({ settings: (section) => (section === "python" ? { pythonPath: "/runs/w/1/.venv/bin/python" } : null) });
    say({ id: 40, method: "workspace/configuration", params: { items: [{ section: "python" }, { section: "python.analysis" }] } });
    await settle();
    expect(sent.find((message) => message.id === 40)?.result).toEqual([{ pythonPath: "/runs/w/1/.venv/bin/python" }, null]);
  });

  it("tells a server of the linked libraries beside the settings it asks for, and Java's by itself", async () => {
    linkedSettings = { python: { analysis: { extraPaths: ["/libs/shapes"] } } };
    await start({ settings: (section) => (section === "python" ? { pythonPath: "/python" } : null) });
    expect(sent.at(-1).method).toBe("initialized");
    say({ id: 41, method: "workspace/configuration", params: { items: [{ section: "python" }, { section: "pyright" }] } });
    await settle();
    expect(sent.find((message) => message.id === 41)?.result).toEqual([{ pythonPath: "/python", analysis: { extraPaths: ["/libs/shapes"] } }, null]);
    linkedSettings = { java: { project: { referencedLibraries: ["/libs/shapes.jar"] } } };
    await start({ serverId: "java" });
    expect(sent.at(-1)).toMatchObject({ method: "workspace/didChangeConfiguration", params: { settings: linkedSettings } });
    linkedSettings = undefined;
  });

  it("passes run folder changes on for the files a server registered to watch", async () => {
    const session = await start();
    expect(sent[0].params.capabilities.workspace.didChangeWatchedFiles).toEqual({ dynamicRegistration: true, relativePatternSupport: true });
    say({
      id: 41, method: "client/registerCapability", params: {
        registrations: [{
          id: "watch", method: "workspace/didChangeWatchedFiles",
          registerOptions: { watchers: [{ globPattern: "**/*.py" }, { globPattern: { baseUri: "file:///runs/w/1", pattern: "pyproject.toml" }, kind: 1 }] },
        }],
      },
    });
    await settle();
    expect(sent.find((message) => message.id === 41)).toEqual({ jsonrpc: "2.0", id: 41, result: null });
    session.filesChanged([
      { path: ["app", "main.py"], type: "changed" }, { path: ["pyproject.toml"], type: "changed" },
      { path: ["pyproject.toml"], type: "created" }, { path: ["README.md"], type: "created" },
    ]);
    expect(sent.at(-1)).toEqual({
      jsonrpc: "2.0", method: "workspace/didChangeWatchedFiles",
      params: { changes: [{ uri: "file:///runs/w/1/app/main.py", type: 2 }, { uri: "file:///runs/w/1/pyproject.toml", type: 1 }] },
    });
    say({ id: 42, method: "client/unregisterCapability", params: { unregisterations: [{ id: "watch", method: "workspace/didChangeWatchedFiles" }] } });
    await settle();
    const count = sent.length;
    session.filesChanged([{ path: ["app", "main.py"], type: "changed" }]);
    expect(sent.length).toBe(count);
  });

  it("reports what the server is busy with until it ends", async () => {
    const shown: unknown[] = [];
    await start({ onProgress: (progress) => shown.push(progress) });
    say({ method: "$/progress", params: { token: "index", value: { kind: "begin", title: "Indexing", percentage: 0 } } });
    say({ method: "$/progress", params: { token: "index", value: { kind: "report", message: "3/10 crates", percentage: 30 } } });
    say({ method: "$/progress", params: { token: "index", value: { kind: "end" } } });
    expect(shown).toEqual([
      { title: "Indexing", message: undefined, percentage: 0 }, { title: "Indexing", message: "3/10 crates", percentage: 30 }, null,
    ]);
  });

  it("takes edits a server asks for only while a command of a picked fix runs", async () => {
    const session = await start();
    const edit = { changes: { "file:///runs/w/1/main.py": [] } };
    const answerTo = (id: number) => sent.find((message) => message.id === id && "result" in message)?.result;
    say({ id: 50, method: "workspace/applyEdit", params: { edit } });
    await settle();
    expect(answerTo(50)).toMatchObject({ applied: false });
    const edits = session.command({ title: "Fix", command: "server.fix", arguments: [1] });
    await settle();
    const asked = sent.find((message) => message.method === "workspace/executeCommand");
    expect(asked.params).toEqual({ command: "server.fix", arguments: [1] });
    say({ id: 51, method: "workspace/applyEdit", params: { edit } });
    say({ id: asked.id, result: null });
    expect(await edits).toEqual([edit]);
    expect(answerTo(51)).toEqual({ applied: true });
    say({ id: 52, method: "workspace/applyEdit", params: { edit } });
    await settle();
    expect(answerTo(52)).toMatchObject({ applied: false });
  });

  it("gives Godot a saved file's text", async () => {
    const session = await start({ serverId: "gdscript" });
    session.open("file:///runs/w/1/a.gd", "gdscript", "extends Node");
    session.change("file:///runs/w/1/a.gd", "extends Node2D");
    session.saved("file:///runs/w/1/a.gd");
    expect(sent.at(-1)).toMatchObject({ method: "textDocument/didSave", params: { textDocument: { uri: "file:///runs/w/1/a.gd" }, text: "extends Node2D" } });
  });

  it("leaves a Godot that has another project open before it is told of any file", async () => {
    const startIn = (path: string) => {
      openInGodot = path;
      return start({ serverId: "gdscript" }).finally(() => { openInGodot = ""; });
    };
    for (const path of ["/runs/w/1/", "/runs/w/1/game", "/runs/w"]) await expect(startIn(path)).resolves.toBeTruthy();
    stopped.length = 0;
    await expect(startIn("/runs/w/10")).rejects.toThrow("another project open (/runs/w/10)");
    expect(stopped).toEqual([7]);
    expect(sent.map((message) => message.method)).toEqual(["initialize"]);
  });

  it("tells the server of a saved file and never lets it create or delete files", async () => {
    const session = await start();
    const { textDocument, workspace } = sent[0].params.capabilities;
    expect(textDocument.synchronization.didSave).toBe(true);
    expect(workspace.workspaceEdit.resourceOperations).toEqual([]);
    session.saved("file:///runs/w/1/shape.h");
    expect(sent.at(-1)).toEqual({ jsonrpc: "2.0", method: "textDocument/didSave", params: { textDocument: { uri: "file:///runs/w/1/shape.h" } } });
  });

  it("says why a server stopped that never started", async () => {
    const exits: string[] = [];
    endsWith = "It needs the .NET SDK.\n";
    try {
      await expect(start({ onExit: (message) => exits.push(message) })).rejects.toThrow("The language server stopped: It needs the .NET SDK.");
    } finally {
      endsWith = "";
    }
    expect(exits).toEqual(["The language server stopped: It needs the .NET SDK."]);
  });

  it("says a server stopped only when nobody stopped it", async () => {
    const exits: string[] = [];
    const session = await start({ onExit: (message) => exits.push(message) });
    session.stop();
    await settle();
    expect(stopped).toContain(7);
    deliver?.(7, { exit: 0, errors: "" });
    expect(exits).toEqual([]);
    await start({ onExit: (message) => exits.push(message) });
    deliver?.(7, { exit: 1, errors: "thread 'main' panicked" });
    expect(exits).toEqual(["The language server stopped: thread 'main' panicked"]);
  });
});
