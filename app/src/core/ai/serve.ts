// Answers others' AI requests from a list of sources (docs/ai.md): on a node its own (node/ai.ts), in the app the AI
// Nodes a member shares with a workspace (sharing.ts). Each member's tokens per day are counted against the
// workspace's limit.
import { claudeBusy, claudeComplete, claudeModels } from "./anthropic";
import { imageGenerate, imageLayers, imageModels, imageUpscale, type ImageModelInfo, type ImageServer, type OnImageProgress, type PictureLayers } from "../imageGen";
import { llmBusy, llmChat, llmComplete, llmContextSize, llmEmbed, llmModels, llmSeesPictures, UnusableAnswer, type LlmReply, type LlmServer } from "../llm";
import { noWebOffers, serverPage, serverRead, serverSearch, webOffers, type WebOffers } from "../searchServer";
import { audioGenerate, audioModels, type AudioModelInfo } from "../audioGen";
import { base64Of, blobOf } from "../mediaJob";
import { videoGenerate, videoModels, type VideoModelInfo } from "../videoGen";
import { trimEnd } from "../text";
import type { AiModelsReply, AiRunReply, AiRunRequest, SentFile } from "../../p2p/nodeAi";
import type { PageAsk } from "../pageStream";

export interface ServedSource { name: string; kind: "openai" | "anthropic"; url: string; key?: string }

const sourcesTtlMs = 10_000;
const modelsTtlMs = 60_000;
const mediaListWaitMs = 2000;
const charsPerToken = 4;
// Images count against the same daily limit as text.
export const tokensPerImage = 1000;
// Videos and sounds count by what comes back: a video, or one sound or stem.
export const tokensPerVideo = 20_000;
export const tokensPerSound = 2000;
// Requests kept to compare a member's next one with: how many, how long each may be (pictures make them longer), and
// how many characters at its beginning tell its kind.
const mostCompared = 200;
const longestCompared = 500_000;
const kindLength = 200;
// A window of an AI Node's browser closes by itself before this.
const windowKeptMs = 15 * 60_000;

export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

export class AiServer {
  private sources: { at: number; list: Promise<ServedSource[]> } | null = null;
  private readonly lists = new Map<string, { at: number; models: Promise<string[]> }>();
  private readonly imageLists = new Map<string, { at: number; models: Promise<ImageModelInfo[]> }>();
  private readonly mediaLists = new Map<string, { at: number; models: Promise<{ videos: VideoModelInfo[]; audio: AudioModelInfo[] }> }>();
  private readonly offering = new Map<string, { at: number; offers: Promise<WebOffers> }>();
  // Which source opened a web page's window, and who asked for it: nobody else may use it.
  private readonly windows = new Map<string, { source: ServedSource; asker: string; usedAt: number }>();
  // Image requests running or waiting at each source.
  private readonly imagesAt = new Map<string, number>();
  private readonly usage = new Map<string, number>();
  // The members' last answered requests to models on llama.cpp, those of a kind (a plugin's begin alike) apart.
  private readonly answered = new Map<string, string>();
  private readonly infos = new Map<string, Promise<{ vision: boolean; context: number | null }>>();

  // `counted`: called after tokens were added to `usage`.
  constructor(private readonly readSources: () => Promise<ServedSource[]>, private readonly counted: () => void = () => {}) {}

  // Today's use, for keeping it over a restart.
  usageToday(): Record<string, number> {
    const day = today();
    return Object.fromEntries([...this.usage].filter(([key]) => key.endsWith(`|${day}`)));
  }

  addUsage(stored: Record<string, number>): void {
    const day = today();
    for (const [key, used] of Object.entries(stored)) if (key.endsWith(`|${day}`)) this.usage.set(key, (this.usage.get(key) ?? 0) + used);
  }

  async offers(): Promise<boolean> {
    return (await this.listSources()).length > 0;
  }

  private listSources(): Promise<ServedSource[]> {
    if (!this.sources || Date.now() - this.sources.at > sourcesTtlMs) this.sources = { at: Date.now(), list: this.readSources().catch(() => []) };
    return this.sources.list;
  }

