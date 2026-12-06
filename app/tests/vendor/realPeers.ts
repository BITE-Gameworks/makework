// Real Trystero peers in one process for tests: each loads its own copy of the core (its own selfId and shared
// connections), they meet on an in-memory relay, and connect over werift WebRTC like a node.
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { RTCPeerConnection } from "werift";
import type { Room } from "trystero";

type Core = typeof import("@trystero-p2p/core");
type Handler = (topic: string, message: string) => void;
export type JoinError = { error: string; roomId: string; peerId: string };
export type Relay = ReturnType<typeof relay>;

// Temporary folders made here, for the test's `afterAll` to remove (`removeCopies`).
const copies: string[] = [];

export function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  copies.push(dir);
  return dir;
}

export function removeCopies(): void {
  copies.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
}

// A fresh copy of the installed core, so this peer's module state is its own.
async function loadCore(): Promise<Core> {
  const dist = dirname(createRequire(import.meta.url).resolve("@trystero-p2p/core"));
  const dir = tempDir("mw-trystero-");
  cpSync(dist, dir, { recursive: true });
  return import(/* @vite-ignore */ pathToFileURL(join(dir, "index.mjs")).href);
}

export function relay() {
  const topics = new Map<string, Set<Handler>>();
  return {
    subscribe(topic: string, handler: Handler) {
      const handlers = topics.get(topic) ?? new Set();
      handlers.add(handler);
      topics.set(topic, handlers);
      return () => void handlers.delete(handler);
    },
    publish(topic: string, message: unknown) {
      const text = typeof message === "string" ? message : JSON.stringify(message);
      for (const handler of topics.get(topic) ?? []) setTimeout(() => handler(topic, text), 2);
    },
  };
}

export async function peer(bus: Relay, errors: JoinError[]) {
  const core = await loadCore();
  const joinRoom = core.createTopicStrategy<Relay>({
    steadyAnnounceIntervalMs: 500,
    init: () => bus,
    subscribeTopic: (relay, topic, onMessage) => relay.subscribe(topic, (t, m) => void onMessage(t, m)),
    publishTopic: (relay, topic, message, { kind }) => {
      relay.publish(topic, message);
      return kind === "announce" ? { nextAnnounceMs: 500 } : undefined;
    },
    unpublishTopic: () => {},
  });
  return (roomId: string, password: string, passive: boolean): Room =>
    joinRoom(
      {
        appId: "makework-test", password, passive, _test_only_sharedPeerIdleMs: 100,
        rtcPolyfill: RTCPeerConnection as unknown as typeof globalThis.RTCPeerConnection, rtcConfig: { iceServers: [] },
      } as never,
      roomId,
      { handshakeTimeoutMs: 3_000, onJoinError: (e: JoinError) => void errors.push(e) },
    ) as unknown as Room;
}

export const peersIn = (room: Room) => Object.keys(room.getPeers()).length;
export const connected = (rooms: Room[]) => rooms.every((room) => peersIn(room) > 0);
export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// Two connections racing for the first contact, one of them failing, is how Trystero meets: not a problem.
export const handshakeErrors = (errors: JoinError[]) => errors.map((e) => e.error).filter((error) => !error.includes("after exchanging SDP"));

// Runs `attempt` with fresh peers `times` times, leaving every room it joined even when it fails.
export async function attempts(times: number, attempt: (join: (room: Room) => Room, bus: Relay, errors: JoinError[]) => Promise<void>) {
  for (let i = 0; i < times; i++) {
    const rooms: Room[] = [];
    const errors: JoinError[] = [];
    try {
      await attempt((room) => (rooms.push(room), room), relay(), errors);
    } finally {
      await Promise.all(rooms.map((room) => room.leave()));
    }
  }
}
