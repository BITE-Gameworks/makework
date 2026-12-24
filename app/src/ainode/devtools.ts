// Chromium's DevTools protocol over a pipe: JSON messages, each ended by a zero byte.
import type { Duplex } from "node:stream";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each event has fields of its own
export interface DevToolsEvent { method: string; params: any; sessionId?: string }

// A picture of a page is the largest thing the browser says. What says more is no browser to listen to.
const maxMessage = 64 * 1024 * 1024;

export class DevTools {
  onEvent: (event: DevToolsEvent) => void = () => {};
  onEnd: () => void = () => {};
  private readonly waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  private parts: Buffer[] = [];
  private size = 0;
  private last = 0;
  private ended = false;

  constructor(private readonly stream: Duplex) {
    stream.on("data", (chunk: Buffer) => this.take(chunk));
    stream.on("error", () => this.end());
    stream.on("close", () => this.end());
    stream.on("end", () => this.end());
  }

  send<T = object>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    if (this.ended) return Promise.reject(new Error("The browser is gone."));
    const id = ++this.last;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.stream.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    });
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.stream.destroy();
    for (const { reject } of this.waiting.values()) reject(new Error("The browser is gone."));
    this.waiting.clear();
    this.onEnd();
  }

  private take(chunk: Buffer): void {
    let from = 0;
    for (let at = chunk.indexOf(0); at >= 0; at = chunk.indexOf(0, from)) {
      const text = Buffer.concat([...this.parts, chunk.subarray(from, at)]).toString("utf8");
      this.parts = [];
      this.size = 0;
      from = at + 1;
      this.read(text);
    }
    if (from === chunk.length) return;
    this.parts.push(chunk.subarray(from));
    this.size += chunk.length - from;
    if (this.size > maxMessage) this.end();
  }

  private read(text: string): void {
    let message: { id?: number; result?: unknown; error?: { message?: string } } & Partial<DevToolsEvent>;
    try {
      message = JSON.parse(text);
    } catch {
      return this.end();
    }
    if (message.id === undefined) {
      if (message.method) this.onEvent({ method: message.method, params: message.params ?? {}, sessionId: message.sessionId });
      return;
    }
    const asked = this.waiting.get(message.id);
    this.waiting.delete(message.id);
    if (message.error) asked?.reject(new Error(String(message.error.message)));
    else asked?.resolve(message.result as never);
  }
}