  private modelsOf(source: ServedSource): Promise<string[]> {
    const key = `${source.kind}|${source.url}|${source.key ?? ""}`;
    const cached = this.lists.get(key);
    if (cached && Date.now() - cached.at < modelsTtlMs) return cached.models;
    const models = source.kind === "anthropic"
      ? claudeModels(source.key ?? null).then((list) => list.map((m) => m.id))
      : llmModels(server(source));
    models.catch(() => this.lists.delete(key));
    this.lists.set(key, { at: Date.now(), models });
    return models;
  }

  private imageModelsOf(source: ServedSource): Promise<ImageModelInfo[]> {
    if (source.kind === "anthropic") return Promise.resolve([]);
    const key = `${source.url}|${source.key ?? ""}`;
    const cached = this.imageLists.get(key);
    if (cached && Date.now() - cached.at < modelsTtlMs) return cached.models;
    const models = imageModels({ baseUrl: source.url, apiKey: source.key });
    models.catch(() => this.imageLists.delete(key));
    this.imageLists.set(key, { at: Date.now(), models });
    return models;
  }

  // A source's video and audio models.
  private async mediaOf(source: ServedSource): Promise<{ videos: VideoModelInfo[]; audio: AudioModelInfo[] }> {
    if (source.kind === "anthropic") return { videos: [], audio: [] };
    const key = `${source.url}|${source.key ?? ""}`;
    let known = this.mediaLists.get(key);
    if (!known || Date.now() - known.at > modelsTtlMs) {
      known = {
        at: Date.now(),
        // Models that speak in a kept voice need one, and voices stay with the AI Node's owner.
        models: Promise.all([videoModels(at(source)).catch(() => []), audioModels(at(source)).then((list) => list.filter((m) => !m.audio.savedVoice), () => [])])
          .then(([videos, audio]) => ({ videos, audio })),
      };
      this.mediaLists.set(key, known);
    }
    // A server that never answers for these must not hold up the list of its other models.
    return Promise.race([known.models, new Promise<{ videos: VideoModelInfo[]; audio: AudioModelInfo[] }>((resolve) => setTimeout(() => resolve({ videos: [], audio: [] }), mediaListWaitMs))]);
  }

  // The first source that does what is asked of the web, if any.
  private async webSource(does: (offers: WebOffers) => boolean): Promise<ServedSource | null> {
    for (const source of await this.listSources()) {
      if (source.kind === "anthropic") continue;
      const key = `${source.url}|${source.key ?? ""}`;
      let known = this.offering.get(key);
      if (!known || Date.now() - known.at > modelsTtlMs) {
        known = { at: Date.now(), offers: webOffers(at(source)).catch(() => noWebOffers) };
        this.offering.set(key, known);
      }
      if (does(await known.offers)) return source;
    }
    return null;
  }

  private searchSource = () => this.webSource((offers) => offers.search);
  // `own`: for the owner of the AI Node, on another of their devices.
  private pageSource = (own: boolean) => this.webSource((offers) => offers.pages && (own || offers.sharedPages));

  private busy(source: ServedSource): number {
    return source.kind === "anthropic" ? claudeBusy() : llmBusy(server(source));
  }

  // Whether a model takes pictures and its context size, asked once per model.
  private info(source: ServedSource, model: string) {
    const key = `${source.kind}|${source.url}|${model}`;
    let known = this.infos.get(key);
    if (!known) {
      known = source.kind === "anthropic"
        ? claudeModels(source.key ?? null).then((list) => {
          const found = list.find((m) => m.id === model);
          return { vision: found?.seesPictures ?? true, context: found?.contextSize ?? null };
        })
        : Promise.all([llmSeesPictures(server(source, model)), llmContextSize(server(source, model))]).then(([vision, context]) => ({ vision, context }));
      known.catch(() => this.infos.delete(key));
      this.infos.set(key, known);
    }
    return known.catch(() => ({ vision: false, context: null }));
  }

