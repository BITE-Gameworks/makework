// Videos with sound from a video model (docs/ai.md, Video models), while image AI is on: from text,
// from or to frames of the project, with reference pictures, or carrying on an earlier video.
import { For, Show, createEffect, createResource, createSignal, on, onCleanup } from "solid-js";
import { createStore } from "solid-js/store";
import { readJson, writeJson } from "../../../core/storage";
import type { ImageLora } from "../../../core/imageGen";
import { videoQualities, videoSize, type VideoInput, type VideoQuality } from "../../../core/videoSpec";
import { directsVideo, withFrameLine, type VideoMode, type VideoPlan } from "../../../core/videoPrompts";
import { Icon } from "../../../theme/icons";
import { autoGrow } from "../../../ui/autoGrow";
import { saveBlob } from "../../../ui/saveBlob";
import Select from "../../../ui/Select";
import { ProgressBar } from "../../../ui/UploadList";
import VideoPlayer from "../../../ui/VideoPlayer";
import type { ChannelContext } from "../../types";
import { NumberField, Section } from "../design/fields";
import { ownSampling, progressText, stageText } from "./sampling";
import LoraList from "./LoraList";
import { readPicture } from "../canvas/loadImage";
import { FileButton } from "./FileButton";
import PromptForge from "./PromptForge";
import { earlierVideoPrompts, savedVideoPrompts } from "./promptHistory";
import { PromptLists } from "./PromptTools";
import { makeCanvas } from "../canvas/makeCanvas";
import { dropTake, makeTake, making, takeOf, takes, type Take } from "./videoTakes";

const shapes = [
  { value: "project", label: "The project's shape" }, { value: "16:9", label: "Wide (16:9)" }, { value: "9:16", label: "Tall (9:16)" }, { value: "1:1", label: "Square (1:1)" },
  { value: "4:3", label: "4:3" }, { value: "3:4", label: "3:4" }, { value: "21:9", label: "Cinema (21:9)" },
] as const;
type Shape = (typeof shapes)[number]["value"];

interface Settings {
  prompt: string; negative: string; model: string; mode: VideoMode; shape: Shape; quality: VideoQuality;
  // 0: the model's own.
  seconds: number; steps: number;
  seed: number | null;
  loras: ImageLora[];
}
const storageKey = "generate.video";
const defaults: Settings = { prompt: "", negative: "", model: "", mode: "text", shape: "project", quality: "480p", seconds: 0, steps: 0, seed: null, loras: [] };
const [settings, setSettings] = createStore<Settings>({ ...defaults, ...readJson<Partial<Settings>>(storageKey, {}) });
let saveTimer: ReturnType<typeof setTimeout> | undefined;
const set = <K extends keyof Settings>(key: K, value: Settings[K]) => {
  setSettings(key, value);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeJson(storageKey, JSON.parse(JSON.stringify(settings))), 400);
};

const modes: { value: VideoMode; label: string; needs: VideoInput[] | "continues" }[] = [
  { value: "text", label: "From text", needs: [] },
  { value: "first", label: "From a first frame", needs: ["first"] },
  { value: "both", label: "Between two frames", needs: ["first", "last"] },
  { value: "last", label: "Up to a last frame", needs: ["last"] },
  { value: "references", label: "With reference pictures", needs: ["references"] },
  { value: "continue", label: "Carry on a video", needs: "continues" },
];

interface Frame { url: string; name: string; canvas: HTMLCanvasElement }
const referenceSide = 1024;
const mostContinuedSeconds = 60;

// The middle of a picture at a size, filled whole.
function fitted(source: HTMLCanvasElement, width: number, height: number, type = "image/png"): string {
  const out = makeCanvas(width, height);
  const c = out.getContext("2d")!;
  c.fillStyle = "#ffffff";
  c.fillRect(0, 0, width, height);
  c.imageSmoothingQuality = "high";
  const scale = Math.max(width / source.width, height / source.height);
  const [w, h] = [source.width * scale, source.height * scale];
  c.drawImage(source, (width - w) / 2, (height - h) / 2, w, h);
  return out.toDataURL(type, 0.9);
}
function within(source: HTMLCanvasElement, side: number, type = "image/png"): string {
  const scale = Math.min(1, side / Math.max(source.width, source.height));
  return fitted(source, Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale)), type);
}

