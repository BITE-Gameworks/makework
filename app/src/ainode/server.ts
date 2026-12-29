// The AI Node on the network (docs/ai.md, AI Node): an OpenAI-compatible server for its running models, which is
// what the app and nodes use it as, web search, and the routes the app manages it through. Everything but `/ping` and
// `/pair` needs a paired device's token.
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { isProgram, newPairCode, newToken, tokenHash, tokenUses, type PairedDevice, type TokenUse } from "./config";
import { checkPageAsk } from "../core/pageStream";
import { checkSearchQuery, type SearchQuery } from "../core/searchResults";
import type { SafeSearch } from "../core/searxng";
import { answerMcp } from "./mcp";
import { NoPages } from "./pages";
import { SearchOff } from "./sear";
import { otherModels, otherTarget } from "./others";
import { civitaiLink, familyOf as imageFamily } from "./civitai";
import type { ImageRequest, JobProgress, VideoRequest } from "./sdcpp";
import { audioActions } from "../core/audioSpec";
import type { SavedVoice } from "../core/savedVoice";
import type { AudioRequest } from "./audiocpp";
import { Activity, stoppedMessage } from "./activity";
import { cardModes } from "./imagePlacement";
import { MediaJobs } from "./mediaJobs";
import { upscalers } from "./upscalers";
import { layersId } from "./layers";
import { recipeDefaultsOf, severalFilesByRecipe, severalFilesOf, speedUpOf } from "./imageFamilies";
import { samMaskSide, samSide, type SamPrompt } from "../core/segment";
import { awayMessage, maxPicture, type AiNodeService, type ImageSite } from "./service";

const apiBodyMax = 64 * 1024;
// What a person does on a page may be pasting a long text.
const pageBodyMax = 1024 * 1024;
// Chats carry pictures.
const proxyBodyMax = 32 * 1024 * 1024;
// A video to carry on or a sound to change comes whole.
const mediaBodyMax = 160 * 1024 * 1024;
const pairTriesPerMinute = 5;
// Searches and pages read together, by each token: search sites turn away computers that ask too much.
const lookupsPerMinute = 60;
const repoPattern = /^[\w.-]+\/[\w.-]+$/;
const imageSites = ["civitai", "huggingface"] as const;
const sitesOf = (url: URL): ImageSite[] => {
  const asked = (url.searchParams.get("sites") ?? "civitai").split(",");
  return imageSites.filter((site) => asked.includes(site));
};

const lookupPaths = new Set(["/v1/search", "/v1/search/status", "/v1/read", "/mcp"]);

// What a program's token opens; everything else refuses it.
const programPaths: Record<TokenUse, { paths: Set<string>; refusal: string }> = {
  search: { paths: lookupPaths, refusal: "This token only searches the web." },
  models: { paths: new Set(["/v1/models", "/v1/chat/completions", "/v1/embeddings", "/props", "/health"]), refusal: "This token only uses the text models." },
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  // Chrome asks before a public page reaches a private address.
  "Access-Control-Allow-Private-Network": "true",
  "Access-Control-Max-Age": "600",
};

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

function readBody(request: IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > max) {
        reject(new HttpError(413, "The request is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

async function json(request: IncomingMessage, max = apiBodyMax): Promise<Record<string, unknown>> {
  const body = await readBody(request, max);
  try {
    const value = body.length ? JSON.parse(String(body)) : {};
    if (!value || typeof value !== "object") throw new Error();
    return value as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "The request is not JSON.");
  }
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const sizePattern = /^(\d{2,4})x(\d{2,4})$/;
const maxImages = 8;
const optionalNumber = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const optionalText = (value: unknown) => (typeof value === "string" && value ? value : undefined);

// How far each running image request is, by the asker's name for it.
const imageProgress = new Map<string, JobProgress>();
const progressFor = (body: Record<string, unknown>) => {
  const id = body.progress_id;
  return typeof id === "string" && id && id.length <= 64 ? (progress: JobProgress) => void imageProgress.set(id, progress) : undefined;
};

// An image request in the AI Node's JSON shape (OpenAI's images API, with the fields image models need).
const coordinate = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= -samSide && v <= 2 * samSide;

export function samPromptOf(body: Record<string, unknown>): SamPrompt {
  const points = Array.isArray(body.points) ? body.points.slice(0, 64) : [];
  if (!points.every((p: { x?: unknown; y?: unknown }) => p && coordinate(p.x) && coordinate(p.y))) throw new HttpError(400, "A point is not valid.");
  const box = body.box as { x0?: unknown; y0?: unknown; x1?: unknown; y1?: unknown } | null | undefined;
  if (box && ![box.x0, box.y0, box.x1, box.y1].every(coordinate)) throw new HttpError(400, "The box is not valid.");
  if (!points.length && !box) throw new HttpError(400, "Give points or a box.");
  return {
    points: points.map((p: { x: number; y: number; include?: unknown }) => ({ x: p.x, y: p.y, include: p.include !== false })),
    box: box ? box as SamPrompt["box"] : null,
  };
}

// A large JSON body, such as one holding pictures.
async function jsonBody(request: IncomingMessage, max = proxyBodyMax): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(String(await readBody(request, max))) as Record<string, unknown>;
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "The request is not JSON.");
  }
}

