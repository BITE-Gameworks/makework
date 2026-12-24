// A SOCKS5 proxy that reaches only the public web. Pages shown to a person privately connect through it: those in the app
// (sharedBrowser.js) and those of the AI Node's browser (src/ainode/). It looks a name up, checks the address and connects
// to that one, so a name can't turn into an address in the person's own network after a check.
import { connect, createServer, isIP } from "node:net";
import { isPublicAddress, publicLookup } from "./webLookup.js";

const connectMs = 20_000;
const version = 5;
const connectCommand = 1;
// Chromium makes the same error of every refusal (ERR_SOCKS_CONNECTION_FAILED); `onRefused` tells them apart.
const replies = { connected: 0, notPublic: 4, failed: 5, unknownCommand: 7 };

const reply = (code) => Buffer.from([version, code, 0, 1, 0, 0, 0, 0, 0, 0]);

// The parts of a request (VER CMD RSV ATYP address port), null until `bytes` holds all of it.
function readRequest(bytes) {
  if (bytes.length < 5) return null;
  const type = bytes[3];
  const length = { 1: 4, 3: 1 + bytes[4], 4: 16 }[type];
  if (!length) return { command: 0 };
  if (bytes.length < 4 + length + 2) return null;
  const address = bytes.subarray(4, 4 + length);
  const host = type === 3 ? address.subarray(1).toString("latin1") : type === 1 ? [...address].join(".") : address.toString("hex").match(/.{4}/g).join(":");
  return { command: bytes[1], host, port: bytes.readUInt16BE(4 + length), rest: bytes.subarray(4 + length + 2) };
}

function serve(client, onRefused) {
  let bytes = Buffer.alloc(0);
  let greeted = false;
  client.on("error", () => client.destroy());
  const onData = (chunk) => {
    bytes = Buffer.concat([bytes, chunk]);
    if (!greeted) {
      if (bytes.length < 2 || bytes.length < 2 + bytes[1]) return;
      if (bytes[0] !== version) return void client.destroy();
      greeted = true;
      bytes = bytes.subarray(2 + bytes[1]);
      // No password: only programs on this computer can connect, and they reach the public web anyway.
      client.write(Buffer.from([version, 0]));
    }
    const request = readRequest(bytes);
    if (!request) return;
    client.off("data", onData);
    client.pause();
    connectFor(client, request, onRefused);
  };
  client.on("data", onData);
}

function connectFor(client, { command, host, port, rest }, onRefused) {
  if (command !== connectCommand) return void client.end(reply(replies.unknownCommand));
  const refuse = () => {
    onRefused(host);
    client.end(reply(replies.notPublic));
  };
  const isAddress = isIP(host) !== 0;
  // Node looks up names only, so an address is checked here.
  if (isAddress && !isPublicAddress(host)) return refuse();
  let found = isAddress;
  let connected = false;
  const lookup = (name, options, done) => publicLookup(name, options, (error, ...addresses) => {
    found = !error;
    done(error, ...addresses);
  });
  const site = connect({ host, port, lookup, allowHalfOpen: true });
  site.setTimeout(connectMs, () => site.destroy(new Error("No answer.")));
  site.once("connect", () => {
    connected = true;
    site.setTimeout(0);
    client.write(reply(replies.connected));
    if (rest.length) site.write(rest);
    client.pipe(site);
    site.pipe(client);
  });
  site.on("error", () => {
    if (connected) client.destroy();
    else if (found) client.end(reply(replies.failed));
    else refuse();
  });
  client.once("close", () => site.destroy());
}

// Not listening yet: on a port of 127.0.0.1 or a Unix socket, as the caller says. `onRefused` gets each host that can't
// be found or isn't public.
export const publicProxy = (onRefused = () => {}) => createServer({ allowHalfOpen: true }, (client) => serve(client, onRefused));
