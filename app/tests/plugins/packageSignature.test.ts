// Packages signed with MakeWork's key, which may replace a built-in.
import { describe, expect, it } from "vitest";
import { strToU8 } from "fflate";
import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { isSignedPackage, keyIdOf, signatureFile, signPackageFiles } from "../../src/plugins/packageSignature";

const secret = bytesToHex(ed25519.utils.randomSecretKey());
const publicKey = bytesToHex(ed25519.getPublicKey(ed25519.utils.randomSecretKey()));
const ownKey = bytesToHex(ed25519.getPublicKey(Uint8Array.from(Buffer.from(secret, "hex"))));
const keys = { [keyIdOf(ownKey)]: ownKey };

const signed = (files: Record<string, Uint8Array>, key = secret) =>
  ({ ...files, [signatureFile]: strToU8(JSON.stringify(signPackageFiles(files, key))) });

describe("package signatures", () => {
  const files = { "manifest.json": strToU8('{"id":"docs"}'), "client.js": strToU8("export default {}") };

  it("accepts a package signed with a known key", () => {
    expect(isSignedPackage(signed(files), keys)).toBe(true);
  });

  it("refuses changed files, added files, unknown keys and unsigned packages", () => {
    expect(isSignedPackage({ ...signed(files), "client.js": strToU8("export default { evil: true }") }, keys)).toBe(false);
    expect(isSignedPackage({ ...signed(files), "extra.js": strToU8("1") }, keys)).toBe(false);
    expect(isSignedPackage(signed(files), { [keyIdOf(publicKey)]: publicKey })).toBe(false);
    expect(isSignedPackage(files, keys)).toBe(false);
    expect(isSignedPackage({ ...files, [signatureFile]: strToU8("not json") }, keys)).toBe(false);
  });
});
