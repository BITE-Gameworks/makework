// Finding services on the local network over multicast DNS, just what the AI Node needs (docs/ai.md, Being found):
// it answers for its service type with its name and port, and the desktop app asks who is there. A small subset of
// RFC 6762: PTR questions, PTR and TXT answers.
import { createSocket } from "node:dgram";

const group = "224.0.0.251";
const mdnsPort = 5353;
const ptrType = 12;
const txtType = 16;
const inClass = 1;

function encodeName(name) {
  const parts = name.replace(/\.$/, "").split(".");
  const bytes = [];
  for (const part of parts) {
    const label = Buffer.from(part, "utf8").subarray(0, 63);
    bytes.push(label.length, ...label);
  }
  bytes.push(0);
  return Buffer.from(bytes);
}

function readName(message, offset) {
  const labels = [];
  let at = offset;
  let end = -1;
  for (let jumps = 0; jumps < 20; jumps++) {
    if (at >= message.length) throw new Error("Name runs past the message.");
    const length = message[at];
    if (length === 0) {
      if (end < 0) end = at + 1;
      return { name: labels.join("."), end };
    }
    if ((length & 0xc0) === 0xc0) {
      if (end < 0) end = at + 2;
      at = ((length & 0x3f) << 8) | message[at + 1];
      continue;
    }
    labels.push(message.subarray(at + 1, at + 1 + length).toString("utf8"));
    at += 1 + length;
  }
  throw new Error("Too many name pointers.");
}

function header(id, flags, questions, answers) {
  const h = Buffer.alloc(12);
  h.writeUInt16BE(id, 0);
  h.writeUInt16BE(flags, 2);
  h.writeUInt16BE(questions, 4);
  h.writeUInt16BE(answers, 6);
  return h;
}

function record(name, type, cacheFlush, ttl, data) {
  const fixed = Buffer.alloc(10);
  fixed.writeUInt16BE(type, 0);
  fixed.writeUInt16BE(inClass | (cacheFlush ? 0x8000 : 0), 2);
  fixed.writeUInt32BE(ttl, 4);
  fixed.writeUInt16BE(data.length, 8);
  return Buffer.concat([encodeName(name), fixed, data]);
}

function txtData(fields) {
  const parts = Object.entries(fields).map(([k, v]) => {
    const entry = Buffer.from(`${k}=${v}`, "utf8").subarray(0, 255);
    return Buffer.concat([Buffer.from([entry.length]), entry]);
  });
  return Buffer.concat(parts);
}

function readTxt(data) {
  const fields = {};
  for (let at = 0; at < data.length;) {
    const length = data[at];
    const text = data.subarray(at + 1, at + 1 + length).toString("utf8");
    const eq = text.indexOf("=");
    if (eq > 0) fields[text.slice(0, eq)] = text.slice(eq + 1);
    at += 1 + length;
  }
  return fields;
}

/** The questions and records in a message. */
export function parseMessage(message) {
  const flags = message.readUInt16BE(2);
  const questions = message.readUInt16BE(4);
  const counts = message.readUInt16BE(6) + message.readUInt16BE(8) + message.readUInt16BE(10);
  let at = 12;
  const asked = [];
  for (let i = 0; i < questions; i++) {
    const { name, end } = readName(message, at);
    asked.push({ name, type: message.readUInt16BE(end) });
    at = end + 4;
  }
  const records = [];
  for (let i = 0; i < counts; i++) {
    const { name, end } = readName(message, at);
    const type = message.readUInt16BE(end);
    const length = message.readUInt16BE(end + 8);
    const dataAt = end + 10;
    const data = message.subarray(dataAt, dataAt + length);
    records.push({ name, type, data: type === ptrType ? readName(message, dataAt).name : type === txtType ? readTxt(data) : null });
    at = dataAt + length;
  }
  return { response: (flags & 0x8000) !== 0, asked, records };
}

/** A question for every instance of `type` ("_makework-ai._tcp.local"). */
export function question(type) {
  const fixed = Buffer.alloc(4);
  fixed.writeUInt16BE(ptrType, 0);
  fixed.writeUInt16BE(inClass, 2);
  return Buffer.concat([header(0, 0, 1, 0), encodeName(type), fixed]);
}

/** The answer an instance gives: its name under the type, and its fields. */
export function answer(type, instance, fields, ttl = 120) {
  const full = `${instance}.${type}`;
  return Buffer.concat([header(0, 0x8400, 0, 2), record(type, ptrType, false, ttl, encodeName(full)), record(full, txtType, true, ttl, txtData(fields))]);
}

/**
 * Answers questions for `type` on every network this computer is on, until stopped. A question from port 5353 is
 * answered to the group; one from another port (an app asking once) straight back to it.
 */
export function announce({ type, instance, fields }) {
  const socket = createSocket({ type: "udp4", reuseAddr: true });
  const reply = answer(type, instance, fields);
  socket.on("message", (message, from) => {
    let parsed;
    try {
      parsed = parseMessage(message);
    } catch {
      return;
    }
    if (parsed.response || !parsed.asked.some((q) => q.name.toLowerCase() === type.toLowerCase() && (q.type === ptrType || q.type === 255))) return;
    if (from.port === mdnsPort) socket.send(reply, mdnsPort, group);
    else socket.send(reply, from.port, from.address);
  });
  socket.on("error", () => {});
  socket.bind(mdnsPort, () => {
    try {
      socket.addMembership(group);
      socket.setMulticastTTL(255);
      socket.send(reply, mdnsPort, group);
    } catch {
      // No network to announce on yet.
    }
  });
  return { stop: () => socket.close() };
}

/** The instances of `type` that answer within `timeoutMs`, with the address each answered from. */
export function browse(type, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const found = new Map();
    const socket = createSocket({ type: "udp4" });
    socket.on("message", (message, from) => {
      let parsed;
      try {
        parsed = parseMessage(message);
      } catch {
        return;
      }
      const ptr = parsed.records.find((r) => r.type === ptrType && r.name.toLowerCase() === type.toLowerCase());
      if (!ptr) return;
      const txt = parsed.records.find((r) => r.type === txtType && r.name.toLowerCase() === String(ptr.data).toLowerCase());
      found.set(`${from.address}|${ptr.data}`, { instance: String(ptr.data).slice(0, -(type.length + 1)), address: from.address, fields: txt?.data ?? {} });
    });
    socket.on("error", () => {});
    socket.bind(0, () => {
      try {
        socket.setMulticastTTL(255);
        socket.send(question(type), mdnsPort, group);
      } catch {
        // No network.
      }
    });
    setTimeout(() => {
      socket.close();
      resolve([...found.values()]);
    }, timeoutMs);
  });
}
