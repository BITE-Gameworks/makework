#!/usr/bin/env node
// Makes a key pair for signing MakeWork's plugin packages (src/plugins/packageSignature.ts). The private key goes to
// stdout only, so it can go straight into the release secret without being shown:
//   node scripts/package-key.mjs | gh secret set MAKEWORK_PACKAGE_KEY --repo BITE-Gameworks/makework
// The line to add to packageKeys goes to stderr. GitHub never shows a secret again, so keep a copy of the private key
// somewhere safe too (a password manager); without it, the next key needs a new app release before apps take it.
import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex } from "@noble/hashes/utils.js";

const secret = ed25519.utils.randomSecretKey();
const publicKey = bytesToHex(ed25519.getPublicKey(secret));
process.stderr.write(`Add to packageKeys in src/plugins/packageSignature.ts:\n  "${publicKey.slice(0, 16)}": "${publicKey}",\n`);
process.stdout.write(bytesToHex(secret));
