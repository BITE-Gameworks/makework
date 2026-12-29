// Extensions from the Chrome Web Store (electron/webStore.js), with files signed here and the store played by the test:
// what is asked, redirects over https only, and files that aren't the publisher's refused.
import { generateKeyPairSync, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { downloadCrx, extensionIdOf, readCrx, type StoreNet } from "../../electron/webStore.js";

const publisher = () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { key: publicKey.export({ format: "der", type: "spki" }), privateKey };
};
type Publisher = ReturnType<typeof publisher>;

const varint = (value: number): number[] => (value < 128 ? [value] : [(value & 127) | 128, ...varint(value >>> 7)]);
const field = (number: number, bytes: Uint8Array) => Buffer.from([...varint(number * 8 + 2), ...varint(bytes.length), ...bytes]);
const length = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
};
const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from("the extension")]);

// A version 3 CRX file signed by each of `signers`, as the store adds a proof of its own to the publisher's.
function crx(signers: Publisher[], content = zip) {
  const signed = field(1, Buffer.alloc(16, 7));
  const data = Buffer.concat([Buffer.from("CRX3 SignedData\0"), length(signed.length), signed, content]);
  const proofs = signers.map((s) => field(2, Buffer.concat([field(1, s.key), field(2, sign("sha256", data, s.privateKey))])));
  const header = Buffer.concat([...proofs, field(10_000, signed)]);
  return Buffer.concat([Buffer.from("Cr24"), length(3), length(header.length), header, content]);
}

// Electron's `net`, answering with `status` and `body` after leading through `redirects`.
function storeNet({ status = 200, body = Buffer.alloc(0), redirects = [] as string[] }) {
  const asked: string[] = [];
  const net: StoreNet = {
    request({ url }) {
      asked.push(url);
      const left = [...redirects];
      let aborted = false;
      const step = () => {
        if (aborted) return;
        const next = left.shift();
        if (next) request.emit("redirect", 302, "GET", next);
        else request.emit("response", Object.assign(Readable.from(body.length ? [body] : []), { statusCode: status }));
      };
      const request = Object.assign(new EventEmitter(), { followRedirect: () => setImmediate(step), abort: () => void (aborted = true), end: () => setImmediate(step) });
      return request;
    },
  };
  return { net, asked };
}

const store = publisher(), maker = publisher();
const id = extensionIdOf(maker.key);

describe("reading a CRX file", () => {
  it("gives the archive and the publisher's key", () => {
    const { zip: content, key } = readCrx(crx([store, maker]), id);
    expect(Buffer.from(content)).toEqual(zip);
    expect(Buffer.from(key)).toEqual(maker.key);
    expect(id).toMatch(/^[a-p]{32}$/);
  });

  it("refuses a file of another extension, or changed after it was signed", () => {
    expect(() => readCrx(crx([store]), id)).toThrow("isn't signed by the extension's publisher");
    const changed = crx([store, maker]);
    changed[changed.length - 1] ^= 1;
    expect(() => readCrx(changed, id)).toThrow("isn't signed by the extension's publisher");
  });

  it("refuses what isn't a CRX file, or only part of one", () => {
    expect(() => readCrx(Buffer.from("<!DOCTYPE html><title>Sorry</title>"), id)).toThrow("invalid CRX file");
    expect(() => readCrx(crx([maker]).subarray(0, 300), id)).toThrow("no valid ZIP payload");
  });
});

describe("downloading from the store", () => {
  it("asks for the CRX format, and follows redirects over https", async () => {
    const file = crx([maker]);
    const { net, asked } = storeNet({ body: file, redirects: ["https://clients2.googleusercontent.com/crx/blobs/a"] });
    expect(await downloadCrx(net, id, "152.0.1.2")).toEqual(file);
    const query = new URL(asked[0]).searchParams;
    expect([query.get("acceptformat"), query.get("prodversion"), query.get("x")]).toEqual(["crx3", "152.0.1.2", `id=${id}&installsource=ondemand&uc`]);
  });

  it("refuses to go on over plain http", async () => {
    const { net } = storeNet({ body: crx([maker]), redirects: ["http://example.com/a.crx"] });
    await expect(downloadCrx(net, id, "152.0.1.2")).rejects.toThrow("isn't secure");
  });

  it("says when the store has no such extension, or fails", async () => {
    for (const status of [204, 404]) await expect(downloadCrx(storeNet({ status }).net, id, "1")).rejects.toThrow("has no extension with this ID");
    await expect(downloadCrx(storeNet({ status: 503 }).net, id, "1")).rejects.toThrow("download failed (503)");
    await expect(downloadCrx(storeNet({}).net, id, "1")).rejects.toThrow("empty download");
  });
});