  // `own`: asked by the account whose sources these are.
  async models(own = false): Promise<AiModelsReply> {
    const [search, pages] = [this.searchSource(), this.pageSource(own)];
    const offered = new Map<string, { busy: number; source: ServedSource; tools: boolean }>();
    for (const source of await this.listSources()) {
      for (const id of await this.modelsOf(source).catch((): string[] => [])) {
        const busy = this.busy(source);
        const known = offered.get(id);
        const tools = known?.tools || takesTools(source);
        offered.set(id, known && busy >= known.busy ? { ...known, tools } : { busy, source, tools });
      }
    }
    const images = new Map<string, ImageModelInfo & { busy: number }>();
    for (const source of await this.listSources()) {
      const busy = this.imagesAt.get(source.url) ?? 0;
      for (const m of await this.imageModelsOf(source).catch((): ImageModelInfo[] => []))
        if (m.kind !== "segmenter" && (!images.has(m.id) || busy < images.get(m.id)!.busy)) images.set(m.id, { ...m, busy });
    }
    const videos = new Map<string, VideoModelInfo & { busy: number }>();
    const audio = new Map<string, AudioModelInfo & { busy: number }>();
    for (const source of await this.listSources()) {
      const busy = this.imagesAt.get(source.url) ?? 0;
      const media = await this.mediaOf(source);
      for (const m of media.videos) if (busy < (videos.get(m.id)?.busy ?? Infinity)) videos.set(m.id, { ...m, busy });
      for (const m of media.audio) if (busy < (audio.get(m.id)?.busy ?? Infinity)) audio.set(m.id, { ...m, busy });
    }
    return {
      models: await Promise.all([...offered].map(async ([id, { busy, source, tools }]) => ({ id, busy, tools, ...await this.info(source, id) }))),
      ...(images.size ? { images: [...images.values()] } : {}),
      ...(videos.size ? { videos: [...videos.values()] } : {}),
      ...(audio.size ? { audio: [...audio.values()] } : {}),
      ...(await search ? { search: true } : {}),
      ...(await pages ? { pages: true } : {}),
    };
  }

  used(workspaceId: string, user: number): number {
    return this.usage.get(`${workspaceId}|${user}|${today()}`) ?? 0;
  }

  private count(workspaceId: string, user: number, tokens: number): void {
    const key = `${workspaceId}|${user}|${today()}`;
    this.usage.set(key, (this.usage.get(key) ?? 0) + tokens);
    this.counted();
  }

  // Counts an answer. What the source still held doesn't count again as far as the member's request before began the same
  // way. The rest was never counted for them: others asked it, or they stopped the request.
  private countAnswer(workspaceId: string, user: number, place: string, messages: unknown[], { promptTokens, heldTokens, completionTokens }: Pick<LlmReply, "promptTokens" | "heldTokens" | "completionTokens">): void {
    const repeated = heldTokens === undefined ? 0 : Math.floor(promptTokens * this.repeats(`${workspaceId}|${user}|${place}`, JSON.stringify(messages)));
    this.count(workspaceId, user, promptTokens - Math.min(heldTokens ?? 0, repeated) + completionTokens);
  }

  // The share of a request that is the same as in the one before it of its kind.
  private repeats(asker: string, request: string): number {
    const kind = `${asker}|${request.slice(0, kindLength)}`, before = this.answered.get(kind) ?? "";
    // The longest unused one goes first.
    this.answered.delete(kind);
    if (request.length <= longestCompared) this.answered.set(kind, request);
    if (this.answered.size > mostCompared) this.answered.delete(this.answered.keys().next().value!);
    let same = 0;
    while (same < before.length && before[same] === request[same]) same++;
    return same / request.length;
  }

