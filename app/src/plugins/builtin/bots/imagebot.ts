// Image-bot (docs/ai.md): makes a picture from each message, with an image model and no language model. In its channels
// every message is a prompt; anywhere else, an @mention is. It can also upscale pictures.
import { contentBlob } from "../../../core/content";
import { aiImageModels } from "../../../core/ai";
import type { ImageModelInfo } from "../../../core/imageGen";
import { resample, resamplers, type Resampler } from "../paint/resample";
import { familySide } from "../../../core/imageSizes";
import type { BotAttachment, BotContext, BotMessage, BotType } from "../../types";
import { imagebotLook, pigmentName } from "./identity";

// A prompt with "--wide", "--tall" or "--square" picks the shape; "--seed 42" a seed.
const shapes: Record<string, [number, number]> = { square: [1, 1], wide: [16, 9], tall: [9, 16] };
const maxPrompt = 2000;
// Each member's pictures wait their turn: one at a time per bot.
let queue = Promise.resolve();

interface Made { prompt: string; seed: number | null; shape: string; image: string }
const last = new Map<string, Made>();
const lastKey = (context: BotContext, channelId: number) => `${context.bot.id}:${channelId}`;

export function promptOf(text: string): { prompt: string; shape: string; seed: number | null } {
  let shape = "square";
  let seed: number | null = null;
  const prompt = text
    .replace(/--(square|wide|tall)\b/gi, (_, s: string) => {
      shape = s.toLowerCase();
      return "";
    })
    .replace(/--seed\s+(\d+)/gi, (_, n: string) => {
      seed = Number(n);
      return "";
    })
    .replace(/<@\d+>/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxPrompt);
  return { prompt, shape, seed };
}

// The picture's size: the model's own area in the shape asked for, in steps of 64.
export function sizeFor(family: string | null, shape: string): { width: number; height: number } {
  const [w, h] = shapes[shape] ?? shapes.square!;
  const side = familySide(family);
  const scale = side / Math.sqrt(w * h);
  const step = (v: number) => Math.max(256, Math.round((v * scale) / 64) * 64);
  return { width: step(w), height: step(h) };
}

const fileOf = async (url: string, name: string) => {
  const blob = await (await fetch(url)).blob();
  return new File([blob], name, { type: blob.type || "image/png" });
};

const dataUrlOf = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(new Error("The picture could not be read."));
  reader.readAsDataURL(blob);
});

const slug = (prompt: string) => prompt.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "picture";

// Runs one job after the ones before it, with the bot shown typing.
function inTurn(context: BotContext, message: BotMessage, work: () => Promise<void>): Promise<void> {
  const run = queue.then(async () => {
    context.typing(message.channelId, message.threadId, true);
    try {
      await work();
    } catch (e) {
      await context.post(message.channelId, `I couldn't: ${e instanceof Error ? e.message : String(e)}`, { threadId: message.threadId });
    } finally {
      context.typing(message.channelId, message.threadId, false);
    }
  });
  queue = run.catch(() => {});
  return run;
}

async function make(context: BotContext, message: BotMessage, text: string, again?: Made): Promise<void> {
  const asked = again ?? { ...promptOf(text), image: "" };
  if (!asked.prompt) {
    await context.post(message.channelId, "Tell me what to draw, like `a fox in the snow --wide`.", { threadId: message.threadId });
    return;
  }
  await inTurn(context, message, async () => {
    const config = context.bot.config;
    const models = await context.aiImageModels();
    const model = String(config.model || "") || models.find((m) => m.kind === "checkpoint")?.id;
    const info = models.find((m) => m.id === model);
    if (!model || !info) throw new Error("no image model is offered. Download one on an AI Node (Settings > AI).");
    const seed = again ? null : asked.seed;
    const [image] = await context.aiImage({ model }, {
      prompt: asked.prompt, negativePrompt: String(config.negative || "") || undefined, ...sizeFor(info.family, asked.shape),
      steps: Number(config.steps) || undefined, seed: seed ?? undefined,
    });
    if (!image) throw new Error("the model gave no picture.");
    last.set(lastKey(context, message.channelId), { ...asked, image });
    await context.post(message.channelId, `**${asked.prompt}**`, {
      threadId: message.threadId, files: [await fileOf(image, `${slug(asked.prompt)}.png`)],
      buttons: [{ label: "Again", command: "/again" }, { label: "Upscale", command: "/upscale" }],
    });
  });
}

interface Upscaler { detail?: string; id: string; label: string; plain?: Resampler }

// The upscalers there are: the AI Nodes' (Real-ESRGAN) first, then resizing on this device without AI.
async function upscalersOf(models: Promise<ImageModelInfo[]>): Promise<Upscaler[]> {
  const ai = (await models.catch(() => [])).filter((m) => m.kind === "upscaler").map((m) => ({ id: m.id, label: m.name ?? m.id, detail: m.sources?.join(", ") }));
  return [...ai, ...resamplers.map((r) => ({ id: r.value, label: `${r.label}, no AI`, plain: r.value }))];
}

// The one called `name` (its id, its label, or part of that); the first when empty, undefined when there is none.
async function upscalerNamed(context: BotContext, name: string): Promise<Upscaler | undefined> {
  const all = await upscalersOf(context.aiImageModels());
  const wanted = name.trim().toLowerCase();
  return wanted ? all.find((u) => u.id === wanted || u.label.toLowerCase() === wanted) ?? all.find((u) => u.label.toLowerCase().includes(wanted)) : all[0];
}