const lorasOf = (body: Record<string, unknown>) => (Array.isArray(body.loras) ? body.loras.map((l: { model?: unknown; weight?: unknown }) => ({
  model: String(l?.model ?? ""), weight: optionalNumber(l?.weight) ?? 1,
})) : []);
const plainBase64 = (value: unknown) => optionalText(value)?.replace(/^data:[^,]*,/, "");
const mostReferences = 8;

export function videoRequestOf(body: Record<string, unknown>): { model: string; loras: { model: string; weight: number }[]; request: Omit<VideoRequest, "frames"> & { seconds: number } } {
  const prompt = String(body.prompt ?? "").trim();
  if (!prompt) throw new HttpError(400, "Say what the video shows.");
  const size = sizePattern.exec(String(body.size ?? "864x480"));
  if (!size || Math.max(Number(size[1]), Number(size[2])) > 2048) throw new HttpError(400, "Give the size as WIDTHxHEIGHT, at most 2048 on a side.");
  const references = (Array.isArray(body.references) ? body.references : []).map(plainBase64).filter((r): r is string => !!r).slice(0, mostReferences);
  const [first, last, video] = [plainBase64(body.first), plainBase64(body.last), plainBase64(body.video)];
  if (Number(!!first || !!last) + Number(!!references.length) + Number(!!video) > 1) throw new HttpError(400, "Give frames to start or end at, reference pictures, or a video to carry on: one of them.");
  return {
    model: String(body.model ?? ""),
    loras: lorasOf(body),
    request: {
      prompt, negativePrompt: optionalText(body.negative_prompt), width: Number(size[1]), height: Number(size[2]), seconds: optionalNumber(body.seconds) ?? 5,
      seed: optionalNumber(body.seed), steps: optionalNumber(body.steps), cfgScale: optionalNumber(body.cfg_scale), first, last, video,
      ...(references.length ? { references } : {}),
    },
  };
}

const actions: readonly string[] = ["make", "split", "restyle", "redo", "extend", "layer", "revoice"] satisfies AudioRequest["action"][];
const mostText = 10_000;
const shortText = (value: unknown, most = 1000) => optionalText(value)?.trim().slice(0, most) || undefined;

export function audioRequestOf(body: Record<string, unknown>): { model: string; request: AudioRequest } {
  const action = optionalText(body.action) ?? "make";
  if (!actions.includes(action)) throw new HttpError(400, `There is no action ${action}.`);
  if (typeof body.prompt === "string" && body.prompt.length > mostText) throw new HttpError(400, `Write at most ${mostText.toLocaleString("en")} characters.`);
  const audio = plainBase64(body.audio);
  if (action !== "make" && !audio) throw new HttpError(400, "Give the sound to change.");
  return {
    model: String(body.model ?? ""),
    request: {
      action: action as AudioRequest["action"], prompt: String(body.prompt ?? "").trim(), negativePrompt: shortText(body.negative_prompt), lyrics: shortText(body.lyrics, mostText),
      seconds: optionalNumber(body.seconds), seed: optionalNumber(body.seed), steps: optionalNumber(body.steps), bpm: optionalNumber(body.bpm), key: shortText(body.key, 40),
      voice: shortText(body.voice, 60), direction: shortText(body.direction), language: shortText(body.language, 20),
      ...(action === "make" ? {} : { audio }), from: optionalNumber(body.from), to: optionalNumber(body.to), keep: optionalNumber(body.keep), layer: shortText(body.layer, 60),
      savedVoice: shortText(body.savedVoice, 60), pitch: optionalNumber(body.pitch),
    },
  };
}

const refused = (e: Error): never => {
  throw new HttpError(400, e.message);
};

// `allowed`: whoever adds the voice says they may use it.
export function newVoiceOf(body: Record<string, unknown>): { details: Omit<SavedVoice, "id" | "index">; file: Buffer } {
  const name = shortText(body.name, 80);
  const file = plainBase64(body.file);
  if (!name) throw new HttpError(400, "Name the voice.");
  if (body.kind !== "rvc" && body.kind !== "clip") throw new HttpError(400, "A voice is an RVC file or a clip.");
  if (!file) throw new HttpError(400, "Give the voice's file.");
  if (body.allowed !== true) throw new HttpError(400, "Only add voices you have permission to use.");
  const about = (value: unknown) => shortText(value, 300) ?? "";
  return { details: { name, kind: body.kind, author: about(body.author), license: about(body.license), source: about(body.source) }, file: Buffer.from(file, "base64") };
}

export function imageRequestOf(body: Record<string, unknown>): { model: string; loras: { model: string; weight: number }[]; request: ImageRequest } {
  const prompt = String(body.prompt ?? "").trim();
  if (!prompt) throw new HttpError(400, "Say what the image shows.");
  const size = sizePattern.exec(String(body.size ?? "512x512"));
  if (!size) throw new HttpError(400, "Give the size as WIDTHxHEIGHT.");
  return {
    model: String(body.model ?? ""),
    loras: lorasOf(body),
    request: {
      prompt,
      negativePrompt: optionalText(body.negative_prompt),
      width: Number(size[1]),
      height: Number(size[2]),
      count: Math.max(1, Math.min(maxImages, Math.round(optionalNumber(body.n) ?? 1))),
      seed: optionalNumber(body.seed),
      steps: optionalNumber(body.steps),
      cfgScale: optionalNumber(body.cfg_scale),
      sampler: optionalText(body.sampler),
      clipSkip: optionalNumber(body.clip_skip),
      image: optionalText(body.image),
      mask: optionalText(body.mask),
      strength: optionalNumber(body.strength),
    },
  };
}

