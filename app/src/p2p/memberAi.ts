// AI Nodes members share with a workspace (docs/ai.md): the sharing member's app answers the others' requests from its
// AI Node, so its address and key stay on that device. Messages go over the mesh, also through a go-between, which
// can't prove who wrote them: a share and every request are signed with the member's account key.
//
// A shared AI Node reads what it is asked and its answers drive agents, so others use it only once a member with
// "Manage AI" allowed the sharer (workspace_settings "ai.sharers"); a member's own devices need no permission.
import { createEffect, createRoot } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { selfId } from "trystero";
import type { AiServer } from "../core/ai/serve";
import { accountId, sign } from "../core/identity";
import { aiSharersKey } from "../system/workspace";
import { AiAnswers, mayUseAi } from "./aiAnswers";
import type { Ledger } from "./ledger";
import { userNumberOf } from "./log";
import { aiModelsTimeoutMs, aiRunTimeoutMs, aiStopTimeoutMs, readModelsReply, type AiModelsReply, type AiProgressReply, type AiRunReply, type AiRunRequest } from "./nodeAi";
import { fresh, jwk, verifySigned } from "./nodes";
import { roleTablesFrom, standing } from "./permissions";
import type { WorkspaceSync } from "./sync";

type Key = { x: string; y: string };
type Op = "models" | "run" | "stop" | "progress";
type Signed = { time: number; key: Key; sig: string };
type Share = Signed & { names: string[] };
// `body`: the request as JSON text, which is what the signature covers.
type Ask = Signed & { id: string; op: Op; body: string };
type Message = { share: Share } | { ask: Ask } | { answer: { id: string; value?: unknown; error?: string } };

export interface AiSharer { peer: string; user: number; names: string[] }

const maxNames = 20;
const maxName = 80;
// Repeated, in case a peer missed it.
const repeatMs = 60_000;

const shareText = (workspaceId: string, peer: string, time: number, names: string[]) =>
  `makework-ai-share\n${workspaceId}\n${peer}\n${time}\n${JSON.stringify(names)}`;
const askText = (workspaceId: string, from: string, to: string, ask: Pick<Ask, "time" | "id" | "op" | "body">) =>
  `makework-ai-ask\n${workspaceId}\n${from}\n${to}\n${ask.time}\n${ask.id}\n${ask.op}\n${ask.body}`;

const links = new Map<string, MemberAiLink>();
export const memberAiLinkOf = (workspaceId: string): MemberAiLink | undefined => links.get(workspaceId);

const [sharers, setSharers] = createStore<Record<string, Record<string, AiSharer>>>({});
// Every device reached now that shares an AI Node, allowed or not.
export const aiSharers = (workspaceId: string): AiSharer[] => Object.values(sharers[workspaceId] ?? {});

export function allowedSharers(value: unknown): number[] {
  try {
    const list: unknown = JSON.parse(String(value || "[]"));
    return Array.isArray(list) ? list.filter((id): id is number => Number.isSafeInteger(id)) : [];
  } catch {
    return [];
  }
}

export interface MemberAiOptions {
  signer: () => { key: Key; privateKey: CryptoKey };
  // The names of what this device shares here (reactive) and what answers for them; left out in view windows.
  serve?: { names: () => string[]; server: AiServer };
  self?: string;
}

export class MemberAiLink {
  private readonly self: string;
  private readonly send: ((message: Message, peer?: string) => void) | null = null;
  private readonly waiting = new Map<string, { peer: string; resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private readonly answers: AiAnswers | null = null;
  private readonly cleanups: (() => void)[] = [];
  private names: string[] = [];
  // When each peer's last share was signed: checking one takes a moment, so an older one can finish later.
  private readonly told = new Map<string, number>();
  private readonly reaches: (peer: string) => boolean;

  constructor(private readonly workspaceId: string, private readonly ledger: Ledger, sync: Pick<WorkspaceSync, "mesh" | "onPeers">,
    private readonly options: MemberAiOptions) {
    this.self = options.self ?? selfId;
    this.reaches = (peer) => !!sync.mesh?.peers().includes(peer);
    links.set(workspaceId, this);
    setSharers(workspaceId, reconcile({}));
    if (!sync.mesh) return;
    this.send = sync.mesh.channel<Message>("member-ai", (message, peer) =>
      void this.receive(message, peer).catch((e) => console.warn("Shared AI message not handled:", e)));
    this.cleanups.push(sync.onPeers((peer) => void this.tell(peer), (peer) => this.dropPeer(peer)));
    const serve = options.serve;
    if (!serve) return;
    this.answers = new AiAnswers(serve.server, workspaceId, ledger, (user) => user === ledger.me || mayUseAi(ledger, user));
    this.cleanups.push(createRoot((dispose) => {
      createEffect(() => this.setNames(serve.names()));
      return dispose;
    }));
    const timer = setInterval(() => void this.tell(), repeatMs);
    this.cleanups.push(() => clearInterval(timer));
  }

  close(): void {
    this.cleanups.forEach((cleanup) => cleanup());
    this.answers?.stopAll();
    for (const { reject } of this.waiting.values()) reject(new Error("The workspace was closed."));
    this.waiting.clear();
    if (links.get(this.workspaceId) !== this) return;
    links.delete(this.workspaceId);
    setSharers(this.workspaceId, reconcile({}));
  }

  // The devices whose AI Nodes this member may use, by peer.
  usable(): AiSharer[] {
    const [row] = this.ledger.select("workspace", "workspace_settings", { key: aiSharersKey });
    const allowed = allowedSharers(row?.value);
    const tables = roleTablesFrom((plugin, table) => this.ledger.select(plugin, table, {}));
    return aiSharers(this.workspaceId).filter(({ user }) => user === this.ledger.me
      || (allowed.includes(user) && !standing(tables, user, this.ledger.owner).banned));
  }

  nodeName(user: number): string {
    return aiSharers(this.workspaceId).find((s) => s.user === user)?.names.join(", ") || "AI Node";
  }

  async aiModels(peer: string): Promise<AiModelsReply> {
    return readModelsReply(await this.ask(peer, "models", null, aiModelsTimeoutMs));
  }

  async aiRun(peer: string, request: AiRunRequest): Promise<AiRunReply> {
    return await this.ask(peer, "run", request, aiRunTimeoutMs(request)) as AiRunReply;
  }

  async aiStop(peer: string, id: string): Promise<boolean> {
    return (await this.ask(peer, "stop", { id }, aiStopTimeoutMs).catch(() => false)) === true;
  }

  async aiProgress(peer: string, id: string): Promise<AiProgressReply> {
    const reply = await this.ask(peer, "progress", { id }, aiStopTimeoutMs) as AiProgressReply;
    return reply && typeof reply.stage === "string" ? { stage: reply.stage, share: typeof reply.share === "number" ? reply.share : null } : null;
  }

  private async ask(peer: string, op: Op, request: unknown, timeoutMs: number): Promise<unknown> {
    const { key, privateKey } = this.options.signer();
    const base = { id: crypto.randomUUID(), op, body: JSON.stringify(request), time: Date.now() };
    const sig = await sign(privateKey, askText(this.workspaceId, this.self, peer, base));
    if (!this.send || !sharers[this.workspaceId]?.[peer]) throw new Error("That AI Node isn't shared any more.");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise((resolve, reject) => {
        this.waiting.set(base.id, { peer, resolve, reject });
        timer = setTimeout(() => reject(new Error("The shared AI Node didn't answer.")), timeoutMs);
        this.send!({ ask: { ...base, key, sig } }, peer);
      });
    } finally {
      clearTimeout(timer);
      this.waiting.delete(base.id);
    }
  }