// What the project the videos are for gives and takes.
export interface VideoProject {
  size(): { w: number; h: number };
  // The frame it shows now; null when it shows nothing.
  frame(): HTMLCanvasElement | null;
  // Puts a video in the project, after the one it carries on when that is there.
  add(take: Take): Promise<void>;
  // The clip picked in the project, as something to carry on. `id` names it in a take's `continues`.
  picked?(): { id: string; name: string; file(): Promise<File> } | null;
}

export function GenerateVideoSection(props: { ctx: ChannelContext; project: VideoProject; canEdit: boolean; shown: boolean; fail(e: unknown): void }) {
  const ai = () => props.ctx.ai!;
  // Asked for once the tab is opened.
  const [opened, setOpened] = createSignal(false);
  createEffect(() => props.shown && setOpened(true));
  const [models, { refetch }] = createResource(opened, () => ai().video!.models().catch((e) => {
    props.fail(e);
    return [];
  }));
  const [imageModels, { refetch: refetchLoras }] = createResource(opened, () => ai().imageModels().catch(() => []));
  const chosen = () => (models() ?? []).find((m) => m.id === settings.model) ?? models()?.[0];
  const spec = () => chosen()?.video;
  const offeredModes = () => modes.filter((m) => {
    const s = spec();
    return !!s && (m.needs === "continues" ? s.continues : m.needs.every((n) => s.inputs.includes(n)));
  });
  const mode = () => offeredModes().find((m) => m.value === settings.mode)?.value ?? offeredModes().at(spec()?.inputs.includes("references") ? -1 : 0)?.value ?? "text";
  const usesFirst = () => mode() === "first" || mode() === "both";
  const usesLast = () => mode() === "last" || mode() === "both";

  const [first, setFirst] = createSignal<Frame | null>(null);
  const [last, setLast] = createSignal<Frame | null>(null);
  const [references, setReferences] = createSignal<Frame[]>([]);
  const [source, setSource] = createSignal<Take | null>(null);
  createEffect(on(source, (now) => onCleanup(() => {
    if (now && !takes().includes(now)) URL.revokeObjectURL(now.url);
  })));

  const seconds = () => Math.min(spec()?.mostSeconds ?? 15, settings.seconds || (spec()?.seconds ?? 5));
  const size = () => {
    const step = spec()?.sizeStep ?? 32;
    const from = mode() === "continue" ? source() : null;
    const [w, h] = from ? [from.width, from.height] : settings.shape === "project" ? [props.project.size().w, props.project.size().h] : settings.shape.split(":").map(Number);
    return videoSize(w!, h!, settings.quality, step);
  };
  const plan = (): VideoPlan => ({ mode: mode(), seconds: seconds(), references: references().length });
  const directed = () => directsVideo(chosen()?.family ?? null);
  const loraInfo = (id: string) => (imageModels() ?? []).find((m) => m.id === id && m.kind === "lora");
  const usedLoras = () => settings.loras.filter((l) => loraInfo(l.model)?.family === chosen()?.family);
  const own = () => ownSampling(chosen(), usedLoras().map((l) => loraInfo(l.model)));
  const [forging, setForging] = createSignal(false);

  const pictures = () => [
    ...(usesFirst() && first() ? [{ url: within(first()!.canvas, 768, "image/jpeg"), label: "the first frame" }] : []),
    ...(usesLast() && last() ? [{ url: within(last()!.canvas, 768, "image/jpeg"), label: "the last frame" }] : []),
    ...(mode() === "references" ? references().map((r, i) => ({ url: within(r.canvas, 768, "image/jpeg"), label: `<Picture ${i + 1}>` })) : []),
  ];

  const missing = () => !settings.prompt.trim() ? "Write what the video shows first."
    : usesFirst() && !first() ? "Pick the first frame."
    : usesLast() && !last() ? "Pick the last frame."
    : mode() === "references" && !references().length ? "Pick a reference picture."
    : mode() === "continue" && !source() ? "Pick the video to carry on." : null;

  const generate = async () => {
    const current = making();
    if (current) return current.stop.abort();
    const model = chosen();
    if (!model) return;
    if (missing()) return props.fail(new Error(missing()!));
    const from = mode() === "continue" ? source()! : null;
    if (from && from.seconds + seconds() > mostContinuedSeconds) return props.fail(new Error(`The whole video can be ${mostContinuedSeconds} seconds at most.`));
    const { width, height } = size();
    const prompt = settings.prompt.trim();
    earlierVideoPrompts.add({ prompt, negative: "", model: model.id });
    try {
      const made = await makeTake(ai().video!, {
        model: model.id, prompt: directed() ? withFrameLine(prompt, plan()) : prompt, width, height, seconds: seconds(), seed: settings.seed ?? undefined,
        steps: model.video.fixedSteps ? undefined : settings.steps || (own().fromLora ? own().steps : undefined),
        cfgScale: own().fromLora ? own().cfg : undefined,
        loras: usedLoras().map((l) => ({ ...l })),
        first: usesFirst() ? fitted(first()!.canvas, width, height) : undefined,
        last: usesLast() ? fitted(last()!.canvas, width, height) : undefined,
        references: mode() === "references" ? references().map((r) => within(r.canvas, referenceSide)) : undefined,
        video: from?.blob,
      }, from ? { id: from.id, seconds: from.seconds } : undefined);
      // The next part goes on from this one.
      if (made && from && source() === from) setSource(made);
    } catch (e) {
      props.fail(e);
    }
  };

  const carryOn = (take: Take) => {
    if (!offeredModes().some((m) => m.value === "continue")) return props.fail(new Error("The model picked can't carry on a video. Pick one that can."));
    setSource(take);
    set("mode", "continue");
    set("prompt", "");
    setForging(true);
  };
  const pickSource = async (file: File, id?: string) => {
    try {
      const take = { ...(await takeOf(file, { prompt: "", model: "" })), ...(id ? { id } : {}) };
      if (take.seconds > mostContinuedSeconds) {
        URL.revokeObjectURL(take.url);
        throw new Error(`Pick a video of at most ${mostContinuedSeconds} seconds.`);
      }
      setSource(take);
    } catch (e) {
      props.fail(e);
    }
  };

  const [adding, setAdding] = createSignal<string | null>(null);
  const add = async (take: Take) => {
    setAdding(take.id);
    try {
      await props.project.add(take);
    } catch (e) {
      props.fail(e);
    } finally {
      setAdding(null);
    }
  };

  const [now, setNow] = createSignal(Date.now());
  createEffect(() => {
    if (!making() || !props.shown) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => clearInterval(timer));
  });
  const elapsed = () => {
    const passed = Math.max(0, Math.round((now() - (making()?.since ?? now())) / 1000));
    return `${Math.floor(passed / 60)}:${String(passed % 60).padStart(2, "0")}`;
  };

  return (
    <Section title="Generate video" actions={
      <button class="icon-button" title="Look for video models again" aria-label="Look for video models again" onClick={() => {
        void refetch();
        void refetchLoras();
      }}><Icon name="refresh" size={14} /></button>
    }>
      <div class="paint-generate">
        <Show when={chosen()} fallback={
          <p class="paint-hint">{models.loading ? "Looking for video models..." : "No video models yet: download one on an AI Node (Settings, AI), under Video models."}</p>
        }>
          {(model) => <>
            <Select label="Video model" value={model().id} options={models()!.map((m) => ({ value: m.id, label: `${m.id} (${m.baseModel})`, detail: m.sources?.join(", ") }))}
              onChange={(id) => {
                set("model", id);
                set("steps", 0);
              }} />
            <Show when={spec()?.terms}>
              {(terms) => <p class="paint-hint"><strong>{model().baseModel}:</strong> {terms().text} <a href={terms().url} target="_blank" rel="noreferrer">License</a></p>}
            </Show>
            <Select label="What to make" value={mode()} options={offeredModes().map(({ value, label }) => ({ value, label }))} onChange={(next) => set("mode", next)} />
            <Show when={usesFirst()}><FrameField label="First frame" frame={first()} onFrame={setFirst} project={props.project} fail={props.fail} /></Show>
            <Show when={usesLast()}><FrameField label="Last frame" frame={last()} onFrame={setLast} project={props.project} fail={props.fail} /></Show>
            <Show when={mode() === "references"}>
              <For each={references()}>
                {(r, i) => <FrameField label={`Picture ${i() + 1}`} frame={r} project={props.project} fail={props.fail}
                  onFrame={(next) => setReferences((list) => (next ? list.map((x) => (x === r ? next : x)) : list.filter((x) => x !== r)))} />}
              </For>
              <Show when={references().length < (spec()?.mostReferences ?? 0)}>
                <FrameField label={`Picture ${references().length + 1}`} frame={null} onFrame={(next) => next && setReferences((list) => [...list, next])} project={props.project} fail={props.fail} />
              </Show>
            </Show>
            <Show when={mode() === "continue"}>
              <div class="paint-generate-lora mw-box">
                <Show when={source()} fallback={<span class="paint-generate-lora-name">Video to carry on</span>}>
                  {(take) => <>
                    <video class="paint-video-source" src={take().url} muted preload="metadata" />
                    <span class="paint-generate-lora-name">{take().seconds.toFixed(1)} s, {take().width}x{take().height}</span>
                  </>}
                </Show>
                <Show when={takes()[0] && source() !== takes()[0]}>
                  <button class="mw-button mw-box" onClick={() => setSource(takes()[0]!)}>Newest</button>
                </Show>
                <Show when={props.project.picked?.()}>
                  {(clip) => <button class="mw-button mw-box" title={`Carry on ${clip().name}`}
                    onClick={() => void clip().file().then((file) => pickSource(file, clip().id)).catch(props.fail)}>Clip</button>}
                </Show>
                <FileButton accept="video/*" label="Pick a video file" onFile={(file) => void pickSource(file)} />
              </div>
              <p class="paint-hint">Its last second is seen by the model, so motion and sound go on. The prompt is for the new part only.</p>
            </Show>
            <PromptLists earlier={earlierVideoPrompts} saved={savedVideoPrompts}
              target={{ prompt: settings.prompt, negative: "", model: model().id, use: (prompt) => set("prompt", prompt) }}>
              <Show when={directed()}>
                <button class="mw-button mw-box" aria-expanded={forging()} title="Write or review the prompt as the director's notes this model wants" onClick={() => setForging(!forging())}>
                  <Icon name="ai-generate" size={14} /> Prompt Forge
                </button>
              </Show>
            </PromptLists>
            <Show when={forging() && directed()}>
              <PromptForge ctx={props.ctx} plan={plan()} prompt={settings.prompt} use={(prompt) => set("prompt", prompt)} pictures={pictures} fail={props.fail}
                before={mode() === "continue" ? source()?.prompt || undefined : undefined} />
            </Show>
            <textarea class="mw-input mw-box" rows={4} aria-label="Video prompt" value={settings.prompt}
              placeholder={mode() === "continue" ? "What happens next, with what is heard" : "What happens in the video, with what is heard"}
              ref={(el) => autoGrow(el, () => settings.prompt)} onInput={(e) => set("prompt", e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || making()) return;
                e.preventDefault();
                void generate();
              }} />
            <LoraList used={settings.loras} onUsed={(loras) => set("loras", loras)} models={imageModels() ?? []} model={model()} ownOnly
              onWord={(word) => set("prompt", settings.prompt.trim() ? `${settings.prompt.trim()} ${word}` : word)} />
            <Show when={mode() !== "continue"}>
              <Select<Shape> label="Shape" value={settings.shape} options={[...shapes]} onChange={(shape) => set("shape", shape)} />
            </Show>
            <Select<VideoQuality> label="Size" value={settings.quality} options={videoQualities.map(({ value, label }) => ({ value, label }))} onChange={(quality) => set("quality", quality)} />
            <div class="paint-generate-numbers">
              <NumberField label="Seconds" title={mode() === "continue" ? "How much to add" : "How long the video is"} value={seconds()} min={1} max={model().video.mostSeconds} decimals={1}
                onCommit={(v) => set("seconds", v)} />
              <Show when={!model().video.fixedSteps}>
                <NumberField label="Steps" title="Sampling steps (empty: the model's own)" value={settings.steps || (own().steps ?? null)} min={1} max={100} decimals={0} placeholder="Model's"
                  onCommit={(v) => set("steps", v)} onClear={() => set("steps", 0)}
                  button={{ label: "The model's steps", icon: "undo", disabled: !settings.steps, onClick: () => set("steps", 0) }} />
              </Show>
              <NumberField label="Seed" title="The same seed and settings make the same video (empty: a new one each time)" value={settings.seed} min={0} max={2 ** 31 - 1} decimals={0} placeholder="Random"
                onCommit={(v) => set("seed", v)} onClear={() => set("seed", null)}
                button={{ label: "A new seed each time", icon: "shuffle", disabled: settings.seed === null, onClick: () => set("seed", null) }} />
            </div>
            <p class="paint-hint">{size().width} by {size().height} at {model().video.fps} frames a second{model().video.sound ? ", with sound" : ""}. Longer and larger videos take much longer: try a draft first.</p>
          </>}
        </Show>
        <Show when={chosen() || making()}>
          <button class="mw-button primary mw-box paint-generate-run" classList={{ on: !!making() }} title={making() ? "Stop" : missing() ?? "Generate (Ctrl+Enter in the prompt)"} onClick={() => void generate()}>
            <Show when={making()} fallback={<Icon name="ai-generate" size={15} />}><span class="mw-spinner" /></Show>
            {making() ? `Stop${progressText(making()!.progress)}` : mode() === "continue" ? "Carry on" : "Generate"}
          </button>
        </Show>
        <Show when={making()}>
          {(m) => {
            const stage = () => (m().progress ? stageText(m().progress!, "video") : "Starting");
            return <>
              <ProgressBar value={m().progress?.share ?? 0} label={`Generating: ${stage()}`} />
              <p class="paint-hint">{stage()}, {elapsed()}. You can leave this channel meanwhile.</p>
            </>;
          }}
        </Show>
        <For each={takes()}>
          {(take) => (
            <div class="paint-video-take mw-box">
              <VideoPlayer src={take.url} width={take.width} height={take.height} />
              <span class="paint-hint" title={take.prompt}>{take.seconds.toFixed(1)} s, {take.width}x{take.height}</span>
              <div class="paint-prompt-buttons">
                <button class="mw-button mw-box" title="Make what happens next, with a prompt of its own" onClick={() => carryOn(take)}><Icon name="play" size={14} /> Continue</button>
                <button class="mw-button mw-box" onClick={() => saveBlob(take.blob, `Generated video.${take.blob.type === "video/webm" ? "webm" : "mp4"}`)}>
                  <Icon name="download" size={14} /> Save
                </button>
                <button class="mw-button mw-box" title="Use its prompt again" onClick={() => set("prompt", take.prompt)}><Icon name="history" size={14} /> Prompt</button>
                <button class="mw-button mw-box" disabled={!props.canEdit || !!adding()} title="Add it to the project as a clip" onClick={() => void add(take)}>
                  <Show when={adding() === take.id} fallback={<Icon name="add" size={14} />}><span class="mw-spinner" /></Show> Add
                </button>
                <button class="icon-button" title="Remove this video" aria-label="Remove this video" onClick={() => {
                  if (source() === take) setSource(null);
                  dropTake(take);
                }}><Icon name="close" size={14} /></button>
              </div>
            </div>
          )}
        </For>
        <Show when={takes().length}>
          <p class="paint-hint">Videos stay here until the app closes: add or save the ones to keep.</p>
        </Show>
      </div>
    </Section>
  );
}