// Passes a request on to a model's server on this computer, the answer streamed back as it comes.
function forward(host: string, port: number, path: string, method: string, body: Buffer | null, response: ServerResponse, onClose: (stop: () => void) => void): void {
  const upstream = httpRequest({
    host, port, path, method,
    headers: body ? { "Content-Type": "application/json", "Content-Length": body.length } : {},
  }, (answer) => {
    response.writeHead(answer.statusCode ?? 502, { ...cors, "Content-Type": answer.headers["content-type"] ?? "application/json" });
    answer.pipe(response);
  });
  upstream.on("error", (e) => {
    if (!response.headersSent) send(response, 502, { error: { message: `The model's server failed: ${e.message}` } });
    else response.destroy();
  });
  // A client that goes away stops the work (llama-server stops generating when its connection closes).
  onClose(() => upstream.destroy());
  upstream.end(body ?? undefined);
}

export function startAiServer(service: AiNodeService, onPaired: (name: string) => void): Server {
  let pairTries: number[] = [];
  const videos = new MediaJobs("video");
  const sounds = new MediaJobs("audio");
  const activity = new Activity();
  setInterval(() => {
    videos.sweep();
    sounds.sweep();
  }, 10_000).unref();

  const deviceOf = (request: IncomingMessage): PairedDevice | undefined => {
    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];
    if (!token) return undefined;
    const hash = tokenHash(token);
    return service.settings().devices.find((d) => sameText(d.hash, hash));
  };

  // A token for a program. One it had before for the same use stops working.
  const giveToken = async (asked: unknown, only: TokenUse): Promise<string> => {
    const name = String(asked ?? "").trim().slice(0, 80);
    if (!name) throw new HttpError(400, "Name the program the token is for.");
    if (service.settings().devices.some((d) => d.name === name && !d.only)) throw new HttpError(409, `"${name}" is a paired device's name: pick another.`);
    const token = newToken();
    await service.change((c) => {
      c.devices = [...c.devices.filter((d) => !isProgram(d, name, only)), { name, hash: tokenHash(token), created: new Date().toISOString(), only }];
    });
    return token;
  };

  // When each token last looked something up, within the last minute.
  const lookups = new Map<string, number[]>();
  const countLookup = (device: PairedDevice) => {
    const now = Date.now();
    const recent = (lookups.get(device.hash) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= lookupsPerMinute) throw new HttpError(429, "Too many searches. Wait a minute.");
    lookups.set(device.hash, [...recent, now]);
  };

  // Aborted when whoever asked goes away before the answer.
  const goneSignal = (response: ServerResponse) => {
    const gone = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) gone.abort();
    });
    return gone.signal;
  };

  // What a device may look up: counted, and stopped when it goes away.
  const webFor = (device: PairedDevice, response: ServerResponse) => {
    const gone = goneSignal(response);
    const failed = (status: number) => (e: Error) => {
      throw new HttpError(e instanceof SearchOff ? 404 : status, e.message);
    };
    return {
      search: async (query: SearchQuery) => {
        countLookup(device);
        return service.sear.search(query, gone).catch(failed(503));
      },
      // What goes wrong is nearly always the page's doing.
      read: async (address: string) => {
        countLookup(device);
        return service.sear.read(address).catch(failed(422));
      },
    };
  };

  // Web search (sear.ts): the API, and the same as tools for other programs over MCP.
  async function lookUp(path: string, method: string, url: URL, device: PairedDevice, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (path === "/v1/search/status" && method === "GET") return send(response, 200, { offered: service.sear.offered, pages: service.pages.offered, sharedPages: service.pages.shared });
    if (path === "/v1/search" && method === "GET") {
      const asked = url.searchParams;
      const query = checkSearchQuery({ query: asked.get("q"), category: asked.get("category"), time: asked.get("time"), language: asked.get("language"), page: asked.get("page") });
      if (typeof query === "string") throw new HttpError(400, query);
      return send(response, 200, await webFor(device, response).search(query));
    }
    if (path === "/v1/read" && method === "POST") return send(response, 200, await webFor(device, response).read(String((await json(request)).url ?? "")));
    if (path === "/mcp" && method === "POST") {
      const answer = await answerMcp(await json(request), webFor(device, response), service.version);
      if (answer) return send(response, "error" in answer && answer.id === null ? 400 : 200, answer);
      response.writeHead(202, cors).end();
      return;
    }
    throw new HttpError(405, "Not allowed.");
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", "http://ai-node");
    const path = url.pathname;
    const method = request.method ?? "GET";
    if (method === "OPTIONS") {
      response.writeHead(204, cors).end();
      return;
    }
    if (path === "/ping") return send(response, 200, { app: "makework-ai", name: service.settings().name, version: service.version });
    if (path === "/pair" && method === "POST") {
      const now = Date.now();
      pairTries = pairTries.filter((t) => now - t < 60_000);
      if (pairTries.length >= pairTriesPerMinute) throw new HttpError(429, "Too many tries. Wait a minute.");
      const body = await json(request);
      if (!sameText(String(body.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, ""), service.settings().pairCode)) {
        pairTries.push(now);
        throw new HttpError(403, "That code is not this AI Node's.");
      }
      const name = String(body.name ?? "").trim().slice(0, 80) || "A device";
      const token = newToken();
      await service.change((c) => {
        c.devices.push({ name, hash: tokenHash(token), created: new Date().toISOString() });
        c.pairCode = newPairCode();
      });
      onPaired(name);
      return send(response, 200, { token, name: service.settings().name });
    }
    const device = deviceOf(request);
    if (!device) throw new HttpError(401, "Pair with this AI Node first.");
    const looksUp = lookupPaths.has(path);
    if (device.only) {
      // A newer version may have given tokens for uses this one doesn't know: those open nothing.
      const program = programPaths[device.only] as (typeof programPaths)[TokenUse] | undefined;
      if (!program?.paths.has(path)) throw new HttpError(403, program?.refusal ?? "This AI Node is too old for this token.");
    }

    // The member it is for, where the asking device says so.
    const who = url.searchParams.get("for")?.trim().slice(0, 80) || device.name;

    if (service.away) throw new HttpError(503, awayMessage);
    if (looksUp) return lookUp(path, method, url, device, request, response);

    // Web pages opened here (pages.ts). `others`: for a member who isn't this AI Node's owner.
    if (path === "/v1/page" && method === "POST") {
      const body = await json(request, pageBodyMax);
      if (body.others === true && !service.pages.shared) throw new HttpError(403, "This AI Node opens web pages only for its owner.");
      const ask = checkPageAsk(body.ask);
      if (typeof ask === "string") throw new HttpError(400, ask);
      return send(response, 200, await service.pages.ask(ask, device.hash, goneSignal(response)).catch((e: Error) => {
        throw new HttpError(e instanceof NoPages ? 503 : 500, e.message);
      }));
    }

    // OpenAI-compatible, for the app's sources.
    if (path === "/health") return send(response, 200, { status: "ok" });
    if (path === "/v1/models" && method === "GET") {
      // Stopped models are listed too: a request starts them.
      const lists = await Promise.all(service.settings().models.map(({ id }) => {
        const run = service.ready(id);
        if (!run) return [{ id, object: "model", created: 0, owned_by: "makework" }];
        return fetch(`${run.url}/v1/models`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json(), () => null)
          .then((d: { data?: unknown[] } | null) => (d?.data ?? [{ id }]).slice(0, 1).map((m) => ({ ...m as object, id })));
      }));
      const others = (await otherModels()).flatMap((o) => o.models.map((model) => ({ id: `${o.id}/${model}`, object: "model", created: 0, owned_by: o.label })));
      return send(response, 200, { object: "list", data: [...lists.flat(), ...others] });
    }
    if (path === "/props" && method === "GET") {
      const name = url.searchParams.get("model");
      const runs = service.readyRuns();
      const run = name ? service.ready(name) : runs.length === 1 ? runs[0] : null;
      // Each model has one slot of its own, so the app may send one request per running model at once.
      if (!run) {
        // A stopped model starts on its first request; its context is known from its settings already.
        const stopped = name ? service.settings().models.find((m) => m.id === name) : null;
        return send(response, 200, { total_slots: Math.max(1, runs.length), ...(stopped ? { default_generation_settings: { n_ctx: stopped.context } } : {}) });
      }
      const props = await fetch(`${run.url}/props`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json(), () => ({}));
      return send(response, 200, { ...props, total_slots: Math.max(1, runs.length) });
    }
    if ((path === "/v1/chat/completions" || path === "/v1/embeddings") && method === "POST") {
      const body = await readBody(request, proxyBodyMax);
      let model = "";
      try {
        model = String(JSON.parse(String(body)).model ?? "");
      } catch {
        throw new HttpError(400, "The request is not JSON.");
      }
      const stopWhenGone = (stop: () => void) => response.on("close", () => {
        if (!response.writableFinished) stop();
      });
      const task = activity.start(path === "/v1/embeddings" ? "embeddings" : "text", model, who);
      response.on("close", () => task.end(!response.writableFinished ? "stopped" : response.statusCode < 400 ? "done" : "failed"));
      task.signal.addEventListener("abort", () => {
        if (response.headersSent) response.destroy();
        else send(response, 503, { error: { message: stoppedMessage } });
      }, { once: true });
      // The AI Node's own model names never hold a "/" (service.ts modelId).
      const other = otherTarget(model);
      if (other) {
        const passed = Buffer.from(JSON.stringify({ ...JSON.parse(String(body)), model: other.model }));
        task.progress({ stage: "answering", share: null });
        forward(other.server.host, other.server.port, path, "POST", passed, response, stopWhenGone);
        return;
      }
      const runs = service.readyRuns();
      if (model && !service.ready(model)) task.progress({ stage: "loading", share: null });
      const run = model ? await service.ensure(model).catch((e: Error) => {
        throw new HttpError(503, e.message);
      }) : runs.length === 1 ? runs[0] : null;
      if (!run) throw new HttpError(404, model ? `There is no model ${model} on this AI Node.` : "Name a model.");
      // Whoever asked may have left while the model started.
      if (response.destroyed || task.signal.aborted) return;
      task.progress({ stage: "answering", share: null, card: service.textCards(run.settings.id) });
      response.on("close", service.use.answering(run.settings.id));
      forward(run.host, run.port, path, "POST", body, response, (stop) => {
        stopWhenGone(stop);
        task.signal.addEventListener("abort", stop, { once: true });
      });
      return;
    }

    if (path === "/v1/images/models" && method === "GET") {
      const { images, sdcpp } = service.settings();
      return send(response, 200, { object: "list", data: [
        ...images.filter((m) => !(m.kind === "checkpoint" && m.recipe && severalFilesByRecipe(m.recipe)?.video)).map((m) => {
          const defaults = m.kind === "lora" ? speedUpOf(m.name) : recipeDefaultsOf(m.recipe, m.name);
          const recipe = m.recipe ?? m.madeFor;
          const several = recipe ? severalFilesByRecipe(recipe) : null;
          const version = recipe ?? severalFilesOf(m.baseModel, m.name)?.recipe;
          return {
            id: m.id, object: "model", kind: m.kind, base_model: m.baseModel, family: several?.family ?? imageFamily(m.baseModel, m.name),
            ...(m.kind === "checkpoint" && several?.edit ? { edit: true } : {}), ...(version ? { version } : {}), trained_words: m.trainedWords, ...(service.fp8Runs(m.id).fp8 === "slow" ? { slow_loras: true } : {}), ...(defaults ? { steps: defaults.steps, cfg_scale: defaults.cfg } : {}), ...(m.picture ? { picture: m.picture } : {}),
          };
        }),
        ...(sdcpp ? upscalers.map((u) => ({ id: u.id, object: "model", kind: "upscaler", name: u.label, scale: u.scale })) : []),
        // Apps from before it would take it for a model that makes pictures, so it is listed when asked for.
        ...(service.layers.installed && url.searchParams.has("layers") ? [{ id: layersId, object: "model", kind: "layers", name: "See-through (drawn characters)" }] : []),
        { id: "segment-anything", object: "model", kind: "segmenter", name: "Segment Anything 2.1 (tiny)" },
      ] });
    }
    // Masks from clicks: the picture once (1024 by 1024 RGB, base64), then points and boxes on it.
    if (path === "/v1/segment/encode" && method === "POST") {
      const body = await jsonBody(request);
      const rgb = typeof body.pixels === "string" ? Buffer.from(body.pixels, "base64") : null;
      if (!rgb) throw new HttpError(400, "Give the picture as pixels.");
      const id = await service.segmenter.encode(new Uint8Array(rgb)).catch((e: Error) => {
        throw new HttpError(/Send the picture/.test(e.message) ? 400 : 503, e.message);
      });
      return send(response, 200, { id });
    }
    if (path === "/v1/segment/decode" && method === "POST") {
      const body = await json(request);
      const prompt = samPromptOf(body);
      const mask = await service.segmenter.decode(String(body.id ?? ""), prompt);
      if (!mask) throw new HttpError(404, "That picture is no longer kept: send it again.");
      return send(response, 200, { mask: Buffer.from(mask).toString("base64"), side: samMaskSide });
    }
    if (path === "/v1/images/models/picture" && method === "POST") {
      const body = await jsonBody(request);
      const picture = typeof body.picture === "string" ? body.picture : "";
      if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(picture) || picture.length > maxPicture * 1.4)
        throw new HttpError(400, "Give the picture as a small JPEG, PNG or WebP data URL.");
      await service.setImagePicture(String(body.model ?? ""), picture).catch((e: Error) => {
        throw new HttpError(404, e.message);
      });
      return send(response, 200, {});
    }
    // How far the request sent with this `progress_id` is; null before it starts and after it ends.
    if (path === "/v1/images/progress" && method === "GET") {
      const now = imageProgress.get(url.searchParams.get("id") ?? "");
      return send(response, 200, { progress: now ?? null });
    }
    if (path === "/v1/images/upscale" && method === "POST") {
      const body = await jsonBody(request);
      const image = typeof body.image === "string" ? body.image.replace(/^data:image\/[\w+.-]+;base64,/, "") : "";
      if (!image) throw new HttpError(400, "Give the picture to upscale as image.");
      const upscaler = String(body.model ?? upscalers[0]!.id);
      const out = await activity.run("upscale", upscaler, who, goneSignal(response), (signal, onProgress) => service.upscale(upscaler, image, signal, onProgress), progressFor(body)).catch((e: Error) => {
        throw new HttpError(/no upscaler/.test(e.message) ? 404 : 503, e.message);
      }).finally(() => imageProgress.delete(String(body.progress_id)));
      return send(response, 200, { created: Math.floor(Date.now() / 1000), output_format: "png", data: [{ b64_json: out }] });
    }
    // A drawn character taken apart: its layers back to front, each with its place in the picture.
    if (path === "/v1/images/layers" && method === "POST") {
      const body = await jsonBody(request);
      const image = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(typeof body.image === "string" ? body.image : "")?.[1];
      if (!image) throw new HttpError(400, "Give the picture to take apart as image, a PNG, JPEG or WebP data URL.");
      if (!service.layers.installed) throw new HttpError(404, "See-through isn't installed on this AI Node.");
      const seed = Math.abs(Math.round(optionalNumber(body.seed) ?? 42)) % 2 ** 31;
      const made = await activity.run("layers", layersId, who, goneSignal(response), (signal, onProgress) => service.layers.split(Buffer.from(image, "base64"), seed, signal, onProgress), progressFor(body)).catch((e: Error) => {
        throw new HttpError(503, e.message);
      }).finally(() => imageProgress.delete(String(body.progress_id)));
      return send(response, 200, made);
    }
    if (path === "/v1/images/generations" && method === "POST") {
      const body = await jsonBody(request);
      const { model, loras, request: wanted } = imageRequestOf(body);
      const images = await activity.run("image", model, who, goneSignal(response), (signal, onProgress) => service.generate(model, loras, wanted, signal, onProgress), progressFor(body)).catch((e: Error) => {
        throw new HttpError(/no image model|no LoRA|made for/.test(e.message) ? 404 : 503, e.message);
      }).finally(() => imageProgress.delete(String(body.progress_id)));
      return send(response, 200, { created: Math.floor(Date.now() / 1000), output_format: "png", data: images.map((b64_json) => ({ b64_json })) });
    }

    // Videos are made as jobs, in the shape of OpenAI's: asked for, followed by their id, then fetched. The LoRAs for
    // them are listed with the image models.
    if (path === "/v1/videos/models" && method === "GET") {
      return send(response, 200, { object: "list", data: service.settings().images.flatMap((m) => {
        const several = m.kind === "checkpoint" && m.recipe ? severalFilesByRecipe(m.recipe) : null;
        if (!several?.video) return [];
        const defaults = recipeDefaultsOf(m.recipe, m.name);
        return [{ id: m.id, object: "model", base_model: m.baseModel, family: several.family, version: several.recipe, video: several.video, ...(defaults ? { steps: defaults.steps, cfg_scale: defaults.cfg } : {}) }];
      }) });
    }
    if (path === "/v1/videos" && method === "POST") {
      const { model, loras, request: wanted } = videoRequestOf(await jsonBody(request, mediaBodyMax));
      const id = videos.start((stopped, tell) => activity.run("video", model, who, stopped, async (signal, onProgress) => [await service.video(model, loras, wanted, signal, onProgress)], tell));
      return send(response, 200, videos.get(id));
    }
    const video = /^\/v1\/videos\/(video_[\w-]+)(\/content)?$/.exec(path);
    if (video && method === "DELETE") {
      videos.remove(video[1]!);
      return send(response, 200, {});
    }
    if (video && method === "GET") {
      const view = videos.get(video[1]!);
      if (!view) throw new HttpError(404, "That video is no longer kept.");
      if (!video[2]) return send(response, 200, view);
      // In base64, as the desktop app's way to plain http servers (core/localFetch.ts) carries only text.
      const [made] = videos.files(video[1]!);
      if (!made) throw new HttpError(409, "That video isn't done.");
      return send(response, 200, { mime_type: made.type, b64_json: made.data.toString("base64") });
    }

    // Sound the same way: a job can give several files (a song's stems), fetched one at a time by their number.
    if (path === "/v1/audio/models" && method === "GET")
      return send(response, 200, { object: "list", data: service.audio.installed().map((m) => ({ id: m.id, object: "model", name: m.name, license: m.license, audio: m.spec })) });
    if (path === "/v1/audio/jobs" && method === "POST") {
      const { model, request: wanted } = audioRequestOf(await jsonBody(request, mediaBodyMax));
      const entry = service.audio.installed().find((m) => m.id === model);
      if (!entry) throw new HttpError(404, `There is no audio model ${model} on this AI Node.`);
      if (!audioActions(entry.spec).includes(wanted.action)) throw new HttpError(400, `${entry.name} can't do that.`);
      if (wanted.action === "make" && !wanted.prompt) throw new HttpError(400, entry.spec.kind === "speech" || entry.spec.kind === "voice" ? "Write what is said." : "Say what it sounds like.");
      return send(response, 200, sounds.get(sounds.start((stopped, tell) => activity.run("audio", model, who, stopped, (signal, onProgress) => service.audio.make(model, wanted, signal, onProgress), tell))));
    }
    if (path === "/v1/audio/voices" && method === "GET") return send(response, 200, { object: "list", data: service.audio.voices.list() });
    if (path === "/v1/audio/voices" && method === "POST") {
      const { details, file } = newVoiceOf(await jsonBody(request, mediaBodyMax));
      return send(response, 200, await service.audio.voices.add(details, file).catch(refused));
    }
    const voice = /^\/v1\/audio\/voices\/([\w-]+)(\/index)?$/.exec(path);
    if (voice && voice[2] && method === "POST") {
      const { file } = await jsonBody(request, mediaBodyMax);
      await service.audio.voices.addIndex(voice[1]!, Buffer.from(plainBase64(file) ?? "", "base64")).catch(refused);
      return send(response, 200, {});
    }
    if (voice && !voice[2] && method === "DELETE") {
      await service.audio.voices.remove(voice[1]!).catch(refused);
      return send(response, 200, {});
    }
    const sound = /^\/v1\/audio\/jobs\/(audio_[\w-]+)(?:\/files(?:\/(\d+))?)?$/.exec(path);
    if (sound && method === "DELETE") {
      sounds.remove(sound[1]!);
      return send(response, 200, {});
    }
    if (sound && method === "GET") {
      const view = sounds.get(sound[1]!);
      if (!view) throw new HttpError(404, "That sound is no longer kept.");
      const files = sounds.files(sound[1]!);
      if (path.endsWith("/files")) return send(response, 200, { files: files.map((f) => ({ name: f.name ?? "", mime_type: f.type })) });
      if (sound[2] === undefined) return send(response, 200, view);
      const made = files[Number(sound[2])];
      if (!made) throw new HttpError(409, "That sound isn't done.");
      return send(response, 200, { mime_type: made.type, name: made.name ?? "", b64_json: made.data.toString("base64") });
    }

    // Managing the AI Node, from the app.
    if (path === "/api/status" && method === "GET") return send(response, 200, { ...service.status(), activity: activity.list(), others: await otherModels() });
    const task = /^\/api\/activity\/([\w-]+)$/.exec(path);
    if (task && method === "DELETE") {
      if (!activity.stop(task[1]!)) throw new HttpError(404, "That is done already.");
      return send(response, 200, {});
    }
    if (path === "/api/hardware" && method === "POST") return send(response, 200, await service.refreshHardware());
    if (path === "/api/models/stop-all" && method === "POST") {
      await service.stopAll();
      return send(response, 200, {});
    }
    if (path === "/api/llama/remove" && method === "POST") {
      await service.removeLlama();
      return send(response, 200, {});
    }
    if (path === "/api/sdcpp/install" && method === "POST") {
      service.startSdInstall();
      return send(response, 200, {});
    }
    if (path === "/api/sdcpp/remove" && method === "POST") {
      await service.removeSd();
      return send(response, 200, {});
    }
    if (path === "/api/audiocpp/install" && method === "POST") {
      service.audio.startInstall();
      return send(response, 200, {});
    }
    if (path === "/api/audiocpp/remove" && method === "POST") {
      await service.audio.remove();
      return send(response, 200, {});
    }
    if (path === "/api/layers/install" && method === "POST") {
      service.layers.startInstall();
      return send(response, 200, {});
    }
    if (path === "/api/layers/stop" && method === "POST") {
      await service.layers.stop();
      return send(response, 200, {});
    }
    if (path === "/api/layers/remove" && method === "POST") {
      await service.layers.remove();
      return send(response, 200, {});
    }
    if (path === "/api/audio" && method === "POST") {
      service.audio.startDownload(String((await json(request)).id ?? ""));
      return send(response, 200, {});
    }
    const audio = /^\/api\/audio\/([^/]+)$/.exec(path);
    if (audio && method === "DELETE") {
      await service.audio.removeModel(decodeURIComponent(audio[1]!));
      return send(response, 200, {});
    }
    if (path === "/api/images" && method === "POST") {
      const body = await json(request);
      if (typeof body.repo === "string" || typeof body.choice === "string") {
        if (!repoPattern.test(String(body.repo)) || typeof body.choice !== "string" || !body.choice) throw new HttpError(400, "Name a repo and a file or quantization.");
        return send(response, 200, { id: await service.startHfImageDownload(String(body.repo), body.choice) });
      }
      const named = typeof body.link === "string" ? civitaiLink(body.link) : { versionId: Number(body.versionId) };
      if (!named) throw new HttpError(400, "Not a Civitai link.");
      const number = "versionId" in named ? named.versionId : named.modelId;
      if (!Number.isSafeInteger(number) || number <= 0) throw new HttpError(400, "Not a Civitai model version.");
      return send(response, 200, { id: await service.startImageDownload(named) });
    }
    const image = /^\/api\/images\/([^/]+)$/.exec(path);
    if (image && method === "DELETE") {
      await service.removeImage(decodeURIComponent(image[1]));
      return send(response, 200, {});
    }
    if (path === "/api/hf/recommended" && method === "GET") return send(response, 200, await service.recommended());
    if (path === "/api/llama/install" && method === "POST") {
      service.startInstall();
      return send(response, 200, {});
    }
    if (path === "/api/search" && method === "POST") {
      const body = await json(request);
      if (body.safe === 0 || body.safe === 1 || body.safe === 2) await service.sear.setSafe(body.safe satisfies SafeSearch);
      if (typeof body.on === "boolean") await service.setSearch(body.on);
      return send(response, 200, {});
    }
    if (path === "/api/pages" && method === "POST") {
      const body = await json(request);
      if (typeof body.shared === "boolean") await service.pages.setShared(body.shared);
      if (typeof body.on === "boolean") await service.pages.setOn(body.on);
      return send(response, 200, {});
    }
    if (path === "/api/pages/update" && method === "POST") {
      service.pages.update();
      return send(response, 200, {});
    }
    if (path === "/api/search/update" && method === "POST") {
      service.sear.update();
      return send(response, 200, {});
    }
    // Tokens for programs, each for one use (config.ts tokenUses).
    if (path === "/api/programs" && (method === "POST" || method === "DELETE")) {
      const body = await json(request);
      const only = tokenUses.find((use) => use === body.only);
      if (!only) throw new HttpError(400, `A program's token is for one of: ${tokenUses.join(", ")}.`);
      if (method === "POST") return send(response, 200, { token: await giveToken(body.name, only) });
      await service.change((c) => {
        c.devices = c.devices.filter((d) => !isProgram(d, String(body.name ?? ""), only));
      });
      return send(response, 200, {});
    }
    // The way to a token that searches which AI Nodes and apps up to 1.2 know too.
    if (path === "/api/search/tokens" && method === "POST") return send(response, 200, { token: await giveToken((await json(request)).name, "search") });
    if (path === "/api/settings" && method === "POST") {
      const body = await json(request);
      await service.change((c) => {
        if (typeof body.hfToken === "string") {
          if (body.hfToken.trim()) c.hfToken = body.hfToken.trim();
          else delete c.hfToken;
        }
        if (typeof body.name === "string" && body.name.trim()) c.name = body.name.trim().slice(0, 80);
      });
      if (typeof body.civitaiKey === "string") await service.setCivitaiKey(body.civitaiKey);
      if (body.runtime === "docker" || body.runtime === "local") await service.setRuntime(body.runtime);
      const cards = body.imageCards as { mode?: unknown; first?: unknown } | undefined;
      if (cards && typeof cards === "object") await service.setImageCards({
        mode: cardModes.find((mode) => mode === cards.mode),
        first: typeof cards.first === "string" || cards.first === null ? cards.first : undefined,
      });
      if (typeof body.card === "string" && typeof body.on === "boolean") await service.setCard(body.card, body.on);
      const memory = (value: unknown) => (value === null ? null : typeof value === "number" && Number.isFinite(value) ? value : undefined);
      await service.setMemory({ graphicsBudget: memory(body.graphicsBudget), idleMinutes: memory(body.idleMinutes) });
      return send(response, 200, {});
    }
    // Image models to download: `sites` is civitai, huggingface or both, comma-separated.
    if (path === "/api/images/search" && method === "GET") {
      const kind = url.searchParams.get("kind");
      return send(response, 200, await service.searchImages(url.searchParams.get("q") ?? "", kind === "checkpoint" || kind === "lora" || kind === "video" ? kind : null,
        url.searchParams.get("adult") === "1", sitesOf(url), url.searchParams.get("for") || undefined));
    }
    if (path === "/api/images/recommended" && method === "GET") return send(response, 200, await service.recommendedImages(url.searchParams.get("adult") === "1", sitesOf(url)));
    if (path === "/api/hf/search" && method === "GET") return send(response, 200, await service.search(url.searchParams.get("q") ?? ""));
    if (path === "/api/hf/choices" && method === "GET") {
      const repo = url.searchParams.get("repo") ?? "";
      if (!repoPattern.test(repo)) throw new HttpError(400, "Not a model name.");
      return send(response, 200, await service.choices(repo));
    }
    if (path === "/api/models" && method === "POST") {
      const body = await json(request);
      const repo = String(body.repo ?? "");
      if (!repoPattern.test(repo)) throw new HttpError(400, "Not a model name.");
      return send(response, 200, { id: await service.startDownload(repo, String(body.quant ?? "")) });
    }
    const download = /^\/api\/downloads\/([^/]+)$/.exec(path);
    if (download && method === "DELETE") {
      service.dropDownload(decodeURIComponent(download[1]));
      return send(response, 200, {});
    }
    const model = /^\/api\/models\/([^/]+)(?:\/(start|stop|to-images))?$/.exec(path);
    if (model) {
      const id = decodeURIComponent(model[1]);
      if (model[2] === "start" && method === "POST") await service.start(id);
      else if (model[2] === "stop" && method === "POST") await service.stop(id);
      else if (model[2] === "to-images" && method === "POST") await service.moveToImages(id);
      else if (!model[2] && method === "DELETE") await service.remove(id);
      else if (!model[2] && method === "POST") {
        const body = await json(request);
        await service.update(id, {
          ...(typeof body.context === "number" ? { context: body.context } : {}),
          ...(typeof body.autostart === "boolean" ? { autostart: body.autostart } : {}),
          ...(body.splitMode === "layer" || body.splitMode === "row" ? { splitMode: body.splitMode } : {}),
        });
      } else throw new HttpError(405, "Not allowed.");
      return send(response, 200, {});
    }
    throw new HttpError(404, "Not found.");
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((e: unknown) => {
      if (response.headersSent) return response.destroy();
      const status = e instanceof HttpError ? e.status : 500;
      send(response, status, { error: { message: e instanceof Error ? e.message : String(e) } });
    });
  });
  return server;
}