  // `dailyTokens`: the workspace's limit per member (0: none). A stopped request counts no tokens: its source didn't say
  // how many it used.
  async run(workspaceId: string, user: number, dailyTokens: number, request: AiRunRequest,
    { own = false, asker, signal, onProgress }: { own?: boolean; asker?: string; signal?: AbortSignal; onProgress?: OnImageProgress } = {}): Promise<AiRunReply> {
    // No model works on it, so it costs no tokens.
    if (request.kind === "page") return this.page(`${workspaceId}|${user}`, own, request.ask, signal);
    if (dailyTokens > 0 && this.used(workspaceId, user) >= dailyTokens)
      return { ok: false, error: `You have used today's ${dailyTokens} tokens of this workspace's node AI.` };
    if (request.kind === "image") {
      const r = request.request;
      return this.atImageSource(workspaceId, user, [r.model, ...(r.loras ?? []).map((l) => l.model)], (s) => imageGenerate({ ...s, asker }, r, signal, onProgress), signal);
    }
    if (request.kind === "upscale") {
      const r = request.request;
      return this.atImageSource(workspaceId, user, [r.model], async (s) => [await imageUpscale({ ...s, asker }, r, signal, onProgress)], signal);
    }
    if (request.kind === "layers") {
      const r = request.request;
      let layers: PictureLayers | undefined;
      const reply = await this.atImageSource(workspaceId, user, [r.model], async (s) => {
        layers = await imageLayers({ ...s, asker }, r, signal, onProgress);
        return [""];
      }, signal);
      return reply.ok ? { ok: true, layers } : reply;
    }
    if (request.kind === "video") {
      const { video, ...rest } = request.request;
      return this.atMediaSource(workspaceId, user, "videos", rest.model, async (s) =>
        [{ name: "", blob: await videoGenerate({ ...s, asker }, { ...rest, ...(video ? { video: blobOf(video) } : {}) }, signal, onProgress) }], tokensPerVideo, signal);
    }
    if (request.kind === "audio") {
      const { audio, ...rest } = request.request;
      return this.atMediaSource(workspaceId, user, "audio", rest.model,
        (s) => audioGenerate({ ...s, asker }, { ...rest, ...(audio ? { audio: blobOf(audio) } : {}) }, signal, onProgress), tokensPerSound, signal);
    }
    if (request.kind === "search" || request.kind === "read") return this.lookUp(workspaceId, user, request, signal);
    const candidates: ServedSource[] = [];
    for (const source of await this.listSources())
      if ((request.kind !== "tools" || takesTools(source)) && (await this.modelsOf(source).catch((): string[] => [])).includes(request.model)) candidates.push(source);
    if (!candidates.length) return { ok: false, error: `This node doesn't offer ${request.model}${request.kind === "tools" ? " to other programs" : ""}.` };
    const source = candidates.reduce((a, b) => (this.busy(b) < this.busy(a) ? b : a));
    // Names stay with AI Nodes, the only sources with image models of their own.
    const isAiNode = (await this.imageModelsOf(source).catch((): ImageModelInfo[] => [])).length > 0;
    const to: LlmServer = { ...server(source, request.model), ...(isAiNode ? { asker } : {}) };
    const place = `${source.url}|${request.model}`;
    try {
      if (request.kind === "embed") {
        if (source.kind === "anthropic") return { ok: false, error: "Claude has no embedding models." };
        const vectors = await llmEmbed(to, request.texts, signal);
        this.count(workspaceId, user, Math.ceil(request.texts.join("").length / charsPerToken));
        return { ok: true, vectors };
      }
      if (request.kind === "tools") {
        const completion = await llmChat(to, request.chat, signal);
        const { prompt_tokens_details: details, ...usage } = completion.usage;
        this.countAnswer(workspaceId, user, place, request.chat.messages, { promptTokens: usage.prompt_tokens, heldTokens: details?.cached_tokens, completionTokens: usage.completion_tokens });
        return { ok: true, completion: { ...completion, usage } };
      }
      const options = { schema: request.schema, maxTokens: request.maxTokens, temperature: request.temperature, think: request.think, signal };
      const reply = source.kind === "anthropic"
        ? await claudeComplete(source.key ?? null, request.model, request.messages, options)
        : await llmComplete(to, request.messages, options);
      this.countAnswer(workspaceId, user, place, request.messages, reply);
      return { ok: true, reply: reply.heldTokens === undefined ? reply : { ...reply, heldTokens: 0 } };
    } catch (e) {
      if (e instanceof UnusableAnswer && request.kind === "chat") this.countAnswer(workspaceId, user, place, request.messages, e.reply);
      return failure(source, e, signal);
    }
  }

  // Searches the web or reads a page; what comes back counts as the tokens a model reads it in.
  private async lookUp(workspaceId: string, user: number, request: AiRunRequest & { kind: "search" | "read" }, signal?: AbortSignal): Promise<AiRunReply> {
    const source = await this.searchSource();
    if (!source) return { ok: false, error: "This node doesn't search the web." };
    try {
      const answer = request.kind === "search" ? { found: await serverSearch(at(source), request.query, signal) } : { page: await serverRead(at(source), request.url, signal) };
      this.count(workspaceId, user, Math.ceil(JSON.stringify(answer).length / charsPerToken));
      return { ok: true, ...answer };
    } catch (e) {
      return failure(source, e, signal);
    }
  }

