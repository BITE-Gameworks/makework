import { deflateSync } from "fflate";
import { describe, expect, it } from "vitest";
import { commandPaths, networkPaths, pastedLayers } from "../../../../src/plugins/builtin/design/kiwiPaste";
import { decodeMessage, decodeSchema } from "../../../../src/plugins/builtin/design/kiwi";

// A kiwi writer, just enough to build what a design app puts on the clipboard.
class Writer {
  bytes: number[] = [];
  byte(v: number) { this.bytes.push(v & 255); }
  varUint(v: number) {
    do {
      const b = v & 127;
      v >>>= 7;
      this.byte(v ? b | 128 : b);
    } while (v);
  }
  varInt(v: number) { this.varUint((v << 1) ^ (v >> 31)); }
  varFloat(v: number) {
    const bits = new Int32Array(new Float32Array([v]).buffer)[0];
    if (bits === 0) return this.byte(0);
    const out = (bits >>> 23) | (bits << 9);
    for (let i = 0; i < 4; i++) this.byte(out >>> (i * 8));
  }
  string(s: string) {
    for (const b of new TextEncoder().encode(s)) this.byte(b);
    this.byte(0);
  }
  done() { return Uint8Array.from(this.bytes); }
}

const builtin = ["bool", "byte", "int", "uint", "float", "string", "int64", "uint64"];
type FieldDef = [name: string, type: string, isArray?: boolean];
type Def = { name: string; kind: 0 | 1 | 2; fields: FieldDef[] | string[] };

const defs: Def[] = [
  { name: "NodeType", kind: 0, fields: ["NONE", "DOCUMENT", "CANVAS", "GROUP", "FRAME", "VECTOR", "RECTANGLE", "TEXT"] },
  { name: "PaintType", kind: 0, fields: ["SOLID", "GRADIENT_LINEAR", "IMAGE"] },
  { name: "GUID", kind: 1, fields: [["sessionID", "uint"], ["localID", "uint"]] },
  { name: "Color", kind: 1, fields: [["r", "float"], ["g", "float"], ["b", "float"], ["a", "float"]] },
  { name: "Vector", kind: 1, fields: [["x", "float"], ["y", "float"]] },
  { name: "Matrix", kind: 1, fields: [["m00", "float"], ["m01", "float"], ["m02", "float"], ["m10", "float"], ["m11", "float"], ["m12", "float"]] },
  { name: "ParentIndex", kind: 2, fields: [["guid", "GUID"], ["position", "string"]] },
  { name: "Paint", kind: 2, fields: [["type", "PaintType"], ["color", "Color"], ["opacity", "float"], ["visible", "bool"]] },
  { name: "TextData", kind: 2, fields: [["characters", "string"]] },
  { name: "FontName", kind: 2, fields: [["family", "string"], ["style", "string"]] },
  { name: "VectorData", kind: 2, fields: [["vectorNetworkBlob", "uint"], ["normalizedSize", "Vector"]] },
  { name: "Blob", kind: 2, fields: [["bytes", "byte", true]] },
  {
    name: "NodeChange", kind: 2, fields: [
      ["guid", "GUID"], ["parentIndex", "ParentIndex"], ["type", "NodeType"], ["name", "string"], ["size", "Vector"],
      ["transform", "Matrix"], ["fillPaints", "Paint", true], ["cornerRadius", "float"], ["textData", "TextData"],
      ["fontSize", "float"], ["fontName", "FontName"], ["vectorData", "VectorData"], ["internalOnly", "bool"], ["mask", "bool"],
    ],
  },
  { name: "Message", kind: 2, fields: [["nodeChanges", "NodeChange", true], ["blobs", "Blob", true]] },
];
const defIndex = (name: string) => defs.findIndex((d) => d.name === name);

function writeSchema(): Uint8Array {
  const w = new Writer();
  w.varUint(defs.length);
  for (const d of defs) {
    w.string(d.name);
    w.byte(d.kind);
    w.varUint(d.fields.length);
    d.fields.forEach((f, i) => {
      if (typeof f === "string") {
        w.string(f);
        w.varInt(0);
        w.byte(0);
        w.varUint(i);
        return;
      }
      w.string(f[0]);
      w.varInt(builtin.includes(f[1]) ? ~builtin.indexOf(f[1]) : defIndex(f[1]));
      w.byte(f[2] ? 1 : 0);
      w.varUint(i + 1);
    });
  }
  return w.done();
}

type Value = number | string | boolean | Uint8Array | Value[] | { [k: string]: Value };

