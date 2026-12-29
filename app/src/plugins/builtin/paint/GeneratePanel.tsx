// Image generation in a paint project (docs/ai.md), while that kind of AI is on: a new picture, or a change to the
// picture inside the mask or selection. Each result can go in as a new layer above the one in use.
import { For, Show, createEffect, createResource, createSignal, onCleanup } from "solid-js";
import { createStore } from "solid-js/store";
import { readJson, writeJson } from "../../../core/storage";
import { Icon } from "../../../theme/icons";
import { autoGrow } from "../../../ui/autoGrow";
import Select from "../../../ui/Select";
import { Checkbox } from "../../../ui/Checkbox";
import { ProgressBar } from "../../../ui/UploadList";
import type { ImageProgress } from "../../../core/imageGen";
import type { ChannelContext } from "../../types";
import { NumberField, Section } from "../design/fields";
import { familySide, generationSize } from "../../../core/imageSizes";
import { resample, resamplers } from "./resample";
import { generatingKey, maskBounds, maskUrl, placedResult, regionUrl, shareKey, sharedStep, workRegion } from "./generate";
import { loadImage } from "../canvas/loadImage";
import { ownSampling, progressOfJobs, progressText, stageText } from "../generate/sampling";
import { makeCanvas, type PaintDoc, type Region } from "./raster";
import { promptStyleOf } from "../../../core/promptStyles";
import { earlierPrompts } from "../generate/promptHistory";
import { clearBackdrop, transparentPlan } from "./transparent";
import LoraList from "../generate/LoraList";
import { SourceButtons, sourceLayer } from "./PictureSource";
import { PromptButtons, PromptStyleHint, type PromptTarget } from "../generate/PromptTools";
import PhotoSearch, { PhotoOption, photoName } from "../../../ui/PhotoSearch";
import { photoBox, type PhotoFit } from "../../../ui/photoFit";
import { mergeCredits, type Credit } from "../../../core/credits";
import { photoCredit } from "../../../core/photoCredit";
import type { FoundPicture } from "../../../core/userServer";

// Tells the others which picture is being generated or upscaled in, and how far it is, so their canvas shows it.
export function shareBusy(ctx: { presence: { set(state: Record<string, number> | null): void } }, file: () => number | null, share: () => number | null) {
  let was = false;
  createEffect(() => {
    const id = file();
    if (id === null && !was) return;
    was = id !== null;
    ctx.presence.set(id === null ? null : { [generatingKey]: id, ...(share() === null ? {} : { [shareKey]: share()! }) });
  });
  onCleanup(() => { if (was) ctx.presence.set(null); });
}

export interface GenerationHooks {
  // Where the model may change the picture: the painted mask, else the selection; null for all of it.
  mask(): HTMLCanvasElement | null;
  // The picture as it shows, background included.
  picture(): HTMLCanvasElement;
  place(pixels: HTMLCanvasElement, name: string, credits: Credit[]): Promise<void>;
  // Several pictures as layers in a new group on top, the first at the bottom.
  placeGroup(name: string, layers: { name: string; pixels: HTMLCanvasElement }[], credits: Credit[]): Promise<void>;
  // What the picture, or the layer in use, is made with.
  credits(of: "picture" | "layer"): Credit[];
  clearMask(): void;
  name(): string;
  // A new project next to this one, opened.
  newPicture(pixels: HTMLCanvasElement, name: string, credits: Credit[]): Promise<void>;
  // The layer being painted on, and replacing its pixels as one step to undo; null when it's locked or there is none.
  layer(): { name: string; pixels: HTMLCanvasElement } | null;
  replaceLayer(pixels: HTMLCanvasElement, label: string, icon: string): Promise<void>;
}

type Mode = "new" | "change";
interface GenerateSettings {
  prompt: string;
  negative: string;
  model: string;
  loras: { model: string; weight: number }[];
  mode: Mode;
  // What Change starts from, while no file is picked.
  from: "picture" | "layer";
  strength: number;
  // 0: the model's own.
  steps: number;
  cfg: number;
  seed: number | null;
  count: number;
  // All in one job (faster when they fit on the graphics card), else one job after another.
  batch: boolean;
  // A clear background, for new pictures (transparent.ts).
  transparent: boolean;
  upscaler: string;
  upscale: number;
}

