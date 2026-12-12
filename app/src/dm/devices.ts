// The private room of one account's own devices, while two of them are online: they swap the conversation list and
// any messages, edits, deletes and reactions the other is missing, so every device ends up with the same history.
// Its id and password come from the account's agreement key paired with itself (dm/crypto.ts), so only devices
// signed in to the account can find and enter it.
import { joinRoom, type Room } from "trystero";
import { currentTurn, loadTurn } from "../p2p/ice";
import { relayUrls } from "../p2p/relays";
import type { PairKeys } from "./crypto";

const appId = "makework-dm-devices";
// Messages per send, so one send stays small for the data channel.
const batchSize = 200;

// A message as devices swap it; `key` is its place in this account's message store, without the account.
export interface DeviceMessage<M> {
  key: string;
  message: M;
}

// What one device has: its conversations, a version of every stored message (by key), and the conversations it
// forgot, with when.
export interface DeviceSummary<C> {
  conversations: C[];
  versions: Record<string, string>;
  forgotten: Record<string, number>;
}

export interface DeviceStore<C, M> {
  summary(): Promise<DeviceSummary<C>>;
  // The messages stored here under these keys, skipping any that are gone.
  read(keys: string[]): Promise<DeviceMessage<M>[]>;
  takeSummary(summary: DeviceSummary<C>): Promise<void>;
  take(messages: DeviceMessage<M>[]): Promise<void>;
}

export class DeviceLink<C, M> {
  private readonly room: Room;
  private readonly sendSummary: (summary: DeviceSummary<C>, peer: string) => Promise<unknown>;
  private readonly sendWant: (keys: string[], peer: string) => Promise<unknown>;
  private readonly sendMessages: (messages: DeviceMessage<M>[], peer?: string) => Promise<unknown>;
  private peers = 0;

  constructor(keys: PairKeys, private readonly store: DeviceStore<C, M>) {
    let failed = false;
    const config = { appId, password: keys.roomPassword, relayConfig: { urls: relayUrls }, get turnConfig() { return failed ? currentTurn() : []; } };
    this.room = joinRoom(config, keys.roomId, {
      onJoinError: () => {
        failed = true;
        void loadTurn();
      },
    });
    const summary = this.room.makeAction<string>("dv-sum");
    const want = this.room.makeAction<string[]>("dv-want");
    const messages = this.room.makeAction<string>("dv-msgs");
    this.sendSummary = (s, peer) => summary.send(JSON.stringify(s), { target: peer });
    this.sendWant = (k, peer) => want.send(k, { target: peer });
    this.sendMessages = (m, peer) => messages.send(JSON.stringify(m), peer ? { target: peer } : undefined);

    this.room.onPeerJoin = (peer) => {
      this.peers++;
      void this.store.summary().then((s) => this.sendSummary(s, peer)).catch((e) => console.warn("Devices not compared:", e));
    };
    this.room.onPeerLeave = () => {
      this.peers = Math.max(0, this.peers - 1);
    };
    summary.onMessage = (data, { peerId }) => void this.compare(data, peerId).catch((e) => console.warn("Devices not compared:", e));
    want.onMessage = (wanted, { peerId }) => void this.answer(wanted, peerId).catch((e) => console.warn("Messages not sent to a device:", e));
    messages.onMessage = (data) => {
      const list = parse<DeviceMessage<M>[]>(data);
      if (Array.isArray(list)) void this.store.take(list).catch((e) => console.warn("Messages from a device not stored:", e));
    };
  }

  // Sends a message just stored or changed here to the account's other devices that are online.
  push(message: DeviceMessage<M>): void {
    if (this.peers) void this.sendMessages([message]).catch(() => {});
  }

  close(): void {
    void this.room.leave();
  }

  private async compare(data: string, peer: string): Promise<void> {
    const theirs = parse<DeviceSummary<C>>(data);
    if (!theirs || typeof theirs.versions !== "object" || !Array.isArray(theirs.conversations)) return;
    await this.store.takeSummary(theirs);
    const ours = await this.store.summary();
    const wanted = Object.keys(theirs.versions).filter((key) => ours.versions[key] !== theirs.versions[key]);
    for (let i = 0; i < wanted.length; i += batchSize) await this.sendWant(wanted.slice(i, i + batchSize), peer);
  }

  private async answer(wanted: unknown, peer: string): Promise<void> {
    if (!Array.isArray(wanted)) return;
    const keys = wanted.filter((k): k is string => typeof k === "string").slice(0, batchSize);
    const found = await this.store.read(keys);
    if (found.length) await this.sendMessages(found, peer);
  }
}

function parse<T>(data: string): T | null {
  try {
    return JSON.parse(data) as T;
  } catch {
    return null;
  }
}
