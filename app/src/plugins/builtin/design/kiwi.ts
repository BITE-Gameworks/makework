// Reads messages in the kiwi format (github.com/evanw/kiwi) by interpreting their binary schema. The kiwi library
// compiles schemas into functions with `new Function`, which the app's CSP does not allow.

type Builtin = "bool" | "byte" | "int" | "uint" | "float" | "string" | "int64" | "uint64";
const builtins: Builtin[] = ["bool", "byte", "int", "uint", "float", "string", "int64", "uint64"];
const kinds = ["ENUM", "STRUCT", "MESSAGE"] as const;

interface Field {
  name: string;
  type: Builtin | number;   // a builtin, or the index of a definition
  isArray: boolean;
  value: number;            // the field's number in messages, an enum's value
}

interface Definition {
  name: string;
  kind: (typeof kinds)[number];
  fields: Field[];
}

export interface Schema {
  definitions: Definition[];
  byName: Map<string, number>;
}

export type KiwiValue = boolean | number | string | Uint8Array | KiwiValue[] | { [field: string]: KiwiValue };

const float = new Float32Array(1);
const floatBits = new Int32Array(float.buffer);
const utf8 = new TextDecoder();

export class ByteReader {
  private at = 0;
  constructor(private readonly data: Uint8Array) {}

  byte(): number {
    if (this.at >= this.data.length) throw new Error("The data ends too soon.");
    return this.data[this.at++];
  }

  bytes(length: number): Uint8Array {
    if (this.at + length > this.data.length) throw new Error("The data ends too soon.");
    const out = this.data.subarray(this.at, this.at + length);
    this.at += length;
    return out;
  }

  varUint(): number {
    let value = 0;
    let shift = 0;
    let b: number;
    do {
      b = this.byte();
      value |= (b & 127) << shift;
      shift += 7;
    } while (b & 128 && shift < 35);
    return value >>> 0;
  }

  varInt(): number {
    const v = this.varUint();
    return v & 1 ? ~(v >>> 1) : v >>> 1;
  }

  // Exponent first, so small numbers take fewer bytes; 0 is a single zero byte.
  varFloat(): number {
    const first = this.byte();
    if (first === 0) return 0;
    const rest = this.bytes(3);
    const bits = first | (rest[0] << 8) | (rest[1] << 16) | (rest[2] << 24);
    floatBits[0] = (bits << 23) | (bits >>> 9);
    return float[0];
  }

  varUint64(): bigint {
    let value = 0n;
    let shift = 0n;
    let b = this.byte();
    while (b & 128 && shift < 56n) {
      value |= BigInt(b & 127) << shift;
      shift += 7n;
      b = this.byte();
    }
    return value | (BigInt(b) << shift);
  }

  string(): string {
    const end = this.data.indexOf(0, this.at);
    if (end < 0) throw new Error("The data ends too soon.");
    const text = utf8.decode(this.data.subarray(this.at, end));
    this.at = end + 1;
    return text;
  }
}

export function decodeSchema(data: Uint8Array): Schema {
  const r = new ByteReader(data);
  const definitions: Definition[] = [];
  const count = r.varUint();
  for (let i = 0; i < count; i++) {
    const name = r.string();
    const kind = kinds[r.byte()];
    if (!kind) throw new Error("This isn't a kiwi schema.");
    const fields: Field[] = [];
    const fieldCount = r.varUint();
    for (let j = 0; j < fieldCount; j++) {
      const fieldName = r.string();
      const type = r.varInt();
      const isArray = (r.byte() & 1) === 1;
      const value = r.varUint();
      fields.push({ name: fieldName, type: type < 0 ? builtins[~type] : type, isArray, value });
    }
    definitions.push({ name, kind, fields });
  }
  return { definitions, byName: new Map(definitions.map((d, i) => [d.name, i])) };
}

function readBuiltin(r: ByteReader, type: Builtin): KiwiValue {
  switch (type) {
    case "bool": return r.byte() !== 0;
    case "byte": return r.byte();
    case "int": return r.varInt();
    case "uint": return r.varUint();
    case "float": return r.varFloat();
    case "string": return r.string();
    case "uint64": return Number(r.varUint64());
    case "int64": {
      const v = r.varUint64();
      return Number(v & 1n ? ~(v >> 1n) : v >> 1n);
    }
  }
}

function readValue(schema: Schema, r: ByteReader, type: Builtin | number): KiwiValue {
  if (typeof type === "string") return readBuiltin(r, type);
  const def = schema.definitions[type];
  if (!def) throw new Error("The schema refers to a missing type.");
  if (def.kind === "ENUM") {
    const value = r.varUint();
    return def.fields.find((f) => f.value === value)?.name ?? value;
  }
  const out: { [field: string]: KiwiValue } = {};
  if (def.kind === "STRUCT") {
    for (const field of def.fields) out[field.name] = readField(schema, r, field);
    return out;
  }
  for (let id = r.varUint(); id !== 0; id = r.varUint()) {
    const field = def.fields.find((f) => f.value === id);
    if (!field) throw new Error(`Unknown field ${id} in ${def.name}.`);
    out[field.name] = readField(schema, r, field);
  }
  return out;
}

function readField(schema: Schema, r: ByteReader, field: Field): KiwiValue {
  if (!field.isArray) return readValue(schema, r, field.type);
  const length = r.varUint();
  if (field.type === "byte") return r.bytes(length).slice();
  const list: KiwiValue[] = [];
  for (let i = 0; i < length; i++) list.push(readValue(schema, r, field.type));
  return list;
}

export function decodeMessage(schema: Schema, data: Uint8Array, root = "Message"): { [field: string]: KiwiValue } {
  const index = schema.byName.get(root);
  if (index === undefined) throw new Error(`The schema has no ${root}.`);
  return readValue(schema, new ByteReader(data), index) as { [field: string]: KiwiValue };
}
