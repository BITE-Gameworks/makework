import { createServer, connect, type AddressInfo, type Socket } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

// "site.test" is a public name served by this computer; others are looked up as they are.
const dns = vi.hoisted(() => ({ answers: {} as Record<string, string[]> }));
vi.mock("../../electron/webLookup.js", async (original) => {
  const real = await original<typeof import("../../electron/webLookup.js")>();
  return {
    ...real,
    publicLookup: (host: string, options: { all?: boolean }, done: (e: Error | null, found?: unknown) => void) => {
      const found = dns.answers[host];
      if (!found) return done(new Error("ENOTFOUND"));
      if (host !== "site.test" && !found.every(real.isPublicAddress)) return done(new Error("That address is not a public website."));
      done(null, options.all ? found.map((address) => ({ address, family: 4 })) : found[0]);
    },
  };
});
const { publicProxy } = await import("../../electron/publicProxy.js");

const proxy = publicProxy();
const reached: string[] = [];
const site = createServer((socket) => {
  socket.on("data", (d) => { reached.push(d.toString()); socket.end(`you said ${d}`); });
  socket.on("error", () => {});
});
const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;
beforeAll(async () => {
  for (const server of [proxy, site]) await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterAll(() => { proxy.close(); site.close(); });

const named = (host: string) => Buffer.from([3, host.length, ...Buffer.from(host)]);
const portBytes = (port: number) => Buffer.from([port >> 8, port & 255]);

// What the proxy answers to a request: its reply code, then everything the site said.
async function ask(address: Buffer, port: number, { command = 1, text = "hello", inPieces = false } = {}): Promise<{ code: number; said: string }> {
  const socket: Socket = connect(portOf(proxy), "127.0.0.1");
  const got: Buffer[] = [];
  socket.on("data", (d) => got.push(d));
  // The site may answer and close before the last byte is sent.
  socket.on("error", () => {});
  const closed = new Promise((resolve) => socket.once("close", resolve));
  const all = Buffer.concat([Buffer.from([5, 1, 0]), Buffer.from([5, command, 0]), address, portBytes(port), Buffer.from(text)]);
  if (inPieces) for (const byte of all) { socket.write(Buffer.from([byte])); await new Promise((r) => setTimeout(r, 1)); }
  else socket.write(all);
  await closed;
  const answer = Buffer.concat(got);
  expect([...answer.subarray(0, 2)]).toEqual([5, 0]);
  return { code: answer[3], said: answer.subarray(12).toString() };
}

it("connects to a public site and passes on what both say, however the bytes arrive", async () => {
  dns.answers["site.test"] = ["127.0.0.1"];
  expect(await ask(named("site.test"), portOf(site))).toEqual({ code: 0, said: "you said hello" });
  expect((await ask(named("site.test"), portOf(site), { inPieces: true })).said).toMatch(/^you said h/);
});

it("refuses names and addresses that lead into a private network, and connects to none of them", async () => {
  reached.length = 0;
  dns.answers["router.test"] = ["192.168.1.1"];
  dns.answers["both.test"] = ["8.8.8.8", "127.0.0.1"];
  const at = portOf(site);
  for (const address of [named("router.test"), named("both.test"), named("nowhere.test"), named("127.0.0.1"), Buffer.from([1, 127, 0, 0, 1]),
    Buffer.from([1, 10, 0, 0, 1]), Buffer.from([4, ...Array(15).fill(0), 1]), Buffer.from([4, ...Array(10).fill(0), 255, 255, 127, 0, 0, 1])])
    expect((await ask(address, at)).code).toBe(4);
  expect(reached).toEqual([]);
});

it("says so when a public site doesn't answer, and does nothing but connect", async () => {
  dns.answers["site.test"] = ["127.0.0.1"];
  const closed = createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = portOf(closed);
  await new Promise((resolve) => closed.close(resolve));
  expect((await ask(named("site.test"), port)).code).toBe(5);
  expect((await ask(named("site.test"), portOf(site), { command: 2 })).code).toBe(7);
  expect((await ask(Buffer.from([9, 1, 2]), 80)).code).toBe(7);
});