const largestSide = 8192;

async function resized(url: string, how: Resampler): Promise<string> {
  const bitmap = await createImageBitmap(await (await fetch(url)).blob());
  if (Math.max(bitmap.width, bitmap.height) * 4 > largestSide) throw new Error(`that would be larger than ${largestSide} pixels on a side.`);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return resample(canvas, canvas.width * 4, canvas.height * 4, how).toDataURL("image/png");
}

async function upscale(context: BotContext, message: BotMessage, asked: string): Promise<string | null> {
  const attached: BotAttachment | undefined = (message.attachments ?? []).find((a) => a.mime.startsWith("image/"));
  const made = last.get(lastKey(context, message.channelId));
  if (!attached && !made) return "Attach a picture to `/upscale`, or ask me for one first.";
  const picked = await upscalerNamed(context, asked || String(context.bot.config.upscaler || ""));
  if (!picked) return `I have no upscaler "${asked || context.bot.config.upscaler}". There are: ${(await upscalersOf(context.aiImageModels())).map((u) => u.label).join(", ")}.`;
  await inTurn(context, message, async () => {
    const image = attached ? await dataUrlOf(await contentBlob(attached.url, attached.mime)) : made!.image;
    const larger = picked.plain ? await resized(image, picked.plain) : await context.aiUpscale({ image, model: picked.id });
    const name = attached ? attached.name.replace(/\.[^.]+$/, "") : slug(made!.prompt);
    await context.post(message.channelId, `Four times larger, with ${picked.label}:`, { threadId: message.threadId, files: [await fileOf(larger, `${name}-x4.png`)] });
  });
  return null;
}

const checkpointNames = (_config: Record<string, unknown>, _secret: string | null, _bots: unknown, workspaceId: string) =>
  aiImageModels(workspaceId).then((list) => list.filter((m) => m.kind === "checkpoint").map((m) => ({ value: m.id, detail: m.sources?.join(", ") })), () => []);

export const imagebot: BotType = {
  look: imagebotLook,
  randomName: pigmentName,
  label: "Image-bot",
  ai: "image",
  description: "Makes a picture from each message with an image model (no language model), and upscales pictures.",
  permissions: ["read:chat"],
  settings: {
    channels: { label: "Every message is a prompt in these channels (elsewhere, @mention it)", type: "channels", channelType: "chat" },
    model: { label: "Image model", type: "text", placeholder: "The first one offered", suggest: checkpointNames },
    negative: { label: "Leave out (negative prompt)", type: "text", placeholder: "blurry, low quality" },
    steps: { label: "Steps", type: "number", short: "Steps", min: 1, max: 150, decimals: 0, placeholder: "The model's own" },
    upscaler: {
      label: "Upscaler", type: "text", placeholder: "The first one: Real-ESRGAN with an AI Node, else Lanczos",
      suggest: async (_config, _secret, _bots, workspaceId) => (await upscalersOf(aiImageModels(workspaceId))).map((u) => ({ value: u.label, detail: u.detail })),
    },
  },
  commands: {
    draw: {
      usage: "/draw a fox in the snow [--wide | --tall] [--seed 42]", help: "Makes a picture.",
      run: async (context, call) => {
        await make(context, call.message, call.args);
        return null;
      },
    },
    again: {
      usage: "/again", help: "Makes another picture from the last prompt here, with a new seed.",
      run: async (context, call) => {
        const made = last.get(lastKey(context, call.message.channelId));
        if (!made) return "Ask me for a picture first.";
        await make(context, call.message, made.prompt, made);
        return null;
      },
    },
    upscale: {
      usage: "/upscale [upscaler] (with a picture attached)",
      help: "Makes the attached picture, or my last one here, four times larger. Name an upscaler to pick one: photos, anime, lanczos, nearest, scale2x.",
      run: (context, call) => upscale(context, call.message, call.args.trim()),
    },
  },
  async mention(context, message, text) {
    await make(context, message, text);
    return null;
  },
  start(context) {
    const configured = Array.isArray(context.bot.config.channels) && context.bot.config.channels.length > 0;
    if (!configured) return;
    let stopped = false;
    const stop = context.onEvent("chat", async (event) => {
      if (event.table !== "chat_messages" || event.change !== "insert") return;
      for (const id of event.ids) {
        if (stopped) return;
        const [row] = await context.read("chat", "chat_messages", { id }).catch(() => []);
        if (!row || row.kind !== "message" || row.deleted === true || row.action === true) continue;
        const author = Number(row.author_id);
        const channelId = Number(row.channel_id);
        const body = String(row.body ?? "");
        if (author === context.bot.id || context.member(author).bot || !context.inChannel(channelId)) continue;
        if (Date.now() - Date.parse(String(row.created_at)) > 60_000) continue;
        // Mentions and commands come through `mention` and `commands`.
        if (body.includes(`<@${context.bot.id}>`) || body.trimStart().startsWith("/")) continue;
        const message: BotMessage = {
          id, channelId, threadId: row.thread_id === null ? null : Number(row.thread_id), authorId: author, body, createdAt: String(row.created_at),
        };
        await make(context, message, body);
      }
    });
    return () => {
      stopped = true;
      stop();
    };
  },
};
