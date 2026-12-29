import * as Y from "yjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginClient } from "../../../../src/api/client";
import { fromBase64, toBase64 } from "../../../../src/core/liveText";
import type { CodeFile } from "../../../../src/plugins/builtin/code/data";
import { exchangeText, fixedText, prepareFix, type FileFix } from "../../../../src/plugins/builtin/code/fixFiles";

// Files stored as the code plugin stores them: updates of a live text, and the plain copy.
const stored = new Map<number, { copy: string; rows: { id: number; data: string }[] }>();
let nextRow = 1;
let broken = false;
vi.mock("../../../../src/core/content", async (original) => ({
  ...(await original<object>()), contentBlob: async (hash: string) => new Blob([stored.get(Number(hash.slice(1)))!.copy]),
}));
vi.mock("../../../../src/plugins/builtin/code/data", async (original) => ({
  ...(await original<object>()), saveTextCopy: async (_api: unknown, id: number, _name: string, text: string) => void (stored.get(id)!.copy = text),
}));
const api = {
  async call(tool: string, args: { file_id: number; data: string; replaces?: string }) {
    if (broken) throw new Error("No connection.");
    const file = stored.get(args.file_id)!;
    if (tool === "list-updates") return { rows: [...file.rows] };
    if (args.replaces) file.rows = file.rows.filter((row) => !JSON.parse(args.replaces!).includes(row.id));
    file.rows.push({ id: nextRow, data: args.data });
    return { id: nextRow++ };
  },
} as unknown as PluginClient;
const fileOf = (id: number, name: string): CodeFile => ({ id, name, hash: `h${id}`, kind: "file" }) as unknown as CodeFile;
const header = fileOf(1, "shape.h"), source = fileOf(2, "shape.cpp");
const textOf = ({ id }: CodeFile) => {
  const doc = new Y.Doc();
  for (const row of stored.get(id)!.rows) Y.applyUpdate(doc, fromBase64(row.data));
  return stored.get(id)!.rows.length ? doc.getText("body").toString() : stored.get(id)!.copy;
};
// Someone else types: their update comes in beside the others.
const typed = ({ id }: CodeFile, at: number, text: string) => {
  const doc = new Y.Doc();
  for (const row of stored.get(id)!.rows) Y.applyUpdate(doc, fromBase64(row.data));
  const before = Y.encodeStateVector(doc);
  doc.getText("body").insert(at, text);
  stored.get(id)!.rows.push({ id: nextRow++, data: toBase64(Y.encodeStateAsUpdate(doc, before)) });
};
const insert = (line: number, newText: string) => ({ range: { start: { line, character: 0 }, end: { line, character: 0 } }, newText });
const fixes: FileFix[] = [
  { file: header, base: "class A {\n};\n", edits: [insert(1, "  int b();\n")] },
  { file: source, base: '#include "shape.h"\n', edits: [insert(1, "\nint A::b() {\n  // TODO: implement\n}\n")] },
];

beforeEach(() => {
  broken = false;
  stored.clear();
  stored.set(1, { copy: "class A {\n};\n", rows: [] });
  stored.set(2, { copy: '#include "shape.h"\n', rows: [] });
});

describe("a fix in files that aren't open", () => {
  it("goes into their live text and their plain copy", async () => {
    await (await prepareFix(api, "w", fixes))();
    for (const fix of fixes) {
      expect(textOf(fix.file)).toBe(fixedText(fix));
      expect(stored.get(fix.file.id)!.copy).toBe(fixedText(fix));
    }
    expect(textOf(header)).toBe("class A {\n  int b();\n};\n");
  });

  it("changes no file when one of them isn't what the fix was made for", async () => {
    await (await prepareFix(api, "w", [fixes[1]]))();
    const before = textOf(source);
    await expect(prepareFix(api, "w", fixes)).rejects.toThrow("shape.cpp changed meanwhile.");
    expect([textOf(header), textOf(source)]).toEqual(["class A {\n};\n", before]);
  });

  it("isn't written over a file that can't be read", async () => {
    broken = true;
    await expect(prepareFix(api, "w", fixes)).rejects.toThrow("No connection.");
    broken = false;
    expect(stored.get(1)).toEqual({ copy: "class A {\n};\n", rows: [] });
  });

  it("is undone and done again without what others typed since", async () => {
    await (await prepareFix(api, "w", [fixes[0]]))();
    typed(header, 0, "// Mine.\n");
    const [without, withFix] = [fixes[0].base, fixedText(fixes[0])];
    expect(await exchangeText(api, "w", header, withFix, without)).toBe("// Mine.\nclass A {\n};\n");
    expect(textOf(header)).toBe("// Mine.\nclass A {\n};\n");
    expect(await exchangeText(api, "w", header, without, withFix)).toBe("// Mine.\nclass A {\n  int b();\n};\n");
  });

  it("stays when someone changed its own lines", async () => {
    await (await prepareFix(api, "w", [fixes[0]]))();
    typed(header, "class A {\n  int b(".length, "int more");
    await expect(exchangeText(api, "w", header, fixedText(fixes[0]), fixes[0].base)).rejects.toThrow("shape.h changed there since.");
    expect(textOf(header)).toBe("class A {\n  int b(int more);\n};\n");
  });
});
