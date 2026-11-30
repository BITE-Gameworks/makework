// A node taking a long upload over real WebRTC (werift, like the node) while other members stay connected to it. The
// members ping the node the way NodeLink does (p2p/nodes.ts, an urgent channel). Each case shapes a different link:
// none (the node's CPU is the limit, as with an uploader on its LAN), the uploader's uplink, or the node's downlink or
// uplink shared by every member. The upload must run past werift's 30 s consent window (ICE consent freshness), and
// no member may lose the node meanwhile.
//
// Slow (about a minute per case), so it runs only when asked: MW_LOAD=all, or a list of case names
// (MW_LOAD=cpu,node-uplink npx vitest run tests/vendor/weriftLoad.test.ts).
import { afterAll, describe, expect, it, vi } from "vitest";
import { randomBytes, createHash } from "node:crypto";
import type { Socket } from "node:dgram";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Room } from "trystero";
import { fileContent } from "../../src/node/storage";
import { Mesh } from "../../src/p2p/mesh";
import { RoomGroup } from "../../src/p2p/roomGroup";
import { ContentStreams } from "../../src/p2p/stream";
import { attempts, connected, peer, removeCopies, tempDir, wait } from "./realPeers";

afterAll(removeCopies);

const uploadForMs = 45_000;
const fileBytes = 16 * 1024 * 1024;
const pingEveryMs = 1_000;
const idleMembers = 2;

type Shaping = "none" | "uploader-uplink" | "node-downlink" | "node-uplink";
const cases: { name: string; shaping: Shaping; mbit: number }[] = [
  { name: "cpu", shaping: "none", mbit: 0 },
  { name: "uploader-uplink", shaping: "uploader-uplink", mbit: 8 },
  { name: "node-downlink", shaping: "node-downlink", mbit: 8 },
  { name: "node-uplink", shaping: "node-uplink", mbit: 2 },
];
const wanted = (process.env.MW_LOAD ?? "").split(",").filter(Boolean);
const selected = cases.filter((c) => wanted.includes("all") || wanted.includes(c.name));

// The parts of werift's ICE connection the test watches.
type WeriftIce = { consentFresh: boolean; stateChanged: { subscribe(handler: (state: string) => void): { unSubscribe: () => void } } };

// The UDP socket a werift connection sends on (its nominated candidate pair).
function socketOf(connection: unknown): Socket {
  const ice = (connection as { iceTransports: { connection: { nominated?: { protocol: { transport: { socket: Socket } } } } }[] }).iceTransports[0];
  const socket = ice?.connection.nominated?.protocol.transport.socket;
  if (!socket) throw new Error("no nominated pair yet");
  return socket;
}

// A link of `mbit` that every send on `sockets` shares, with a queue that never drops (a router's deep buffer).
function shape(sockets: Socket[], mbit: number): () => void {
  const bytesPerMs = (mbit * 1e6) / 8 / 1000;
  const queue: { send: () => void; bytes: number }[] = [];
  let freeAt = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pump = () => {
    timer = undefined;
    const now = performance.now();
    while (queue.length && freeAt <= now) {
      const next = queue.shift()!;
      next.send();
      freeAt = Math.max(freeAt, now - 5) + next.bytes / bytesPerMs;
    }
    if (queue.length) timer = setTimeout(pump, Math.max(1, freeAt - now));
  };
  const originals = sockets.map((socket) => {
    const send = socket.send.bind(socket) as (...args: unknown[]) => void;
    socket.send = ((...args: unknown[]) => {
      const data = args[0] as Uint8Array;
      // IP and UDP headers count too.
      // A socket closed while its packets waited (its connection ended) drops them.
      const sendNow = () => {
        try {
          send(...args);
        } catch {
          // Not running any more.
        }
      };
      queue.push({ send: sendNow, bytes: data.byteLength + 28 });
      if (!timer) pump();
    }) as Socket["send"];
    return () => void (socket.send = send as unknown as Socket["send"]);
  });
  return () => {
    clearTimeout(timer);
    queue.splice(0).forEach((q) => q.send());
    originals.forEach((restore) => restore());
  };
}