  // Opens a web page's window, or does something in one `asker` opened.
  private async page(asker: string, own: boolean, ask: PageAsk, signal?: AbortSignal): Promise<AiRunReply> {
    for (const [id, { usedAt }] of this.windows) if (Date.now() - usedAt > windowKeptMs) this.windows.delete(id);
    const opened = ask.do === "open" ? null : this.windows.get(ask.id);
    if (ask.do !== "open" && opened?.asker !== asker) return { ok: true, shown: { closed: true } };
    const source = opened?.source ?? await this.pageSource(own);
    if (!source) return { ok: false, error: "This node doesn't open web pages." };
    try {
      const shown = await serverPage(at(source), ask, !own, signal);
      const id = ask.do === "open" ? shown.id : ask.id;
      if (shown.closed || ask.do === "close") this.windows.delete(id!);
      else if (id) this.windows.set(id, { source, asker, usedAt: Date.now() });
      return { ok: true, shown };
    } catch (e) {
      return failure(source, e, signal);
    }
  }

  // Runs `call` at the source offering every model in `wanted` with the fewest images waiting; each picture counts as
  // tokensPerImage.
  private async atImageSource(workspaceId: string, user: number, wanted: string[], call: (server: ImageServer) => Promise<string[]>,
    signal?: AbortSignal): Promise<AiRunReply> {
    const candidates: ServedSource[] = [];
    for (const source of await this.listSources()) {
      const ids = new Set((await this.imageModelsOf(source).catch((): ImageModelInfo[] => [])).map((m) => m.id));
      if (wanted.every((id) => ids.has(id))) candidates.push(source);
    }
    return this.atLeastBusy(candidates, wanted[0], async (s) => {
      const images = await call(s);
      this.count(workspaceId, user, images.length * tokensPerImage);
      return { ok: true, images };
    }, signal);
  }

  private async atMediaSource(workspaceId: string, user: number, kind: "videos" | "audio", model: string,
    make: (server: ImageServer) => Promise<{ name: string; blob: Blob }[]>, tokensEach: number, signal?: AbortSignal): Promise<AiRunReply> {
    const candidates: ServedSource[] = [];
    for (const source of await this.listSources()) if ((await this.mediaOf(source))[kind].some((m) => m.id === model)) candidates.push(source);
    return this.atLeastBusy(candidates, model, async (s) => {
      const made = await make(s);
      this.count(workspaceId, user, made.length * tokensEach);
      const files: SentFile[] = [];
      for (const { name, blob } of made) files.push({ name, mime_type: blob.type, b64_json: await base64Of(blob) });
      return { ok: true, files };
    }, signal);
  }

  private async atLeastBusy(candidates: ServedSource[], model: string, call: (server: ImageServer) => Promise<AiRunReply>, signal?: AbortSignal): Promise<AiRunReply> {
    if (!candidates.length) return { ok: false, error: `This node doesn't offer ${model}.` };
    const waiting = (s: ServedSource) => this.imagesAt.get(s.url) ?? 0;
    const source = candidates.reduce((a, b) => (waiting(b) < waiting(a) ? b : a));
    this.imagesAt.set(source.url, waiting(source) + 1);
    try {
      return await call(at(source));
    } catch (e) {
      return failure(source, e, signal);
    } finally {
      this.imagesAt.set(source.url, waiting(source) - 1);
    }
  }
}

// Claude takes tools in a form of its own.
const takesTools = (source: ServedSource) => source.kind === "openai";

// What to tell the asker: the source's address stays here.
function failure(source: ServedSource, e: unknown, signal?: AbortSignal): AiRunReply & { ok: false } {
  if (signal?.aborted) return { ok: false, error: "Stopped." };
  const message = e instanceof Error ? e.message : String(e);
  return { ok: false, error: source.url ? message.split(trimEnd(source.url, "/")).join(source.name) : message };
}

const at = (source: ServedSource) => ({ baseUrl: source.url, apiKey: source.key });
const server = (source: ServedSource, model?: string): LlmServer => ({ baseUrl: source.url, apiKey: source.key, model });