function writeValue(w: Writer, type: string, value: Value) {
  if (type === "uint") return w.varUint(value as number);
  if (type === "float") return w.varFloat(value as number);
  if (type === "string") return w.string(value as string);
  if (type === "bool") return w.byte(value ? 1 : 0);
  const d = defs[defIndex(type)];
  if (d.kind === 0) return w.varUint((d.fields as string[]).indexOf(value as string));
  const fields = d.fields as FieldDef[];
  const record = value as { [k: string]: Value };
  if (d.kind === 1) return fields.forEach(([name, t]) => writeValue(w, t, record[name]));
  fields.forEach(([name, t, isArray], i) => {
    if (!(name in record)) return;
    w.varUint(i + 1);
    if (!isArray) return writeValue(w, t, record[name]);
    const items = record[name] as Value[] | Uint8Array;
    w.varUint(items.length);
    for (const item of items) t === "byte" ? w.byte(item as number) : writeValue(w, t, item as Value);
  });
  w.varUint(0);
}

function clipboardHtml(message: { [k: string]: Value }): string {
  const w = new Writer();
  writeValue(w, "Message", message);
  const chunks = [deflateSync(writeSchema()), deflateSync(w.done())];
  const header = [...new TextEncoder().encode("fig-kiwi"), 15, 0, 0, 0];
  const body = chunks.flatMap((c) => [c.length & 255, (c.length >> 8) & 255, (c.length >> 16) & 255, c.length >>> 24, ...c]);
  const base64 = btoa(String.fromCharCode(...header, ...body));
  return `<meta charset="utf-8"><span data-buffer="<!--(figma)${base64}(/figma)-->"></span>`;
}

const guid = (localID: number) => ({ sessionID: 1, localID });
const at = (x: number, y: number) => ({ m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y });
const red = { type: "SOLID", color: { r: 1, g: 0, b: 0, a: 1 }, opacity: 1, visible: true };

describe("kiwi", () => {
  it("reads a message by its schema", () => {
    const w = new Writer();
    writeValue(w, "Message", { nodeChanges: [{ name: "A", size: { x: 1.5, y: -2 } }], blobs: [{ bytes: Uint8Array.from([1, 2, 3]) }] });
    const message = decodeMessage(decodeSchema(writeSchema()), w.done());
    expect(message).toMatchObject({ nodeChanges: [{ name: "A", size: { x: 1.5, y: -2 } }] });
    expect([...(message.blobs as { bytes: Uint8Array }[])[0].bytes]).toEqual([1, 2, 3]);
  });
});

