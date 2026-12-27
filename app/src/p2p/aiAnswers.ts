// The running side of answering AI requests from a workspace's peers, on a node (node/host.ts) and for a member's shared
// AI Nodes (memberAi.ts): whom to answer, how far each request is, and stopping them.
import type { AiServer } from "../core/ai/serve";
import type { ImageProgress } from "../core/imageGen";
import { dailyTokensKey } from "../system/workspace";
import type { Ledger } from "./ledger";
import { checkAiRequest, type AiModelsReply, type AiProgressReply, type AiRunReply } from "./nodeAi";
import { roleTablesFrom, standing } from "./permissions";

const idOf = (request: unknown) => String((request as { id?: unknown } | null)?.id);

// Whether a member's role lets it use AI others offer in the workspace.
export function mayUseAi(ledger: Ledger, user: number): boolean {
  const who = standing(roleTablesFrom((plugin, table) => ledger.select(plugin, table, {})), user, ledger.owner);
  return !who.banned && who.permissions.has("use_ai");
}

export class AiAnswers {
  private readonly running = new Map<string, AbortController>();
  private readonly progressOf = new Map<string, ImageProgress>();

  constructor(private readonly ai: AiServer, private readonly workspaceId: string, private readonly ledger: Ledger,
    private readonly allowed: (user: number) => boolean = (user) => mayUseAi(ledger, user)) {}

  // `user`: who the peer proved to be, or null.
  async models(user: number | null): Promise<AiModelsReply> {
    return user === null || !this.allowed(user) ? { models: [] } : this.ai.models(user === this.ledger.me);
  }

  async run(request: unknown, user: number | null, peer: string): Promise<AiRunReply> {
    if (user === null || !this.allowed(user)) return { ok: false, error: "You need the \"Use nodes' AI\" permission." };
    const checked = checkAiRequest(request);
    if (typeof checked === "string") return { ok: false, error: checked };
    const own = user === this.ledger.me;
    const limit = Number(this.ledger.select("workspace", "workspace_settings", { key: dailyTokensKey })[0]?.value) || 0;
    const profile = this.ledger.select("members", "members_profiles", { user_id: user })[0];
    const asker = String(profile?.nickname || profile?.display_name || profile?.username || "A member");
    if (!checked.id) return this.ai.run(this.workspaceId, user, limit, checked, { own, asker });
    const key = `${peer}|${checked.id}`;
    const stop = new AbortController();
    this.running.get(key)?.abort();
    this.running.set(key, stop);
    try {
      return await this.ai.run(this.workspaceId, user, limit, checked, { own, asker, signal: stop.signal, onProgress: (progress) => void this.progressOf.set(key, progress) });
    } finally {
      this.progressOf.delete(key);
      if (this.running.get(key) === stop) this.running.delete(key);
    }
  }

  progress(request: unknown, peer: string): AiProgressReply {
    return this.progressOf.get(`${peer}|${idOf(request)}`) ?? null;
  }

  stop(request: unknown, peer: string): boolean {
    const key = `${peer}|${idOf(request)}`;
    const stop = this.running.get(key);
    stop?.abort();
    this.running.delete(key);
    return !!stop;
  }

  // A peer that left gets no answer, so the requests it sent stop; without a peer, all of them.
  stopAll(peer?: string): void {
    for (const [key, stop] of this.running) {
      if (peer !== undefined && !key.startsWith(`${peer}|`)) continue;
      stop.abort();
      this.running.delete(key);
    }
  }
}