describe.skipIf(!selected.length)("a node taking a long upload", () => {
  for (const { name, shaping, mbit } of selected) {
    it(`keeps every member connected (${name})`, async () => {
      const warnings: string[] = [];
      const warn = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => void warnings.push(args.map(String).join(" ")));
      const dir = tempDir("mw-werift-load-");
      const closing: (() => void)[] = [];
      try {
        await attempts(1, async (enter, bus, errors) => {
          const side = async (passive: boolean, label: string) => {
            const room = enter((await peer(bus, errors))("hub", "secret", passive));
            const group = new RoomGroup();
            group.add("hub", room);
            const mesh = new Mesh(group as never, label, () => {}, { deltaAfterMs: 0 });
            const left: number[] = [];
            mesh.onDirectPeers(() => {}, () => void left.push(performance.now()));
            closing.push(() => mesh.close());
            return { label, room, group, mesh, left };
          };
          const node = await side(false, "node");
          const uploader = await side(true, "uploader");
          const idle = await Promise.all(Array.from({ length: idleMembers }, (_, i) => side(true, `member${i}`)));
          const members = [uploader, ...idle];
          await expect.poll(() => connected([node.room, ...members.map((m) => m.room)]) && Object.keys(node.room.getPeers()).length === members.length,
            { timeout: 20_000, interval: 50 }).toBe(true);
          const nodeId = (room: Room) => Object.keys(room.getPeers())[0];
          // The node's peer id for each member: the one whose connection ends at that member's socket.
          const idOnNode = new Map<(typeof members)[number], string>();
          for (const m of members) {
            const mine = socketOf(m.room.getPeers()[nodeId(m.room)]).address().port;
            const id = Object.entries(node.room.getPeers()).find(([, pc]) => {
              const nominated = (pc as unknown as { iceTransports: { connection: { nominated?: { remoteCandidate: { port: number } } } }[] })
                .iceTransports[0]?.connection.nominated;
              return nominated?.remoteCandidate.port === mine;
            })?.[0];
            if (id) idOnNode.set(m, id);
          }
          expect(idOnNode.size).toBe(members.length);

          // Pings as NodeLink sends them; the round trips and the longest silence each member saw.
          const answer = node.mesh.channel<number>("load-ping", (t, from) => answer(t, from), { urgent: true });
          const heard = new Map<string, { rtts: number[]; last: number; longest: number }>();
          const pings = members.map((m) => {
            const seen = { rtts: [] as number[], last: performance.now(), longest: 0 };
            heard.set(m.label, seen);
            return m.mesh.channel<number>("load-ping", (t) => {
              const now = performance.now();
              seen.rtts.push(now - t);
              seen.longest = Math.max(seen.longest, now - seen.last);
              seen.last = now;
            }, { urgent: true });
          });
          const pinging = setInterval(() => members.forEach((m, i) => pings[i](performance.now(), nodeId(m.room))), pingEveryMs);
          closing.push(() => clearInterval(pinging));

          // werift's ICE state of every connection as it changes, and whether consent had expired when one failed
          // (werift sets `consentFresh` false just before it fails a connection for that).
          const started = performance.now();
          const at = () => ((performance.now() - started) / 1000).toFixed(1);
          const events: string[] = [];
          const watchIce = (key: string, pc: unknown) => {
            const ice = (pc as { iceTransports: { connection: WeriftIce }[] }).iceTransports[0].connection;
            const { unSubscribe } = ice.stateChanged.subscribe((state) =>
              void events.push(`${at()} s ${key} ${state}${state === "failed" && !ice.consentFresh ? " (consent expired)" : ""}`));
            closing.push(unSubscribe);
          };
          for (const m of members) {
            watchIce(`node->${m.label}`, node.room.getPeers()[idOnNode.get(m)!]);
            watchIce(`${m.label}->node`, m.room.getPeers()[nodeId(m.room)]);
          }

          // Event-loop delay over the whole run, and the worst second.
          const delay = monitorEventLoopDelay({ resolution: 10 });
          delay.enable();
          let lagWorst = 0;
          let lagAt = "";
          let tick = performance.now();
          const lag = setInterval(() => {
            const now = performance.now();
            if (now - tick - 100 > lagWorst) [lagWorst, lagAt] = [now - tick - 100, at()];
            tick = now;
          }, 100);
          closing.push(() => clearInterval(lag));

          // The links.
          const node2members = members.map((m) => socketOf(node.room.getPeers()[idOnNode.get(m)!]));
          const unshape =
            shaping === "uploader-uplink" ? shape([socketOf(uploader.room.getPeers()[nodeId(uploader.room)])], mbit)
            : shaping === "node-downlink" ? shape(members.map((m) => socketOf(m.room.getPeers()[nodeId(m.room)])), mbit)
            : shaping === "node-uplink" ? shape(node2members, mbit)
            : () => {};
          closing.push(unshape);

          // Files from the uploader, one after the other, for `uploadForMs`.
          const uploaderStore = fileContent(join(dir, "uploader"));
          const nodeStore = fileContent(join(dir, "node"));
          const uploaderStreams = new ContentStreams(uploader.group as never, uploaderStore);
          const nodeStreams = new ContentStreams(node.group as never, nodeStore, { senders: 8 });
          closing.push(() => uploaderStreams.close(), () => nodeStreams.close());
          let moved = 0;
          const results: string[] = [];
          while (performance.now() - started < uploadForMs) {
            const bytes = randomBytes(fileBytes);
            const hash = createHash("sha256").update(bytes).digest("hex");
            const writer = await uploaderStore.openWriter(hash);
            await writer.append(new Uint8Array(bytes) as Uint8Array<ArrayBuffer>);
            await writer.finish(hash);
            const to = idOnNode.get(uploader);
            const result = to ? await nodeStreams.download(hash, to) : "no uploader";
            results.push(result);
            if (result === "done") moved += fileBytes;
            await uploaderStore.remove(hash);
            await nodeStore.remove(hash);
            if (result !== "done") await wait(1_000);
          }
          const seconds = (performance.now() - started) / 1000;
          await wait(2_000);
          delay.disable();
          unshape();

          const report = [...heard].map(([label, h]) =>
            `${label}: ${h.rtts.length} answers, worst ${Math.max(0, ...h.rtts).toFixed(0)} ms, longest silence ${(Math.max(h.longest, performance.now() - h.last) / 1000).toFixed(1)} s`);
          console.log([
            `[werift-load ${name}] ${(moved / 1024 / 1024).toFixed(0)} MiB in ${seconds.toFixed(0)} s (${((moved * 8) / 1e6 / seconds).toFixed(1)} Mbit/s); files: ${results.join(", ")}`,
            `  event loop p99 ${(delay.percentile(99) / 1e6).toFixed(0)} ms, max ${(delay.max / 1e6).toFixed(0)} ms (worst at ${lagAt} s)`,
            ...report.map((line) => `  ${line}`),
            `  left: ${members.map((m) => `${m.label} ${m.left.map((t) => ((t - started) / 1000).toFixed(1)).join("/") || "-"}`).join(", ")}; node ${node.left.map((t) => ((t - started) / 1000).toFixed(1)).join("/") || "-"}`,
            `  ICE: ${events.join("; ")}`,
            `  warnings: ${warnings.filter((w) => w.includes("disconnecting peer")).join(" | ") || "-"}`,
          ].join("\n"));

          expect(node.left).toEqual([]);
          expect(members.flatMap((m) => m.left)).toEqual([]);
          for (const [label, h] of heard) expect(Math.max(h.longest, performance.now() - h.last), label).toBeLessThan(5_000);
        });
      } finally {
        closing.forEach((close) => close());
        warn.mockRestore();
      }
    }, uploadForMs + 90_000);
  }
});