describe("pasting layers from another design app", () => {
  it("turns a frame with a rectangle and a text into layers", async () => {
    const html = clipboardHtml({
      nodeChanges: [
        { guid: guid(0), type: "DOCUMENT", name: "Document" },
        { guid: guid(1), parentIndex: { guid: guid(0), position: "!" }, type: "CANVAS", name: "Page 1" },
        { guid: guid(2), parentIndex: { guid: guid(1), position: "!" }, type: "FRAME", name: "Card", size: { x: 200, y: 100 }, transform: at(500, 300), fillPaints: [red] },
        { guid: guid(4), parentIndex: { guid: guid(2), position: "#" }, type: "TEXT", name: "Title", size: { x: 80, y: 20 }, transform: at(10, 10),
          textData: { characters: "Hello" }, fontSize: 18, fontName: { family: "Roboto", style: "Bold Italic" } },
        { guid: guid(3), parentIndex: { guid: guid(2), position: "\"" }, type: "RECTANGLE", name: "Box", size: { x: 50, y: 40 }, transform: at(20, 30), cornerRadius: 6 },
      ],
      blobs: [],
    });
    const nodes = (await pastedLayers(html))!;
    expect(nodes.map((n) => [n.kind, n.name, n.parent_ref !== undefined, n.z])).toEqual([
      ["frame", "Card", false, 1], ["rect", "Box", true, 1], ["text", "Title", true, 2],
    ]);
    expect(nodes[0]).toMatchObject({ x: 500, y: 300, width: 200, height: 100 });
    expect(nodes[0].props.fills[0]).toMatchObject({ color: "#ff0000", opacity: 1 });
    expect(nodes[1]).toMatchObject({ x: 20, y: 30, parent_ref: nodes[0].ref });
    expect(nodes[1].props.radius).toBe(6);
    expect(nodes[2].props).toMatchObject({ text: "Hello", textStyle: { family: "Roboto", size: 18, weight: 700, italic: true } });
  });

  it("leaves out layers on the source's hidden page of components", async () => {
    const html = clipboardHtml({
      nodeChanges: [
        { guid: guid(1), type: "CANVAS", name: "Internal", internalOnly: true },
        { guid: guid(2), parentIndex: { guid: guid(1), position: "!" }, type: "RECTANGLE", name: "Hidden", size: { x: 1, y: 1 }, transform: at(0, 0) },
        { guid: guid(3), type: "CANVAS", name: "Page" },
        { guid: guid(4), parentIndex: { guid: guid(3), position: "!" }, type: "RECTANGLE", name: "Shown", size: { x: 1, y: 1 }, transform: at(0, 0) },
      ],
      blobs: [],
    });
    expect((await pastedLayers(html))!.map((n) => n.name)).toEqual(["Shown"]);
  });

  it("places a mirrored group's layers where the source shows them", async () => {
    const mirrored = { m00: -1, m01: 0, m02: 110, m10: 0, m11: 1, m12: 50 };
    const html = clipboardHtml({
      nodeChanges: [
        { guid: guid(1), type: "CANVAS", name: "Page" },
        { guid: guid(2), parentIndex: { guid: guid(1), position: "!" }, type: "GROUP", name: "Half", size: { x: 10, y: 20 }, transform: mirrored },
        { guid: guid(3), parentIndex: { guid: guid(2), position: "!" }, type: "RECTANGLE", name: "Part", size: { x: 4, y: 20 }, transform: at(0, 0) },
      ],
      blobs: [],
    });
    const [group, part] = (await pastedLayers(html))!;
    // The source shows the group over x 100 to 110, and the part at its right edge (x 106 to 110).
    expect(group).toMatchObject({ x: 100, y: 50, width: 10, height: 20 });
    expect(Math.abs(group.rotation!)).toBeCloseTo(180);
    const corner = { x: group.x + group.width - part.x - part.width, y: group.y + group.height - part.y - part.height };
    expect(corner.x).toBeCloseTo(106);
    expect(corner.y).toBeCloseTo(50);
  });

  it("keeps masks", async () => {
    const html = clipboardHtml({
      nodeChanges: [
        { guid: guid(1), type: "CANVAS", name: "Page" },
        { guid: guid(2), parentIndex: { guid: guid(1), position: "!" }, type: "RECTANGLE", name: "Shape", size: { x: 10, y: 10 }, transform: at(0, 0), mask: true },
        { guid: guid(3), parentIndex: { guid: guid(1), position: "\"" }, type: "RECTANGLE", name: "Content", size: { x: 20, y: 20 }, transform: at(0, 0) },
      ],
      blobs: [],
    });
    expect((await pastedLayers(html))!.map((n) => [n.name, n.props.mask])).toEqual([["Shape", true], ["Content", false]]);
  });

  it("turns image fills into placeholders", async () => {
    const html = clipboardHtml({
      nodeChanges: [
        { guid: guid(1), type: "CANVAS", name: "Page" },
        { guid: guid(2), parentIndex: { guid: guid(1), position: "!" }, type: "RECTANGLE", name: "Photo", size: { x: 30, y: 20 },
          transform: at(0, 0), fillPaints: [{ type: "IMAGE", opacity: 1, visible: true }] },
      ],
      blobs: [],
    });
    expect((await pastedLayers(html))![0].props.fills).toHaveLength(1);
  });

  it("is not a copy of layers without its buffer", async () => {
    expect(await pastedLayers("<p>hello</p>")).toBeNull();
  });
});

const floats = (command: number, ...values: number[]) => {
  const out = new Uint8Array(1 + values.length * 4);
  out[0] = command;
  values.forEach((v, i) => new DataView(out.buffer).setFloat32(1 + i * 4, v, true));
  return [...out];
};

describe("pasted geometry", () => {
  it("reads commands into closed paths with cubic handles", () => {
    const blob = Uint8Array.from([...floats(1, 0, 0), ...floats(2, 10, 0), ...floats(3, 10, 10, 0, 10), ...floats(2, 0, 0), 0]);
    const [path] = commandPaths(blob);
    expect(path.closed).toBe(true);
    expect(path.points).toHaveLength(3);
    expect(path.points[1].out!.x).toBeCloseTo(10);
    expect(path.points[1].out!.y).toBeCloseTo(20 / 3);
  });

  it("chains an open vector network into one path", () => {
    const view = new DataView(new ArrayBuffer(12 + 3 * 12 + 2 * 28));
    [3, 2, 0].forEach((v, i) => view.setUint32(i * 4, v, true));
    [[0, 0], [10, 0], [10, 10]].forEach(([x, y], i) => {
      view.setFloat32(12 + i * 12 + 4, x, true);
      view.setFloat32(12 + i * 12 + 8, y, true);
    });
    // The second segment is stored backwards, from vertex 2 to vertex 1.
    [[0, 1], [2, 1]].forEach(([start, end], i) => {
      const o = 48 + i * 28;
      view.setUint32(o + 4, start, true);
      view.setUint32(o + 16, end, true);
    });
    const paths = networkPaths(new Uint8Array(view.buffer), { x: 2, y: 2 })!;
    expect(paths).toHaveLength(1);
    expect(paths[0].closed).toBe(false);
    expect(paths[0].points.map((p) => [p.x, p.y])).toEqual([[0, 0], [20, 0], [20, 20]]);
  });
});
