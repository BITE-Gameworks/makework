import { describe, expect, it } from "vitest";
import { watchConnection } from "../../src/node/health";

// Just what watchConnection uses of a peer connection.
class FakeConnection extends EventTarget {
  iceConnectionState: RTCIceConnectionState = "connected";
  become(state: RTCIceConnectionState) {
    this.iceConnectionState = state;
    this.dispatchEvent(new Event("iceconnectionstatechange"));
  }
}

describe("watchConnection", () => {
  it("logs a connection turning disconnected or failed, with whose it was, until stopped", () => {
    const lines: string[] = [];
    const connection = new FakeConnection();
    const stop = watchConnection(connection as unknown as RTCPeerConnection, () => "[Team] member 42 (ab12cd34)", (line) => void lines.push(line));
    connection.become("checking");
    connection.become("disconnected");
    connection.become("connected");
    connection.become("failed");
    stop();
    connection.become("failed");
    expect(lines).toEqual([
      "[net] [Team] member 42 (ab12cd34): connection disconnected",
      "[net] [Team] member 42 (ab12cd34): connection failed",
    ]);
  });

  it("does nothing for a peer without a connection", () => {
    expect(() => watchConnection(undefined, () => "peer")()).not.toThrow();
  });
});
