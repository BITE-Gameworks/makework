import { describe, expect, it } from "vitest";
import { answer, parseMessage, question } from "../../electron/mdns.js";
import { isLocalAddress } from "../../electron/aiNode.js";

describe("mdns", () => {
  const type = "_makework-ai._tcp.local";
  it("asks for a service type and reads the answer", () => {
    expect(parseMessage(question(type))).toEqual({ response: false, asked: [{ name: type, type: 12 }], records: [] });
    const parsed = parseMessage(answer(type, "Box", { port: "41434", name: "Box" }));
    expect(parsed.response).toBe(true);
    expect(parsed.records).toEqual([
      { name: type, type: 12, data: `Box.${type}` },
      { name: `Box.${type}`, type: 16, data: { port: "41434", name: "Box" } },
    ]);
  });
});

describe("local addresses", () => {
  it("takes this computer and private networks over http only", () => {
    for (const a of ["http://localhost:1", "http://192.168.1.5:8080", "http://10.0.0.2", "http://box.local:41434", "http://[fd00::1]:80"])
      expect(isLocalAddress(a)).toBe(true);
    for (const a of ["http://8.8.8.8", "https://192.168.1.5", "http://example.com", "file:///etc/passwd"]) expect(isLocalAddress(a)).toBe(false);
  });
});