  private setNames(names: string[]): void {
    const next = names.slice(0, maxNames).map((name) => name.slice(0, maxName));
    if (JSON.stringify(next) === JSON.stringify(this.names)) return;
    const shared = this.names.length > 0;
    this.names = next;
    if (next.length) void this.tell();
    else if (shared) {
      this.answers?.stopAll();
      void this.tell(undefined, true);
    }
  }

  // An empty list says this device stopped sharing; a device that never did says nothing.
  private async tell(peer?: string, stopped = false): Promise<void> {
    if (!this.send || (!this.names.length && !stopped)) return;
    const { key, privateKey } = this.options.signer();
    const names = this.names;
    const time = Date.now();
    const sig = await sign(privateKey, shareText(this.workspaceId, this.self, time, names));
    // Changed while signing: that change tells its own.
    if (names === this.names) this.send({ share: { names, time, key, sig } }, peer);
  }

  private async provenUser(signed: Signed, text: string): Promise<number | null> {
    if (!fresh(signed.time) || !(await verifySigned(signed.key, text, signed.sig))) return null;
    return userNumberOf(await accountId(jwk(signed.key)));
  }

  private async receive(message: Message, peer: string): Promise<void> {
    if (!message || typeof message !== "object") return;
    if ("share" in message) return this.receiveShare(message.share, peer);
    if ("ask" in message) return this.receiveAsk(message.ask, peer);
    const waiting = this.waiting.get(message.answer?.id);
    if (!waiting || waiting.peer !== peer) return;
    if (message.answer.error !== undefined) waiting.reject(new Error(String(message.answer.error)));
    else waiting.resolve(message.answer.value);
  }

  private async receiveShare(share: Share, peer: string): Promise<void> {
    if (!Array.isArray(share?.names) || share.names.length > maxNames || !share.names.every((n) => typeof n === "string" && n.length <= maxName)) return;
    const user = await this.provenUser(share, shareText(this.workspaceId, peer, share.time, share.names));
    if (user === null || !this.reaches(peer) || share.time < (this.told.get(peer) ?? 0)) return;
    this.told.set(peer, share.time);
    setSharers(this.workspaceId, peer, share.names.length ? { peer, user, names: share.names } : undefined!);
  }

  private async receiveAsk(ask: Ask, peer: string): Promise<void> {
    if (!this.answers || typeof ask?.id !== "string" || typeof ask.body !== "string") return;
    const answer = (result: { value?: unknown; error?: string }) => this.send?.({ answer: { id: ask.id, ...result } }, peer);
    const user = await this.provenUser(ask, askText(this.workspaceId, peer, this.self, ask));
    if (user === null) return answer({ error: "The request's signature isn't valid. Check both computers' clocks." });
    if (!this.names.length) return answer({ error: "That AI Node isn't shared any more." });
    try {
      const request: unknown = JSON.parse(ask.body);
      if (ask.op === "models") answer({ value: await this.answers.models(user) });
      else if (ask.op === "run") answer({ value: await this.answers.run(request, user, peer) });
      else if (ask.op === "stop") answer({ value: this.answers.stop(request, peer) });
      else if (ask.op === "progress") answer({ value: this.answers.progress(request, peer) });
    } catch {
      answer({ error: "The AI Node couldn't answer." });
    }
  }

  private dropPeer(peer: string): void {
    this.answers?.stopAll(peer);
    this.told.delete(peer);
    setSharers(this.workspaceId, peer, undefined!);
    for (const waiting of this.waiting.values()) if (waiting.peer === peer) waiting.reject(new Error("The member sharing that AI Node went offline."));
  }
}