const storageKey = "paint.generate";
const jobsAtOnce = 2;
const defaults: GenerateSettings = { prompt: "", negative: "", model: "", loras: [], mode: "new", from: "picture", strength: 0.6, steps: 0, cfg: 0, seed: null, count: 1, batch: false, transparent: false, upscaler: "", upscale: 2 };
const [settings, setSettings] = createStore<GenerateSettings>({ ...defaults, ...readJson<Partial<GenerateSettings>>(storageKey, {}) });
let saveTimer: ReturnType<typeof setTimeout> | undefined;
const saveSoon = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeJson(storageKey, JSON.parse(JSON.stringify(settings))), 400);
};
const set = <K extends keyof GenerateSettings>(key: K, value: GenerateSettings[K]) => {
  setSettings(key, value);
  saveSoon();
};

const modes = [
  { value: "new" as const, label: "New picture" },
  { value: "change" as const, label: "Change the picture" },
];

interface Result { url: string; region: Region; mask: HTMLCanvasElement | null; prompt: string; credits: Credit[] }

// Paint's largest side (data.ts).
const largestPicture = 8192;
const upscales = [{ value: 2, label: "2 times larger" }, { value: 4, label: "4 times larger" }];

export function GenerateSection(props: { ctx: ChannelContext; doc: PaintDoc; generation: GenerationHooks; canEdit: boolean; fail(e: unknown): void }) {
  const ai = () => props.ctx.ai!;
  const [models, { refetch }] = createResource(() => ai().imageModels().catch((e) => {
    props.fail(e);
    return [];
  }));
  const checkpoints = () => (models() ?? []).filter((m) => m.kind === "checkpoint");
  const chosen = () => checkpoints().find((m) => m.id === settings.model) ?? checkpoints()[0];
  const family = () => chosen()?.family ?? null;
  const promptTarget: PromptTarget = {
    get style() {
      return promptStyleOf(family(), chosen()?.baseModel, chosen()?.id);
    },
    get model() {
      return chosen()?.id ?? "the image model";
    },
    get prompt() {
      return settings.prompt;
    },
    get negative() {
      return settings.negative;
    },
    use: (prompt, negative) => {
      set("prompt", prompt);
      set("negative", negative);
    },
    fail: (e) => props.fail(e),
  };
  const loraInfo = (id: string) => (models() ?? []).find((m) => m.id === id && m.kind === "lora");
  const own = () => ownSampling(chosen(), settings.loras.map((l) => loraInfo(l.model)));
  // The newest result, made small, becomes the LoRA's picture.
  const [picturing, setPicturing] = createSignal<string | null>(null);
  const pictureFromResult = async (model: string) => {
    const result = results()[0];
    if (!result) return;
    setPicturing(model);
    try {
      await ai().setPicture(model, await thumbnailOf(result.url));
      await refetch();
    } catch (e) {
      props.fail(e);
    } finally {
      setPicturing(null);
    }
  };
  const [running, setRunning] = createSignal<AbortController | null>(null);
  const [progress, setProgress] = createSignal<ImageProgress | null>(null);
  shareBusy(props.ctx, () => (running() ? props.doc.file.id : null), () => sharedStep(progress()));
  const [results, setResults] = createSignal<Result[]>([]);

  const addWords = (words: string) => set("prompt", settings.prompt.trim() ? `${settings.prompt.trim()}, ${words}` : words);

  // A file to change instead, kept while the panel is open.
  const [file, setFile] = createSignal<{ pixels: HTMLCanvasElement; name: string } | null>(null);
  const sourceName = () => file()?.name ?? (settings.from === "layer" ? props.generation.layer()?.name ?? "no painted, unlocked layer" : "the picture");
  // The pixels to change, as large as the picture, and where a file's lie in it.
  const sourcePixels = (): { pixels: HTMLCanvasElement; box: Region | null } => {
    const picked = file();
    if (!picked) return { pixels: settings.from === "layer" ? sourceLayer(props.generation).pixels : props.generation.picture(), box: null };
    const { w, h } = props.doc;
    const at = photoBox("contain", w, h, picked.pixels.width, picked.pixels.height);
    const pixels = makeCanvas(w, h);
    const c = pixels.getContext("2d")!;
    c.imageSmoothingQuality = "high";
    c.drawImage(picked.pixels, at.x, at.y, at.w, at.h);
    return { pixels, box: at };
  };

  const generate = async () => {
    const current = running();
    if (current) return current.abort();
    const model = chosen();
    if (!model) return props.fail(new Error("No image model is offered. Download one on an AI Node (Settings, AI)."));
    if (!settings.prompt.trim()) return props.fail(new Error("Say what the picture should show."));
    const doc = props.doc;
    const mask = props.generation.mask();
    const bounds = mask ? maskBounds(mask) : null;
    if (mask && !bounds) return props.fail(new Error("The mask is empty."));
    const changing = settings.mode === "change";
    let source: ReturnType<typeof sourcePixels> | null = null;
    try {
      if (changing) source = sourcePixels();
    } catch (e) {
      return props.fail(e);
    }
    const region = bounds ? (changing ? workRegion(bounds, doc.w, doc.h) : bounds) : source?.box ?? { x: 0, y: 0, w: doc.w, h: doc.h };
    const size = generationSize(region.w, region.h, familySide(family()));
    const stop = new AbortController();
    setRunning(stop);
    const clear = settings.transparent && !changing;
    try {
      const request = {
        prompt: clear ? transparentPlan(settings.prompt.trim(), family()).prompt : settings.prompt.trim(),
        negativePrompt: settings.negative.trim() || undefined,
        width: size.width,
        height: size.height,
        steps: settings.steps || (own().fromLora ? own().steps : undefined),
        cfgScale: settings.cfg || (own().fromLora ? own().cfg : undefined),
        loras: settings.loras.filter((l) => loraInfo(l.model)?.family === family()),
        ...(source ? {
          // Clear parts of a layer or file are white to the model.
          image: regionUrl(source.pixels, region, size, file() || settings.from === "layer" ? "#ffffff" : undefined),
          mask: mask ? maskUrl(mask, region, size) : undefined,
          strength: settings.strength,
        } : {}),
      };
      const prompt = settings.prompt.trim();
      const changed = file();
      const credits = mergeCredits([{ made: `Made with ${model.id}` }], !changing ? [] : changed ? [{ title: changed.name }] : props.generation.credits(settings.from));
      earlierPrompts.add({ prompt, negative: settings.negative.trim(), model: model.id });
      const add = async (images: string[], first: boolean) => {
        const clean = clear ? await Promise.all(images.map(async (url) => {
          const image = await loadImage(url);
          const canvas = makeCanvas(image.width, image.height);
          canvas.getContext("2d")!.drawImage(image, 0, 0);
          return (await clearBackdrop(canvas, false)).toDataURL("image/png");
        })) : images;
        const made = clean.map((url) => ({ url, region, mask, prompt, credits }));
        setResults((list) => [...made, ...list].slice(0, 12));
        if (first && made[0]) await place(made[0]);
      };
      // A few jobs at once, so several graphics cards or AI Nodes share them. A set seed goes up by one each time, as it
      // does in one job.
      const { batch, count, seed: from } = settings;
      const jobs = batch ? 1 : count;
      const shares = Array<number>(jobs).fill(0);
      let [next, placed] = [0, false];
      const work = async () => {
        for (let i = next++; i < jobs && !stop.signal.aborted; i = next++) {
          const images = await ai().image({ model: model.id }, { ...request, count: batch ? count : 1, seed: from === null ? undefined : from + i }, stop.signal, (p) => {
            shares[i] = p.share ?? shares[i]!;
            setProgress(progressOfJobs(p, shares));
          });
          shares[i] = 1;
          const first = !placed;
          placed = true;
          await add(images, first);
        }
      };
      const results = await Promise.allSettled(Array.from({ length: Math.min(jobsAtOnce, jobs) }, work));
      const failed = results.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
    } catch (e) {
      if (!stop.signal.aborted) props.fail(e);
    } finally {
      setRunning(null);
      setProgress(null);
    }
  };

  const place = async (result: Result) => {
    const image = await loadImage(result.url);
    const pixels = placedResult(image, result.region, { w: props.doc.w, h: props.doc.h }, result.mask);
    await props.generation.place(pixels, `Generated: ${result.prompt.slice(0, 40)}`, result.credits);
  };

  return (
    <Section title="Generate" actions={
      <button class="icon-button" title="Look for image models again" aria-label="Look for image models again" onClick={() => void refetch()}>
        <Icon name="refresh" size={14} />
      </button>
    }>
      <div class="paint-generate">
        <PromptButtons ctx={props.ctx} target={promptTarget} />
        <textarea class="mw-input mw-box" rows={3} placeholder="What the picture shows" aria-label="Prompt" value={settings.prompt}
          ref={(el) => autoGrow(el, () => settings.prompt)} onInput={(e) => set("prompt", e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void generate();
            }
          }} />
        <textarea class="mw-input mw-box" rows={1} placeholder="What it shouldn't show (optional)" aria-label="Negative prompt" value={settings.negative}
          ref={(el) => autoGrow(el, () => settings.negative)} onInput={(e) => set("negative", e.currentTarget.value)} />
        <Show when={checkpoints().length} fallback={
          <p class="paint-hint">{models.loading ? "Looking for image models..." : "No image models yet: download one on an AI Node (Settings, AI)."}</p>
        }>
          <Select label="Model" value={chosen()?.id ?? ""} options={checkpoints().map((m) => ({ value: m.id, label: `${m.id} (${m.baseModel})`, detail: m.sources?.join(", ") }))}
            onChange={(id) => {
              set("model", id);
              set("steps", 0);
              set("cfg", 0);
              if (checkpoints().find((m) => m.id === id)?.edit) set("mode", "change");
            }} />
          <PromptStyleHint target={promptTarget} />
        </Show>
        <LoraList used={settings.loras} onUsed={(loras) => set("loras", loras)} models={models() ?? []} model={chosen()} onWord={addWords}
          onPicture={results().length ? (id) => void pictureFromResult(id) : undefined} picturing={picturing()} />
        <Show when={chosen()?.slowLoras && settings.loras.length}>
          <p class="paint-hint">LoRAs make this FP8 model much slower. A 16-bit (fp16) version of it that fits on the graphics card runs them at full speed.</p>
        </Show>
        <Select label="What to make" value={settings.mode} options={modes} onChange={(mode) => set("mode", mode)} />
        <Show when={settings.mode === "change"}>
          <div class="paint-generate-lora mw-box">
            <span class="paint-generate-lora-name" title={sourceName()}>From: {sourceName()}</span>
            <SourceButtons value={file() ? "file" : settings.from} fail={props.fail} onFile={(pixels, name) => setFile({ pixels, name })}
              onPick={(kind) => {
                setFile(null);
                set("from", kind);
              }} />
          </div>
        </Show>
        <Show when={settings.mode === "change" && !chosen()?.edit}>
          <NumberField label="Strength" title="How much the picture may change (%)" value={settings.strength} min={0.05} max={1} scale={100} decimals={0}
            onCommit={(v) => set("strength", v)} />
        </Show>
        <p class="paint-hint">
          {chosen()?.edit && settings.mode === "new" ? "This model is made to change pictures, but a new picture starts without yours. Pick Change the picture to use it."
            : chosen()?.edit ? "Follows the prompt as an instruction (\"make it night\"), inside the mask, or the selection, or all of it."
            : settings.mode === "change"
            ? "Changes it inside the mask, or the selection, or all of it."
            : "Makes a picture for the mask, or the selection, or the whole canvas."}
        </p>
        <div class="paint-generate-numbers">
          <NumberField label="Steps" title="Sampling steps (empty: the model's own)" value={settings.steps || (own().steps ?? null)} min={1} max={150}
            decimals={0} placeholder="Model's" onCommit={(v) => set("steps", v)} onClear={() => set("steps", 0)}
            button={{ label: "The model's steps", icon: "undo", disabled: !settings.steps, onClick: () => set("steps", 0) }} />
          <NumberField label="CFG" title="How closely it follows the prompt (empty: the model's own)" value={settings.cfg || (own().cfg ?? null)} min={1}
            max={30} decimals={1} step={0.5} placeholder="Model's" onCommit={(v) => set("cfg", v)} onClear={() => set("cfg", 0)}
            button={{ label: "The model's CFG", icon: "undo", disabled: !settings.cfg, onClick: () => set("cfg", 0) }} />
          <NumberField label="Seed" title="The same seed and settings make the same picture (empty: a new one each time)" value={settings.seed} min={0}
            max={2 ** 31 - 1} decimals={0} placeholder="Random" onCommit={(v) => set("seed", v)} onClear={() => set("seed", null)}
            button={{ label: "A new seed each time", icon: "shuffle", disabled: settings.seed === null, onClick: () => set("seed", null) }} />
          <NumberField label="Count" title="Pictures to make" value={settings.count} min={1} max={8} decimals={0} onCommit={(v) => set("count", v)}
            button={settings.batch
              ? { label: "Made together, faster when the graphics card has room for them all: click to make them one after another", icon: "view-grid", pressed: true, onClick: () => set("batch", false) }
              : { label: "Made one after another: click to make them together, faster when the graphics card has room for them all", icon: "view-list", onClick: () => set("batch", true) }} />
        </div>
        <Show when={own().fromLora}>
          <p class="paint-hint">
            {settings.steps || settings.cfg ? `A LoRA in use is made for ${own().steps} steps and CFG ${own().cfg}; you set your own.` : "Steps and CFG are lowered for the LoRA that speeds the model up."}
          </p>
        </Show>
        <Show when={settings.mode === "new"}>
          <Checkbox label="Clear background" checked={settings.transparent} onChange={(on) => set("transparent", on)} />
        </Show>
        <button class="mw-button primary mw-box paint-generate-run" classList={{ on: !!running() }} disabled={!props.canEdit || !checkpoints().length}
          title={running() ? "Stop" : "Generate (Ctrl+Enter in the prompt)"} onClick={() => void generate()}>
          <Show when={running()} fallback={<Icon name="ai-generate" size={15} />}><span class="mw-spinner" /></Show>
          {running() ? `Stop${progressText(progress())}` : settings.mode === "change" ? "Change" : "Generate"}
        </button>
        <Show when={running() && progress()}>
          {(p) => <>
            <ProgressBar value={p().share ?? 0} label={`Generating: ${stageText(p())}`} />
            <p class="paint-hint">{stageText(p())}</p>
          </>}
        </Show>
        <Show when={results().length}>
          <div class="paint-generate-results">
            <For each={results()}>
              {(result) => (
                <button class="paint-generate-result mw-box" title={`Add as a new layer: ${result.prompt}`} disabled={!props.canEdit}
                  onClick={() => void place(result).catch(props.fail)}>
                  <img src={result.url} alt={result.prompt} />
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    </Section>
  );
}

// Makes a larger copy of the picture as a new picture: with an AI Node's upscaler while image AI is on, or by plain
// resizing on this device.
export function UpscaleSection(props: { ctx: ChannelContext; doc: PaintDoc; generation: GenerationHooks; canEdit: boolean; fail(e: unknown): void }) {
  const aiOn = () => !!props.ctx.ai?.on("image");
  const ai = () => props.ctx.ai!;
  const [models] = createResource(aiOn, () => ai().imageModels().catch(() => []));
  const upscalerList = () => (aiOn() ? models() ?? [] : []).filter((m) => m.kind === "upscaler");
  // AI upscalers first when there are any, then resizing without AI.
  const upscalerOptions = () => [
    ...upscalerList().map((m) => ({ value: m.id, label: m.name ?? m.id, detail: m.sources?.join(", ") || "AI" })),
    ...resamplers.map((r) => ({ value: r.value as string, label: r.label })),
  ];
  const upscaler = () => upscalerOptions().find((o) => o.value === settings.upscaler)?.value ?? upscalerOptions()[0]!.value;
  const [upscaling, setUpscaling] = createSignal<AbortController | null>(null);
  const [progress, setProgress] = createSignal<ImageProgress | null>(null);
  shareBusy(props.ctx, () => (upscaling() ? props.doc.file.id : null), () => sharedStep(progress()));
  const upscale = async () => {
    const current = upscaling();
    if (current) return current.abort();
    const how = upscaler();
    const scale = settings.upscale;
    const doc = props.doc;
    if (doc.w * scale > largestPicture || doc.h * scale > largestPicture)
      return props.fail(new Error(`That would be larger than ${largestPicture} pixels on a side.`));
    const stop = new AbortController();
    setUpscaling(stop);
    try {
      const plain = resamplers.find((r) => r.value === how);
      let out: HTMLCanvasElement;
      if (plain) {
        // A frame first, so the spinner shows before the main thread is busy.
        await new Promise(requestAnimationFrame);
        out = resample(props.generation.picture(), doc.w * scale, doc.h * scale, plain.value);
      } else {
        const url = await ai().upscale({ image: props.generation.picture().toDataURL("image/png"), model: how }, stop.signal, setProgress);
        const image = await loadImage(url);
        out = makeCanvas(doc.w * scale, doc.h * scale);
        const c = out.getContext("2d")!;
        c.imageSmoothingQuality = "high";
        c.drawImage(image, 0, 0, out.width, out.height);
      }
      if (stop.signal.aborted) return;
      await props.generation.newPicture(out, `${props.generation.name()} x${scale}`, props.generation.credits("picture"));
    } catch (e) {
      if (!stop.signal.aborted) props.fail(e);
    } finally {
      setUpscaling(null);
      setProgress(null);
    }
  };
  return (
    <Section title="Upscale">
      <div class="paint-generate">
        <Select label="Upscaler" value={upscaler()} options={upscalerOptions()} onChange={(id) => set("upscaler", id)} />
        <Select<number> label="How much larger" value={settings.upscale} options={upscales} onChange={(v) => set("upscale", v)} />
        <button class="mw-button mw-box paint-generate-run" disabled={!props.canEdit} onClick={() => void upscale()}
          title={upscaling() ? "Stop" : "Makes a larger copy of the picture as a new picture"}>
          <Show when={upscaling()} fallback={<Icon name="ai-upscale" size={15} />}><span class="mw-spinner" /></Show>
          {upscaling() ? `Stop${progressText(progress())}` : "Upscale into a new picture"}
        </button>
      </div>
    </Section>
  );
}

// A square JPEG of the middle of a picture, small enough to keep with a model.
async function thumbnailOf(url: string): Promise<string> {
  const image = await loadImage(url);
  const side = 160;
  const crop = Math.min(image.width, image.height);
  const out = makeCanvas(side, side);
  const c = out.getContext("2d")!;
  c.imageSmoothingQuality = "high";
  c.drawImage(image, (image.width - crop) / 2, (image.height - crop) / 2, crop, crop, 0, 0, side, side);
  return out.toDataURL("image/jpeg", 0.85);
}

// A photo from the web (Unsplash), in place of generating one: a new layer fitted to the picture, or a new picture.
type PhotoTarget = "layer" | "picture";
const photoTargetKey = "paint.findPhoto.target";
const photoTargets = [{ value: "layer" as const, label: "New layer" }, { value: "picture" as const, label: "New picture" }];

export function FindPictureSection(props: { ctx: ChannelContext; doc: PaintDoc; generation: GenerationHooks; canEdit: boolean; fail(e: unknown): void }) {
  const [target, setTarget] = createSignal<PhotoTarget>(readJson<PhotoTarget>(photoTargetKey, "layer"));
  const place = async (file: File, picture: FoundPicture, fit: PhotoFit) => {
    const url = URL.createObjectURL(file);
    try {
      const image = await loadImage(url);
      if (target() === "picture") {
        const pixels = makeCanvas(image.naturalWidth, image.naturalHeight);
        pixels.getContext("2d")!.drawImage(image, 0, 0);
        await props.generation.newPicture(pixels, photoName(picture), [photoCredit(picture)]);
        return;
      }
      const box = photoBox(fit, props.doc.w, props.doc.h, image.naturalWidth, image.naturalHeight);
      const pixels = makeCanvas(props.doc.w, props.doc.h);
      pixels.getContext("2d")!.drawImage(image, box.x, box.y, box.w, box.h);
      await props.generation.place(pixels, photoName(picture), [photoCredit(picture)]);
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  return (
    <Section title="Find a photo">
      <PhotoSearch pictures={props.ctx.pictures!} onPick={place} fitKey={target() === "layer" ? "paint.findPhoto.fit" : undefined}
        disabled={!props.canEdit} fail={props.fail}
        options={<PhotoOption label="Add as">
          <Select class="mw-photo-option-value" label="Add as" value={target()} options={photoTargets} onChange={(v) => {
            setTarget(v);
            writeJson(photoTargetKey, v);
          }} />
        </PhotoOption>} />
    </Section>
  );
}
