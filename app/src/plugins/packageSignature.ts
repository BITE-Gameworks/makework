// MakeWork's own packages are signed with its release key (signature.json in the .mwp), so an app takes a newer copy
// of one of its built-ins from a workspace without asking (decision 0058). Anyone with Manage plugins can upload a
// package; only one signed with a key below can replace a built-in. The release workflow signs with the private key
// (the MAKEWORK_PACKAGE_KEY secret, made by scripts/package-key.mjs).
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

export const signatureFile = "signature.json";

// Public keys by id (the key's first 16 hex digits). A new key is added beside the old ones, so apps that only know an
// older key still take packages signed with it.
export const packageKeys: Record<string, string> = {
  "be8ec2a62da87080": "be8ec2a62da87080acee54cc7bd6ba7ba54fa9fbf9ac04ca4fb98def78547f88",
};

export interface PackageSignature {
  key: string;
  signature: string;
}

export const keyIdOf = (publicKeyHex: string) => publicKeyHex.slice(0, 16);

// What is signed: every file's name and SHA-256, sorted by name, without the signature itself.
export function signedContent(files: Record<string, Uint8Array>): Uint8Array {
  const list = Object.keys(files).filter((name) => name !== signatureFile).sort()
    .map((name) => [name, bytesToHex(sha256(files[name]))]);
  return utf8ToBytes(JSON.stringify(list));
}

export function signPackageFiles(files: Record<string, Uint8Array>, secretKeyHex: string): PackageSignature {
  const secret = hexToBytes(secretKeyHex.trim());
  return {
    key: keyIdOf(bytesToHex(ed25519.getPublicKey(secret))),
    signature: bytesToHex(ed25519.sign(signedContent(files), secret)),
  };
}

export function verifyPackageSignature(files: Record<string, Uint8Array>, signature: PackageSignature, keys = packageKeys): boolean {
  const publicKey = Object.hasOwn(keys, signature.key) ? keys[signature.key] : undefined;
  if (!publicKey) return false;
  try {
    return ed25519.verify(hexToBytes(signature.signature), signedContent(files), hexToBytes(publicKey));
  } catch {
    return false;
  }
}

// Whether the package's own signature.json was made with one of `keys`.
export function isSignedPackage(files: Record<string, Uint8Array>, keys = packageKeys): boolean {
  const file = files[signatureFile];
  if (!file) return false;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(file)) as Partial<PackageSignature>;
    return typeof parsed.key === "string" && typeof parsed.signature === "string"
      && verifyPackageSignature(files, { key: parsed.key, signature: parsed.signature }, keys);
  } catch {
    return false;
  }
}
