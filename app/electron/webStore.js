// Extensions from the Chrome Web Store as CRX files: downloading one, and reading what its publisher signed. A file
// counts only when a key in it both gives the extension's id and signed its content, so what is unpacked is what the
// publisher uploaded.
import { createHash, createPublicKey, verify } from "node:crypto";

const maxCrxBytes = 100 * 1024 * 1024;
const storeUrl = "https://clients2.google.com/service/update2/crx";

// An extension's id: the start of its public key's hash, written with a to p instead of 0 to f.
export function extensionIdOf(key) {
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 32);
  return [...hash].map((digit) => String.fromCodePoint(97 + Number.parseInt(digit, 16))).join("");
}

// The length-delimited fields of a protobuf message as [number, bytes]; other kinds are passed over.
function fieldsOf(message) {
  const fields = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = message[at++];
      if (byte === undefined) break;
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error("The CRX header is invalid.");
  };
  while (at < message.length) {
    const tag = varint();
    const kind = tag & 7;
    if (kind === 0) varint();
    else if (kind === 1) at += 8;
    else if (kind === 5) at += 4;
    else if (kind === 2) {
      const length = varint();
      if (at + length > message.length) throw new Error("The CRX header is invalid.");
      fields.push([Math.floor(tag / 8), message.subarray(at, at + length)]);
      at += length;
    } else throw new Error("The CRX header is invalid.");
  }
  return fields;
}

const signedBy = (algorithm, content, key, signature) => {
  try {
    return verify(algorithm, content, createPublicKey({ key, format: "der", type: "spki" }), signature);
  } catch {
    return false;
  }
};

// Fields of a version 3 header: proofs by RSA and by elliptic curve keys, each a key and a signature, and the data
// signed together with the archive.
const rsaProof = 2, ecdsaProof = 3, signedHeader = 10_000, proofKey = 1, proofSignature = 2;

// The ZIP inside a CRX file and the public key of extension `id`.
export function readCrx(bytes, id) {
  const file = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (file.length < 16 || file.toString("latin1", 0, 4) !== "Cr24") throw new Error("Chrome Web Store returned an invalid CRX file.");
  const version = file.readUInt32LE(4);
  if (version !== 3) throw new Error(`Unsupported CRX version ${version}.`);
  const start = 12 + file.readUInt32LE(8);
  if (start === 12 || start > file.length - 4 || file.readUInt32BE(start) !== 0x504b0304) throw new Error("The CRX file has no valid ZIP payload.");
  const zip = file.subarray(start);
  const fields = fieldsOf(file.subarray(12, start));
  const header = fields.find(([number]) => number === signedHeader)?.[1] ?? Buffer.alloc(0);
  const headerLength = Buffer.alloc(4);
  headerLength.writeUInt32LE(header.length);
  const content = Buffer.concat([Buffer.from("CRX3 SignedData\0", "latin1"), headerLength, header, zip]);
  for (const [number, proof] of fields) {
    if (number !== rsaProof && number !== ecdsaProof) continue;
    const parts = fieldsOf(proof);
    const key = parts.find(([part]) => part === proofKey)?.[1];
    const signature = parts.find(([part]) => part === proofSignature)?.[1];
    if (key && signature && extensionIdOf(key) === id && signedBy("sha256", content, key, signature)) return { zip, key };
  }
  throw new Error("The downloaded file isn't signed by the extension's publisher.");
}

// The response of an address over https only. Electron's net.fetch can't do this: it says neither where redirects led
// (its responses have an empty `url`) nor lets them be followed by hand.
function openSecure(net, address) {
  return new Promise((resolve, reject) => {
    const request = net.request({ url: address, redirect: "manual" });
    request.on("redirect", (_status, _method, next) => {
      if (new URL(next).protocol === "https:") return request.followRedirect();
      reject(new Error("Chrome Web Store led to an address that isn't secure."));
      request.abort();
    });
    request.on("response", resolve);
    request.on("error", reject);
    request.end();
  });
}

// Downloads extension `id` for this version of Chromium. Without `acceptformat` the store answers with nothing.
export async function downloadCrx(net, id, chromeVersion) {
  const url = new URL(storeUrl);
  url.searchParams.set("response", "redirect");
  url.searchParams.set("prodversion", chromeVersion);
  url.searchParams.set("acceptformat", "crx3");
  url.searchParams.set("x", `id=${id}&installsource=ondemand&uc`);
  const response = await openSecure(net, url.toString());
  const stop = (message) => {
    response.destroy?.();
    throw new Error(message);
  };
  // 404 for an unknown id, 204 for one it doesn't offer this version of Chromium.
  if (response.statusCode === 404 || response.statusCode === 204) stop("The Chrome Web Store has no extension with this ID that works in this app.");
  if (response.statusCode !== 200) stop(`Chrome Web Store download failed (${response.statusCode}).`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > maxCrxBytes) stop("The Chrome Web Store download is too large.");
    chunks.push(chunk);
  }
  if (!size) throw new Error("Chrome Web Store returned an empty download.");
  return Buffer.concat(chunks);
}