// A picture the video uses: the frame the project shows now, or a file.
function FrameField(props: { label: string; frame: Frame | null; onFrame(frame: Frame | null): void; project: VideoProject; fail(e: unknown): void }) {
  const take = (from: HTMLCanvasElement, name: string) => {
    const canvas = makeCanvas(from.width, from.height);
    canvas.getContext("2d")!.drawImage(from, 0, 0);
    props.onFrame({ canvas, name, url: within(canvas, 160) });
  };
  const takeShown = () => {
    const shown = props.project.frame();
    if (!shown) return props.fail(new Error("The project shows nothing here. Move to a frame with a clip first."));
    take(shown, "the frame shown");
  };
  return (
    <div class="paint-generate-lora mw-box">
      <Show when={props.frame}>{(f) => <span class="paint-lora-picture"><img src={f().url} alt="" /></span>}</Show>
      <span class="paint-generate-lora-name" title={props.frame?.name}>{props.label}{props.frame ? `: ${props.frame.name}` : ""}</span>
      <button class="mw-button mw-box" title="The frame the project shows now" onClick={takeShown}>Frame</button>
      <FileButton accept="image/*" label="Pick a picture file"
        onFile={(file) => void readPicture(file).then((pixels) => take(pixels, file.name)).catch(props.fail)} />
      <Show when={props.frame}>
        <button class="icon-button" title="Take it away" aria-label="Take it away" onClick={() => props.onFrame(null)}><Icon name="close" size={14} /></button>
      </Show>
    </div>
  );
}
