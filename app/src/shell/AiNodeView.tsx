// An AI Node's own page, opened from Settings > AI (docs/ai.md, AI Node): what its computer has, how it runs models
// (as programs or in Docker) and on which cards, llama.cpp, its models, and models to get from Hugging Face, with how
// each would run there; stable-diffusion.cpp and image models from Civitai; audio.cpp and its audio models.
import SearchField from "../ui/SearchField";
import { For, Show, createResource, createSignal, onCleanup, type JSX } from "solid-js";
import OfferedModels from "./OfferedModels";
import { createStore, reconcile } from "solid-js/store";
import AiNodeActivityCard from "./AiNodeActivity";
import CardMemory from "./CardMemory";
import { aiNodeApi, fitLabels, sameServer, type AiNodeAudioModel, type AiNodeCardMode, type AiNodeImageModel, type AiNodeModel, type AiNodePages, type AiNodeProgram, type AiNodeRuntime, type AiNodeSearch, type AiNodeSplitMode,
  type AiNodeStatus, type AiNodeTokenUse, type Fit,  type ImageModelSummary, type ImageSite, type ModelSummary } from "../core/ai/aiNode";
import type { AiSource } from "../core/ai";
import { agentContext, openCodeSettings } from "../core/ai/programSettings";
import { audioKinds } from "../core/audioSpec";
import type { SafeSearch } from "../core/searxng";
import { copyText } from "../core/clipboard";
import { trimEnd } from "../core/text";
import { showToast } from "../core/notices";
import { desktop } from "../core/desktop";
import { userMessage } from "../api/client";
import ConfirmPrompt from "../ui/ConfirmPrompt";
import { ProgressBar } from "../ui/UploadList";
import { Checkbox } from "../ui/Checkbox";
import Select from "../ui/Select";
import { Switch } from "../ui/Switch";
import Collapse from "../ui/Collapse";
import ContainerProblem from "../ui/ContainerProblem";
import Disclosure from "../ui/Disclosure";
import { Icon } from "../theme/icons";

type Api = ReturnType<typeof aiNodeApi>;

const sizeText = (bytes: number) => (bytes < 1024 ** 3 ? `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`);
const pollMs = 1500;

function FitNote(props: { fit: Fit | null }) {
  return <Show when={props.fit}>{(fit) => <span class="ai-fit" classList={{ [fit()]: true }}>{fitLabels[fit()]}</span>}</Show>;
}

function Progress(props: { text: string; done: number; total: number | null; error: string | null; onStop?: () => void }) {
  return (
    <div class="ai-node-progress">
      <span>{props.text}</span>
      <Show when={!props.error} fallback={<span class="warning">{props.error}</span>}>
        <Show when={props.total} fallback={<span class="hint">{props.done ? sizeText(props.done) : ""}</span>}>
          {(total) => <><ProgressBar value={Math.min(1, props.done / total())} label={props.text} /><span class="hint">{sizeText(props.done)} of {sizeText(total())}</span></>}
        </Show>
      </Show>
      <Show when={props.onStop}>
        <button class="mw-button mw-box" onClick={() => props.onStop?.()}>{props.error ? "Dismiss" : "Stop"}</button>
      </Show>
    </div>
  );
}

const kindOf = (m: ModelSummary) =>
  m.embeddings ? "embeddings" : m.pipeline === "image-text-to-text" || m.pipeline === "any-to-any" ? "sees pictures" : null;

// A model in a list (recommended or found): how it would run here, and its quantizations when opened.
// A model's page where it came from, opened in the browser.
function PageLink(props: { href: string; site: string }) {
  return (
    <a class="ai-node-page" href={props.href} target="_blank" rel="noopener noreferrer" title={`Open on ${props.site}`} aria-label={`Open on ${props.site}`}>
      <Icon name="link" size={14} />
    </a>
  );
}

function ModelRow(props: { model: ModelSummary; api: Api; onDownload: () => void }) {
  const [open, setOpen] = createSignal(false);
  const [error, setError] = createSignal("");
  const [choices] = createResource(() => (open() ? props.model.id : null), (repo) => props.api.choices(repo).catch((e) => {
    setError(userMessage(e));
    return null;
  }));
  const download = async (quant: string) => {
    setError("");
    try {
      await props.api.download(props.model.id, quant);
      showToast("Downloading");
      props.onDownload();
    } catch (e) {
      setError(userMessage(e));
    }
  };
  const details = () => [
    kindOf(props.model),
    `${props.model.downloads.toLocaleString()} downloads`,
    props.model.license,
    props.model.gated ? "needs a token with access" : null,
  ].filter(Boolean).join(", ");
  return (
    <div class="ai-node-model mw-box">
      <div class="ai-node-pick">
        <div class="ai-node-pick-text">
          <div class="ai-node-row">
            <button class="ai-node-name" aria-expanded={open()} onClick={() => setOpen(!open())}>{props.model.id}</button>
            <PageLink href={`https://huggingface.co/${props.model.id}`} site="Hugging Face" />
            <Show when={props.model.best} fallback={<span class="hint">No GGUF files found.</span>}>
              {(best) => <><FitNote fit={best().fit} /><span class="hint">{best().quant}, {sizeText(best().size)}</span></>}
            </Show>
          </div>
          <span class="hint">{details()}</span>
        </div>
        <Show when={props.model.best}>
          {(best) => <button class="mw-button mw-box" onClick={() => void download(best().quant)}>Download</button>}
        </Show>
      </div>
      <Show when={open()}>
        <div class="ai-node-choices mw-fade-in">
          <Show when={!choices.loading} fallback={<span class="mw-spinner" aria-label="Reading the model's files" />}>
            <For each={choices()?.choices ?? []}>
              {(choice) => (
                <div class="ai-node-row">
                  <span class="ai-node-quant">{choice.quant}</span>
                  <span class="hint">{sizeText(choice.size)}, {choice.context.toLocaleString()} context</span>
                  <FitNote fit={choice.fit} />
                  <button class="mw-button mw-box ai-node-row-end" disabled={choice.installed} onClick={() => void download(choice.quant)}>
                    {choice.installed ? "Downloaded" : "Download"}
                  </button>
                </div>
              )}
            </For>
          </Show>
        </div>
      </Show>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </div>
  );
}

type Kind = "all" | "chat" | "vision" | "embeddings" | "checkpoint" | "video" | "lora" | "audio";
type Origin = "any" | "huggingface" | "civitai";
// Hugging Face has the language models, Civitai the image models.
const kindChoices: Record<Origin, { value: Kind; label: string }[]> = {
  huggingface: [
    { value: "all", label: "All kinds" },
    { value: "chat", label: "Chat and text" },
    { value: "vision", label: "Sees pictures" },
    { value: "embeddings", label: "Embeddings" },
  ],
  civitai: [
    { value: "all", label: "All kinds" },
    { value: "checkpoint", label: "Image models" },
    { value: "video", label: "Video models" },
    { value: "lora", label: "LoRAs" },
  ],
  any: [
    { value: "all", label: "All kinds" },
    { value: "chat", label: "Chat and text" },
    { value: "vision", label: "Sees pictures" },
    { value: "embeddings", label: "Embeddings" },
    { value: "checkpoint", label: "Image models" },
    { value: "video", label: "Video models" },
    { value: "lora", label: "LoRAs" },
  ],
};
const originLabels: Record<Origin, string> = { any: "Any", huggingface: "Hugging Face", civitai: "Civitai" };
const imageKind = (kind: Kind) => kind === "checkpoint" || kind === "video" || kind === "lora";

const sees = (m: ModelSummary) => m.pipeline === "image-text-to-text" || m.pipeline === "any-to-any" || m.pipeline === "image-to-text";
const ofKind = (kind: Kind) => (m: ModelSummary) =>
  kind === "all" || (kind !== "audio" && !imageKind(kind) && (kind === "embeddings" ? m.embeddings : kind === "vision" ? sees(m) : !m.embeddings));

// What is seldom changed: tokens for the places models come from, kept on the AI Node, and what Civitai may list.
function SearchSettings(props: {
  status: AiNodeStatus; api: Api; act: (work: () => Promise<unknown>) => Promise<void>;
  fromCivitai: boolean; adult: boolean; onAdult: (on: boolean) => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [token, setToken] = createSignal("");
  const [civitaiKey, setCivitaiKey] = createSignal("");
  return (
    <div>
      <Disclosure open={open()} onToggle={() => setOpen(!open())}>Search settings</Disclosure>
      <Collapse open={open()}>
        <div class="ai-node-search-settings">
          <label class="ai-node-field">
            <span>Hugging Face token</span>
            <input class="mw-input mw-box" type="password" autocomplete="off" aria-label="Hugging Face token" value={token()}
              placeholder={props.status.hasHfToken ? "Saved (type to replace)" : "hf_..."}
              onInput={(e) => setToken(e.currentTarget.value)}
              onChange={() => void props.act(async () => {
                await props.api.setHfToken(token());
                setToken("");
                showToast("Saved");
              })} />
          </label>
          <p class="hint">Opens gated models. It is kept on the AI Node, never in the app.</p>
          <Show when={props.status.images}>
            <label class="ai-node-field">
              <span>Civitai key</span>
              <input class="mw-input mw-box" type="password" autocomplete="off" aria-label="Civitai key" value={civitaiKey()}
                placeholder={props.status.hasCivitaiKey ? "Saved (type to replace)" : "From civitai.com, Account settings"}
                onInput={(e) => setCivitaiKey(e.currentTarget.value)}
                onChange={() => void props.act(async () => {
                  await props.api.setCivitaiKey(civitaiKey());
                  setCivitaiKey("");
                  showToast("Saved");
                })} />
            </label>
            <p class="hint">Some image models download only with a key.</p>
          </Show>
          <Show when={props.fromCivitai}>
            <Checkbox label="Adult content" checked={props.adult} onChange={props.onAdult} />
          </Show>
        </div>
      </Collapse>
    </div>
  );
}

// A model audio.cpp runs, to get. They are a fixed list, so searching only narrows it.
function AudioRow(props: { model: AiNodeAudioModel; api: Api; onDownload: () => void }) {
  const [error, setError] = createSignal("");
  const download = async () => {
    setError("");
    try {
      await props.api.downloadAudioModel(props.model.id);
      showToast("Downloading");
      props.onDownload();
    } catch (e) {
      setError(userMessage(e));
    }
  };
  return (
    <div class="ai-node-model mw-box">
      <div class="ai-node-pick">
        <div class="ai-node-pick-text">
          <div class="ai-node-row">
            <strong>{props.model.name}</strong>
            <PageLink href={props.model.page} site="Hugging Face" />
            <FitNote fit={props.model.fit} />
          </div>
          <span class="hint">{props.model.about}</span>
          <span class="hint">{[audioKindLabel(props.model), sizeText(props.model.size), `${sizeText(props.model.memory)} graphics memory`, props.model.license].join(", ")}</span>
        </div>
        <button class="mw-button mw-box" disabled={props.model.installed} onClick={() => void download()}>{props.model.installed ? "Downloaded" : "Download"}</button>
      </div>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </div>
  );
}
const audioKindLabel = (m: AiNodeAudioModel) => audioKinds.find((k) => k.value === m.kind)?.label;

// Models found in one search or recommended, from each place asked.
interface Found { text: ModelSummary[]; images: ImageModelSummary[]; query?: string }

function GetModels(props: { api: Api; status: AiNodeStatus; act: (work: () => Promise<unknown>) => Promise<void>; onDownload: () => void }) {
  const [query, setQuery] = createSignal("");
  const [kind, setKind] = createSignal<Kind>("all");
  const [picked, setOrigin] = createSignal<Origin>("any");
  const [adult, setAdult] = createSignal(false);
  // LoRAs only for this installed image model ("" for any).
  const [forModel, setForModel] = createSignal("");
  const [results, setResults] = createSignal<Found | null>(null);
  const [searching, setSearching] = createSignal(false);
  const [error, setError] = createSignal("");
  // Civitai joins once stable-diffusion.cpp is installed.
  const withImages = () => !!props.status.images;
  const origin = (): Origin => (withImages() ? picked() : "huggingface");
  const asks = () => ({ text: origin() !== "civitai", images: withImages() });
  const sites = (): ImageSite[] => (origin() === "any" ? ["civitai", "huggingface"] : origin() === "civitai" ? ["civitai"] : ["huggingface"]);
  const failed = <T,>(e: unknown): T[] => {
    setError(userMessage(e));
    return [];
  };
  const [recommended] = createResource(() => (asks().text ? true : null), () => props.api.recommended().catch(failed<ModelSummary>));
  const [recommendedImages] = createResource(() => (asks().images ? { adult: adult(), sites: sites() } : null),
    (asked) => props.api.recommendedImages(asked.adult, asked.sites).catch(failed<ImageModelSummary>));
  const origins = () => (["any", "huggingface", "civitai"] as Origin[]).map((value) => ({ value, label: originLabels[value] }));
  const installed = () => new Set((props.status.images ?? []).map((m) => installedKey(m.source)));
  const checkpoints = () => (props.status.images ?? []).filter((m) => m.kind === "checkpoint");
  // The model picked, while LoRAs are asked for and it is still installed.
  const loraFor = () => (kind() === "lora" && checkpoints().some((m) => m.id === forModel()) ? forModel() : "");
  const search = async () => {
    setError("");
    // LoRAs for a model are listed without a query too, the most downloaded first.
    if (!query().trim() && !loraFor()) return setResults(null);
    setSearching(true);
    const k = kind();
    const { text, images } = asks();
    const [textFound, imagesFound] = await Promise.all([
      text && k !== "audio" && !imageKind(k) ? props.api.search(query()).catch(failed<ModelSummary>) : [],
      images && (k === "all" || imageKind(k)) ? props.api.searchImages(query(), imageKind(k) ? k as "checkpoint" | "video" | "lora" : null, adult(), sites(), loraFor() || undefined).catch(failed<ImageModelSummary>) : [],
    ]);
    setResults({ text: textFound, images: imagesFound, query: query() });
    setSearching(false);
  };
  const mediaKinds = () => (origin() === "huggingface" && withImages()
    ? [...kindChoices.huggingface, { value: "checkpoint" as Kind, label: "Image models" }, { value: "video" as Kind, label: "Video models" }, { value: "lora" as Kind, label: "LoRAs" }] : kindChoices[origin()]);
  const kinds = () => (props.status.audio && origin() !== "civitai" ? [...mediaKinds(), { value: "audio" as Kind, label: "Audio models" }] : mediaKinds());
  const pickOrigin = (next: Origin) => {
    setOrigin(next);
    if (!kinds().some((c) => c.value === kind())) setKind("all");
    setError("");
    if (results()) void search();
  };
  const shownText = (list: ModelSummary[] | undefined) => (list ?? []).filter(ofKind(kind()));
  const shownImages = (list: ImageModelSummary[] | undefined) => (list ?? []).filter((m) => kind() === "all" || (m.video ? "video" : m.kind) === kind());
  const shownAudio = (searched: string) => {
    if (origin() === "civitai" || (kind() !== "all" && kind() !== "audio")) return [];
    const words = searched.toLowerCase().split(/\s+/).filter(Boolean);
    return (props.status.audio?.models ?? []).filter((m) => {
      const about = `${m.id} ${m.name} ${m.about} ${audioKindLabel(m)} audio`.toLowerCase();
      return words.every((word) => about.includes(word));
    });
  };
  // `searched`: what the results are for, empty for the recommended ones.
  const rows = (found: Found, empty: string, searched = "") => (
    <div class="ai-node-results" role="region" aria-label="Available models" tabIndex={0}>
      <For each={shownText(found.text)}>{(model) => <ModelRow model={model} api={props.api} onDownload={props.onDownload} />}</For>
      <For each={shownImages(found.images)}>
        {(model) => <ImageRow model={model} api={props.api} installed={installed()} onDownload={props.onDownload} />}
      </For>
      <For each={shownAudio(searched)}>{(model) => <AudioRow model={model} api={props.api} onDownload={props.onDownload} />}</For>
      <Show when={!shownText(found.text).length && !shownImages(found.images).length && !shownAudio(searched).length}><p class="hint">{empty}</p></Show>
    </div>
  );
  const placeholder = () => ({
    any: "Search (qwen, dreamshaper, or a Civitai link)",
    huggingface: "Search (qwen, gemma, embedding...)",
    civitai: "Search (dreamshaper, pony, or a Civitai link)",
  })[origin()];
  const recommendHint = () => [
    asks().text ? `${props.status.models.length ? "Popular" : "Start with one of these: popular"} language models that run well on this computer, each in the quantization that fits best` : null,
    asks().images ? "image models that run here (FLUX.1, Z-Image Turbo, MiniMax H3 Image, SD 1.5 and SDXL with Pony and Illustrious), the ones that fit on the graphics card first, then LoRAs for them" : null,
    props.status.audio ? "audio models for music, sound effects, speech and splitting songs" : null,
  ].filter(Boolean).join("; ") + ".";
  return (
    <section class="ai-node-column">
      <h3>Get models</h3>
      <div class="ai-node-row">
        <SearchField class="ai-node-search" label="Search models" placeholder={placeholder()}
          value={query()} onInput={setQuery} onKeyDown={(e) => e.key === "Enter" && void search()} />
        <button class="mw-button mw-box" onClick={() => void search()}>Search</button>
        <Show when={searching()}><span class="mw-spinner" aria-label="Searching" /></Show>
      </div>
      <div class="ai-node-row">
        <Select<Kind> label="Kind of model" value={kind()} options={kinds()} onChange={(next) => {
          setKind(next);
          if (results()) void search();
        }} />
        <Show when={kind() === "lora" && checkpoints().length}>
          <Select<string> label="For which image model" value={loraFor()} onChange={(id) => {
            setForModel(id);
            if (results() || id) void search();
          }} options={[{ value: "", label: "Any image model" }, ...checkpoints().map((m) => ({ value: m.id, label: `For ${m.name}`, detail: m.baseModel }))]} />
        </Show>
        <Show when={withImages()}>
          <Select<Origin> label="Where from" value={origin()} options={origins()} onChange={pickOrigin} />
        </Show>
      </div>
      <SearchSettings status={props.status} api={props.api} act={props.act}
        fromCivitai={sites().includes("civitai") && withImages()} adult={adult()} onAdult={(on) => {
          setAdult(on);
          if (results()) void search();
        }} />
      <Show when={error()}><p class="warning">{error()}</p></Show>
      <Show when={results()} keyed fallback={
        <>
          <p class="hint">{recommendHint()} Sizes are estimates until a model is opened.</p>
          <Show when={!recommended.loading && !recommendedImages.loading} fallback={<span class="mw-spinner" aria-label="Finding models for this computer" />}>
            {rows({ text: asks().text ? recommended() ?? [] : [], images: asks().images ? recommendedImages() ?? [] : [] }, "None of this kind.")}
          </Show>
        </>
      }>
        {(found) => (
          <>
            <button class="mw-button mw-box ai-node-back" onClick={() => { setQuery(""); setResults(null); }}>Back to recommended</button>
            {rows(found, "Nothing found.", found.query)}
          </>
        )}
      </Show>
    </section>
  );
}

// A model on Civitai: how its newest version would run here, and its other versions when opened.
// How a downloaded image model and a version in a list are matched.
const installedKey = (source: AiNodeImageModel["source"]) => (source.site === "civitai" ? `civitai:${source.versionId}` : `huggingface:${source.repo}:${source.choice}`);
const versionKey = (model: ImageModelSummary, versionId: string) => (model.site === "civitai" ? `civitai:${versionId}` : `huggingface:${model.id}:${versionId}`);
const siteLabels: Record<ImageSite, string> = { civitai: "Civitai", huggingface: "Hugging Face" };

function ImageRow(props: { model: ImageModelSummary; api: Api; installed: Set<string>; onDownload: () => void }) {
  const [open, setOpen] = createSignal(false);
  const [error, setError] = createSignal("");
  const first = () => props.model.versions[0]!;
  const page = (versionId?: string) => (props.model.site === "civitai" && versionId ? `${props.model.page}?modelVersionId=${versionId}` : props.model.page);
  const site = () => siteLabels[props.model.site];
  const has = (versionId: string) => props.installed.has(versionKey(props.model, versionId));
  const download = async (versionId: string) => {
    setError("");
    try {
      await props.api.downloadImageModel(props.model, versionId);
      showToast("Downloading");
      props.onDownload();
    } catch (e) {
      setError(userMessage(e));
    }
  };
  const bases = () => [...new Set(props.model.versions.map((v) => v.baseModel))].join(", ");
  const details = () => [site(), props.model.kind === "lora" ? "LoRA" : props.model.video ? "Video model" : "Image model", bases(), `${props.model.downloads.toLocaleString()} downloads`,
    props.model.creator ? `by ${props.model.creator}` : null].filter(Boolean).join(", ");
  type Version = ImageModelSummary["versions"][number];
  // The same columns in every row, so rows line up however long their text: version, fit, download, graphics memory.
  const facts = (v: Version) => (
    <div class="ai-node-facts">
      <span class="ai-node-quant" title={v.name}>{v.name || "\u2014"}</span>
      <span>{v.fit ? <FitNote fit={v.fit} /> : null}</span>
      <span class="hint" title={v.download > v.size ? `${sizeText(v.size)} model, with ${sizeText(v.download - v.size)} of text encoder and VAE not on the AI Node yet` : undefined}>
        {v.download ? `${sizeText(v.download)} download` : ""}
      </span>
      <span class="hint" title="Graphics memory to run it on the card whole">{v.memory ? `${sizeText(v.memory)} on the card` : ""}</span>
    </div>
  );
  const downloadButton = (versionId: string) => (
    <Show when={!props.model.versions.find((v) => v.id === versionId)?.unsupported}><button class="mw-button mw-box ai-node-row-end" disabled={has(versionId)} onClick={() => void download(versionId)}>
      {has(versionId) ? "Downloaded" : "Download"}
    </button></Show>
  );
  return (
    <div class="ai-node-model mw-box">
      <div class="ai-node-pick">
        <Show when={props.model.image}>{(src) => <img class="ai-node-thumb" src={src()} alt="" loading="lazy" />}</Show>
        <div class="ai-node-pick-text">
          <div class="ai-node-row">
            <button class="ai-node-name" aria-expanded={open()} onClick={() => setOpen(!open())}>{props.model.name}</button>
            <PageLink href={page()} site={site()} />
            <Show when={first().best}><span class="ai-node-best">Best for this computer</span></Show>
          </div>
          <Show when={first().unsupported} fallback={facts(first())}>{(why) => <span class="hint">{why()}</span>}</Show>
          <span class="hint">{details()}</span>
          <Show when={props.model.video?.terms}>
            {(terms) => <span class="hint">{terms().text} <PageLink href={terms().url} site="its license" /></span>}
          </Show>
        </div>
        {downloadButton(first().id)}
      </div>
      <Show when={open()}>
        <div class="ai-node-choices mw-fade-in">
          <For each={props.model.versions}>
            {(version) => (
              <div class="ai-node-row ai-node-version">
                <Show when={version.unsupported} fallback={facts(version)}>
                  {(why) => <span class="ai-node-facts"><span class="ai-node-quant" title={version.name}>{version.name}</span><span class="hint ai-node-why">{why()}</span></span>}
                </Show>
                <span class="hint ai-node-version-base">
                  {version.baseModel}{version.adult ? ", adult" : ""}
                </span>
                <Show when={version.best}><span class="ai-node-best">Best here</span></Show>
                <Show when={props.model.site === "civitai"}><PageLink href={page(version.id)} site={site()} /></Show>
                {downloadButton(version.id)}
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </div>
  );
}

const idleChoices = [
  { value: "0", label: "Never" },
  { value: "5", label: "After 5 minutes unused" },
  { value: "15", label: "After 15 minutes unused" },
  { value: "30", label: "After 30 minutes unused" },
  { value: "60", label: "After an hour unused" },
];

const cardModeChoices: { value: AiNodeCardMode; label: string }[] = [
  { value: "jobs", label: "Each makes its own" },
  { value: "parts", label: "Share the work on one" },
  { value: "one", label: "One after another" },
];
const cardModeHints: Record<AiNodeCardMode, string> = {
  jobs: "What is asked for while a card is busy goes to another one its model fits on.",
  parts: "The text encoder runs on another card when it fits there whole, leaving more room beside the model.",
  one: "One card works, and the next job waits.",
};

// The computer's graphics card and memory, what holds that memory, and how much of it models may plan for.
function ThisComputer(props: { status: AiNodeStatus; act: (work: () => Promise<unknown>) => Promise<void>; api: Api; onHardware: () => Promise<void> }) {
  const [usersOpen, setUsersOpen] = createSignal(false);
  const hardware = () => props.status.hardware;
  const free = () => hardware().gpus.reduce((sum, g) => sum + (g.on === false ? 0 : g.free ?? 0), 0);
  const running = () => props.status.models.some((m) => m.state !== "stopped");
  const setBudget = (text: string) => {
    const amount = Number(text);
    void props.act(() => props.api.setMemory({ graphicsBudget: text.trim() && amount > 0 ? amount * 1024 ** 3 : null }));
  };
  return (
    <section class="ai-node-card mw-box">
      <h3>This computer</h3>
      <For each={hardware().gpus} fallback={<p>No graphics card found: models run on the CPU.</p>}>
        {(g) => <CardMemory card={g} sizeText={sizeText} onUse={(on) => void props.act(() => props.api.setCard(g.id!, on))} />}
      </For>
      <Show when={hardware().gpus.some((g) => g.on === false && g.uses?.some((u) => u.kind === "model"))}>
        <p class="hint">Models on a card you turned off stay until they stop.</p>
      </Show>
      <Show when={(props.status.imageCards?.cards.length ?? 0) > 1 && props.status.imageCards}>
        {(chosen) => <>
          <h4>Pictures and videos</h4>
          <div class="ai-node-field">
            <span>Several cards</span>
            <Select label="How several cards make pictures and videos" value={chosen().mode ?? "jobs"} options={cardModeChoices}
              onChange={(mode) => void props.act(() => props.api.setImageCards({ mode }))} />
          </div>
          <p class="hint">{cardModeHints[chosen().mode ?? "jobs"]} A model too large for one card uses several either way.</p>
          <div class="ai-node-field">
            <span>Use first</span>
            <Select label="The card to use first" value={chosen().first ?? ""}
              options={[{ value: "", label: "The one with the most free" }, ...chosen().cards.map((c) => ({ value: c.id, label: c.name }))]}
              onChange={(first) => void props.act(() => props.api.setImageCards({ first: first || null }))} />
          </div>
          <p class="hint">Models that don't fit on it go to another card. A slower card takes longer.</p>
        </>}
      </Show>
      <p class="hint">
        {sizeText(hardware().ram)} memory, {hardware().cpu.cores} threads{hardware().freeDisk !== null ? `, ${sizeText(hardware().freeDisk!)} free disk` : ""}
      </p>
      <Show when={hardware().programs.length}>
        <div>
          <Disclosure open={usersOpen()} onToggle={() => setUsersOpen(!usersOpen())}>What uses the graphics memory</Disclosure>
          <Collapse open={usersOpen()}>
            <div class="ai-node-programs">
              <For each={hardware().programs.filter((p) => p.memory >= 0.05 * 1024 ** 3).slice(0, 8)}>
                {(p) => <><span>{p.name === "llama-server" ? "AI models (llama-server)" : p.name}</span><span class="hint">{sizeText(p.memory)}</span></>}
              </For>
            </div>
            <p class="hint">Turning off hardware acceleration in a program frees its share.</p>
          </Collapse>
        </div>
      </Show>
      <button class="mw-button mw-box" onClick={() => void props.onHardware()}>Check again</button>
      <h4>Graphics memory for AI</h4>
      <label class="ai-node-field">
        <span>Plan models for</span>
        <input class="mw-input mw-box" type="number" min="0" step="0.5" aria-label="Graphics memory for models, in GB"
          placeholder={`Free now, ${sizeText(free())}`}
          value={props.status.graphicsBudget ? +(props.status.graphicsBudget / 1024 ** 3).toFixed(1) : ""}
          onChange={(e) => setBudget(e.currentTarget.value)} />
        <span class="hint">GB</span>
      </label>
      <p class="hint">Empty: what's free when a model starts. Lower leaves room for other programs.</p>
      <div class="ai-node-field">
        <span>Stop models</span>
        <Select label="Stop models" value={String(props.status.idleMinutes ?? 15)} options={idleChoices}
          onChange={(value) => void props.act(() => props.api.setMemory({ idleMinutes: Number(value) || null }))} />
      </div>
      <p class="hint">A stopped model starts again when asked for.</p>
      <Show when={running()}>
        <button class="mw-button mw-box" onClick={() => void props.act(props.api.stopAll)}>Stop all models</button>
      </Show>
    </section>
  );
}

const runtimeChoices: { value: AiNodeRuntime["kind"]; label: string }[] = [
  { value: "local", label: "As programs on this computer" },
  { value: "docker", label: "In Docker containers" },
];
const splitChoices: { value: AiNodeSplitMode; label: string }[] = [
  { value: "layer", label: "Cards take turns" },
  { value: "row", label: "Cards work together" },
];

// How the AI Node runs models, and the graphics cards llama.cpp found with the models on each.
function RunsModels(props: { status: AiNodeStatus; runtime: AiNodeRuntime; act: (work: () => Promise<unknown>) => Promise<void>; api: Api }) {
  const docker = () => props.runtime.kind === "docker";
  const on = (device: string) => props.status.models.filter((m) => m.cards?.includes(device)).map((m) => m.id);
  return (
    <section class="ai-node-card mw-box">
      <h3>Running models</h3>
      <Show when={props.status.hardware.platform === "linux"}>
        <div class="ai-node-field">
          <span>Run them</span>
          <Select label="Where models run" value={props.runtime.kind} options={runtimeChoices}
            onChange={(kind) => void props.act(() => props.api.setRuntime(kind))} />
        </div>
        <p class="hint">
          {docker()
            ? `Each in a container of its own, from llama.cpp's image for these cards${props.runtime.engine ? ` (${props.runtime.engine})` : ""}.`
            : "Changing this stops running models."}
        </p>
      </Show>
      <Show when={props.runtime.problem}><p class="warning">{props.runtime.problem}</p></Show>
      <Show when={props.runtime.cardProblem}><p class="warning">{props.runtime.cardProblem}</p></Show>
      <Show when={props.runtime.devices?.length}>
        <h4>Graphics cards llama.cpp uses</h4>
        <For each={props.runtime.devices ?? []}>
          {(d) => <p>{d.label}<br /><span class="hint">{d.name}, {sizeText(d.memory)}{on(d.name).length ? `: ${on(d.name).join(", ")}` : ""}</span></p>}
        </For>
        <Show when={(props.runtime.devices?.length ?? 0) > 1}>
          <p class="hint">A text model spreads over all of them, by what each has free. An image model does when it is too large for one.</p>
        </Show>
      </Show>
    </section>
  );
}

const safeChoices: { value: SafeSearch; label: string }[] = [
  { value: 0, label: "Off" },
  { value: 1, label: "Moderate" },
  { value: 2, label: "Strict" },
];

const searchState = (search: AiNodeSearch) =>
  search.state === "ready" ? `SearXNG ${search.version ?? ""}, running`
    : search.state === "getting" ? "Getting SearXNG's image" : search.state === "starting" ? "Starting" : "Not running";

// Private web search for agents, off until it is turned on. `here`: this app runs on the AI Node's computer.
function WebSearch(props: { search: AiNodeSearch; pages: AiNodePages | undefined; programs: AiNodeProgram[] | undefined; url: string; here: boolean; act: (work: () => Promise<unknown>) => Promise<void>; api: Api }) {
  const [connecting, setConnecting] = createSignal(false);
  const asksElsewhere = () => !props.here && !!props.search.asks;
  const setOn = async (on: boolean) => {
    const outside = props.here ? desktop?.aiNode?.allowOutside : undefined;
    if (on && outside && !(await outside(true))) return;
    await props.api.setSearch({ on });
    if (!on) await outside?.(false);
  };
  return (
    <section class="ai-node-card mw-box">
      <h3>Web search</h3>
      <Switch label="Search the web for agents" checked={props.search.on} disabled={!props.search.on && (!!props.search.problem || asksElsewhere())}
        onChange={(on) => void props.act(() => setOn(on))} />
      <p class="hint">
        SearXNG in a locked-down container on this computer: no account, and searches aren't kept. Members you share this
        AI Node with search through it too.{props.search.on || props.search.version ? "" : " Turning it on downloads about 100 MB."}
      </p>
      <Show when={asksElsewhere()}><p class="hint">Its computer runs MakeWork as a Flatpak: turn this on in MakeWork there, which asks for permission first.</p></Show>
      <ContainerProblem problem={props.search.problem} get={props.search.get} command={props.search.command} />
      <Collapse open={props.search.on}>
        <div class="ai-node-search-on">
          <Show when={props.search.progress} fallback={<p>{searchState(props.search)}</p>}>{(job) => <Progress {...job()} />}</Show>
          <Show when={props.search.error}><p class="warning">{props.search.error}</p></Show>
          <div class="ai-node-field">
            <span>Safe search</span>
            <Select label="How much adult content is left out" value={props.search.safe} options={safeChoices}
              onChange={(safe) => void props.act(() => props.api.setSearch({ safe }))} />
            <button class="mw-button mw-box ai-node-row-end" disabled={props.search.state !== "ready" || (!!props.search.progress && !props.search.progress.error)}
              title="Get the newest SearXNG: search sites change often" onClick={() => void props.act(props.api.updateSearch)}>Update</button>
          </div>
          <Disclosure open={connecting()} onToggle={() => setConnecting(!connecting())}>Use it from other programs</Disclosure>
          <Collapse open={connecting()}><SearchPrograms url={props.url} programs={props.programs} api={props.api} act={props.act} /></Collapse>
          <Show when={props.pages}>{(pages) => <WebPages pages={pages()} api={props.api} act={props.act} />}</Show>
        </div>
      </Collapse>
    </section>
  );
}

const pagesState = (pages: AiNodePages) =>
  pages.state === "ready" ? `Chromium ${pages.version ?? ""}, ready` : pages.state === "getting" ? "Getting Chromium" : "Not running";

// Opens the pages web search finds, for apps that can't show them themselves.
function WebPages(props: { pages: AiNodePages; act: (work: () => Promise<unknown>) => Promise<void>; api: Api }) {
  const running = () => (props.pages.progress?.error ? null : props.pages.progress);
  return (
    <>
      <Switch label="Open web pages" checked={props.pages.on} disabled={!props.pages.on && !!props.pages.problem}
        onChange={(on) => void props.act(() => props.api.setPages({ on }))} />
      <p class="hint">
        For the web and phone apps, which can't show a search result's page themselves: a private Chromium in a container here
        opens it, and forgets it when the channel closes. The desktop app does without.
        {props.pages.on || props.pages.version ? "" : " Turning it on downloads about 250 MB and takes 880 MB on this disk."}
      </p>
      <Show when={props.pages.problem}><p class="warning">{props.pages.problem}</p></Show>
      <Collapse open={props.pages.on}>
        <div class="ai-node-search-on">
          <Show when={running()} fallback={
            <div class="ai-node-row">
              <span>{pagesState(props.pages)}</span>
              <button class="mw-button mw-box ai-node-row-end" title="Get the newest Chromium, with its security fixes"
                onClick={() => void props.act(props.api.updatePages)}>{props.pages.state === "ready" ? "Update" : "Try again"}</button>
            </div>
          }>{(job) => <Progress {...job()} />}</Show>
          <Show when={props.pages.error ?? props.pages.progress?.error}>{(error) => <p class="warning">{error()}</p>}</Show>
          <Checkbox label="Other members may open pages here too" checked={props.pages.shared} onChange={(shared) => void props.act(() => props.api.setPages({ shared }))} />
          <p class="hint">Pages load over this computer's internet connection, and whoever runs it could see what is opened and typed there.</p>
        </div>
      </Collapse>
    </>
  );
}

// Tokens for other programs, each for one use: gives one, shows with `children` what to paste there, and lists the
// programs that have one.
function ProgramTokens(props: {
  only: AiNodeTokenUse; example: string; hint: string; programs: AiNodeProgram[] | undefined; api: Api; act: (work: () => Promise<unknown>) => Promise<void>;
  children: (token: () => string) => JSX.Element;
}) {
  const [name, setName] = createSignal(props.example);
  const [token, setToken] = createSignal("");
  const [removing, setRemoving] = createSignal<string | null>(null);
  const given = () => (props.programs ?? []).filter((p) => p.only === props.only);
  const forget = (program: string) => {
    setRemoving(null);
    if (program === name().trim()) setToken("");
    void props.act(() => props.api.forgetProgram(program, props.only));
  };
  return (
    <div class="ai-node-search-on">
      <p class="hint">{props.hint}</p>
      <div class="ai-node-field">
        <input class="mw-input mw-box" value={name()} aria-label="The program's name" onInput={(e) => { setName(e.currentTarget.value); setToken(""); }} />
        <button class="mw-button mw-box" disabled={!name().trim()}
          onClick={() => void props.act(async () => void setToken((await props.api.programToken(name(), props.only)).token))}>Get a token</button>
      </div>
      <Collapse open={!!token()}><div class="ai-node-search-on">{props.children(token)}</div></Collapse>
      <Collapse open={!!given().length}>
        <div class="ai-node-search-on">
          <span class="hint">Programs with a token</span>
          <For each={given()}>{(program) => (
            <div>
              <div class="ai-node-row">
                <span>{program.name}</span>
                <span class="hint">since {new Date(program.created).toLocaleDateString()}</span>
                <button class="mw-button mw-box ai-node-row-end" onClick={() => setRemoving(program.name)}>Remove</button>
              </div>
              <ConfirmPrompt open={removing() === program.name} confirmLabel="Remove" onCancel={() => setRemoving(null)}
                question={`Remove ${program.name}'s token? It can't use this AI Node with it anymore.`} onConfirm={() => forget(program.name)} />
            </div>
          )}</For>
        </div>
      </Collapse>
    </div>
  );
}

// Web search as tools, for a coding agent or any program that takes MCP servers.
function SearchPrograms(props: { url: string; programs: AiNodeProgram[] | undefined; api: Api; act: (work: () => Promise<unknown>) => Promise<void> }) {
  const address = () => `${trimEnd(props.url, "/")}/mcp`;
  const command = (token: string) => `claude mcp add --transport http web-search ${address()} --header "Authorization: Bearer ${token}"`;
  const settings = (token: string) => JSON.stringify({ mcpServers: { "web-search": { type: "http", url: address(), headers: { Authorization: `Bearer ${token}` } } } }, null, 2);
  return (
    <ProgramTokens only="search" example="Claude Code" programs={props.programs} api={props.api} act={props.act}
      hint="Claude Code, Codex and others get web_search and web_read as tools over MCP. The token only searches; a new one for the same name replaces it.">
      {(token) => (
        <>
          <p class="ai-node-path">{address()}</p>
          <div class="ai-node-row">
            <button class="mw-button mw-box" onClick={() => void copyText(command(token()), "Command copied")}>Copy for Claude Code</button>
            <button class="mw-button mw-box" onClick={() => void copyText(settings(token()), "Settings copied")}>Copy as JSON</button>
            <button class="mw-button mw-box" onClick={() => void copyText(token(), "Token copied")}>Copy token</button>
          </div>
        </>
      )}
    </ProgramTokens>
  );
}

// The text models, for any program that takes an OpenAI-compatible server.
function ModelPrograms(props: { status: AiNodeStatus; url: string; api: Api; act: (work: () => Promise<unknown>) => Promise<void> }) {
  const address = () => `${trimEnd(props.url, "/")}/v1`;
  const usable = () => props.status.models.filter((m) => !m.imageModel);
  const names = () => [...usable().map((m) => m.id), ...(props.status.others ?? []).flatMap((o) => o.models.map((model) => `${o.id}/${model}`))];
  const openCode = (token: string) => openCodeSettings({ name: props.status.name, url: address(), token }, usable().filter((m) => !m.embeddings));
  return (
    <ProgramTokens only="models" example="OpenCode" programs={props.status.programs} api={props.api} act={props.act}
      hint="Any program that takes an OpenAI-compatible server: give it the address, the token as its API key, and a model's name. The token only uses text models; a new one for the same name replaces it.">
      {(token) => (
        <>
          <p class="ai-node-path">{address()}</p>
          <div class="ai-node-row">
            <button class="mw-button mw-box" onClick={() => void copyText(address(), "Address copied")}>Copy address</button>
            <button class="mw-button mw-box" onClick={() => void copyText(token(), "Token copied")}>Copy token</button>
            <button class="mw-button mw-box" onClick={() => void copyText(openCode(token()), "Settings copied")}>Copy for OpenCode</button>
          </div>
          <p class="hint">OpenCode's settings go in opencode.json, in ~/.config/opencode or a project's folder. If it has providers already, add only the "makework" one to them.</p>
          <OfferedModels models={names()} />
        </>
      )}
    </ProgramTokens>
  );
}

// The Models column, by kind.
const textCategories: { label: string; has: (m: AiNodeModel) => boolean }[] = [
  { label: "Chat and text", has: (m) => !m.embeddings },
  { label: "Embeddings", has: (m) => m.embeddings },
];
const imageCategories: { label: string; has: (m: AiNodeImageModel) => boolean }[] = [
  { label: "Image models", has: (m) => m.kind === "checkpoint" && !m.video },
  { label: "Video models", has: (m) => !!m.video },
  { label: "LoRAs", has: (m) => m.kind === "lora" },
];

export default function AiNodeView(props: { source: AiSource }) {
  const api = aiNodeApi(props.source);
  const [error, setError] = createSignal("");
  // The models folder can be opened when this AI Node is the one on this computer.
  const [onThisComputer] = createResource(async () => {
    const local = await desktop?.aiNode?.local().catch(() => null);
    return !!local && sameServer(local.url, props.source.url);
  });
  const openModels = async () => {
    const problem = await desktop!.aiNode!.openModels().catch((e: Error) => e.message);
    if (problem) showToast(problem);
  };
  // Polled often: reconciled into a store, so fields being typed in and rows keep their elements.
  const [state, setState] = createStore<{ status?: AiNodeStatus }>({});
  const refetch = async () => {
    try {
      setState("status", reconcile(await api.status(), { key: "id" }));
      setError("");
    } catch (e) {
      setError(userMessage(e));
    }
  };
  void refetch();
  const timer = setInterval(() => void refetch(), pollMs);
  onCleanup(() => clearInterval(timer));
  const act = async (work: () => Promise<unknown>) => {
    setError("");
    try {
      await work();
      await refetch();
    } catch (e) {
      setError(userMessage(e));
    }
  };
  const [removing, setRemoving] = createSignal<string | null>(null);
  const [removingLlama, setRemovingLlama] = createSignal(false);
  const [removingSd, setRemovingSd] = createSignal(false);
  const [removingAudio, setRemovingAudio] = createSignal(false);
  const [removingLayers, setRemovingLayers] = createSignal(false);
  const [connecting, setConnecting] = createSignal(false);
  const audioHere = () => (state.status?.audio?.models ?? []).filter((m) => m.installed);
  const docker = () => state.status?.runtime?.kind === "docker";
  // Row split is offered where the build has it and there are cards to share.
  const canSplit = () => (state.status?.runtime?.splitModes.length ?? 0) > 1 && (state.status?.runtime?.devices?.length ?? 0) > 1;
  const textRow = (model: AiNodeModel) => (
    <div class="ai-node-model mw-box">
      <div class="ai-node-row">
        <strong>{model.id}</strong>
        <FitNote fit={model.fit} />
        <span class="ai-node-state ai-node-row-end">
          {model.state === "ready" ? "Running" : model.state === "loading" ? "Loading..." : model.state === "failed" ? "Failed" : "Stopped"}
        </span>
      </div>
      <span class="hint">
        {[sizeText(model.size), model.embeddings ? "embeddings" : null, model.mmproj ? "sees pictures" : null, model.license].filter(Boolean).join(", ")}
      </span>
      <Show when={model.imageModel}>
        <p class="warning">This is an image model, which llama.cpp can't run.</p>
        <div class="ai-node-row">
          <button class="mw-button primary mw-box" onClick={() => void act(() => api.moveToImages(model.id))}>Move to image models</button>
          <button class="mw-button mw-box ai-node-row-end" onClick={() => setRemoving(model.id)}>Remove</button>
        </div>
      </Show>
      <Show when={!model.imageModel}><div class="ai-node-row">
        <Show when={model.state === "stopped" || model.state === "failed"}
          fallback={<button class="mw-button mw-box" onClick={() => void act(() => api.stop(model.id))}>Stop</button>}>
          <button class="mw-button mw-box" disabled={!state.status?.llama} onClick={() => void act(() => api.start(model.id))}>Start</button>
        </Show>
        <label class="ai-node-context">
          <span>Context</span>
          <input class="mw-input mw-box" type="number" min="512" step="1024" value={model.context} aria-label="Context length"
            onChange={(e) => void act(() => api.update(model.id, { context: Number(e.currentTarget.value) }))} />
        </label>
        <Checkbox label="Start with the AI Node" checked={model.autostart} onChange={(on) => void act(() => api.update(model.id, { autostart: on }))} />
        <Show when={canSplit()}>
          <Select label="How it spreads over the graphics cards, from its next start" value={model.splitMode ?? "layer"} options={splitChoices}
            onChange={(splitMode) => void act(() => api.update(model.id, { splitMode }))} />
        </Show>
        <button class="mw-button mw-box ai-node-row-end" onClick={() => setRemoving(model.id)}>Remove</button>
      </div></Show>
      <Show when={!model.imageModel && !model.embeddings && model.context < agentContext}>
        <p class="hint">Coding agents need a context of at least {agentContext}.</p>
      </Show>
      <ConfirmPrompt open={removing() === model.id} confirmLabel="Remove" onCancel={() => setRemoving(null)}
        question={`Remove ${model.id} and its ${sizeText(model.size)} of files from this AI Node?`}
        onConfirm={() => { setRemoving(null); void act(() => api.remove(model.id)); }} />
      <Show when={model.error}><p class="warning">{model.error}</p></Show>
    </div>
  );
  const imageRow = (model: AiNodeImageModel) => (
    <div class="ai-node-model mw-box">
      <div class="ai-node-row">
        <strong>{model.id}</strong>
        <button class="mw-button mw-box ai-node-row-end" onClick={() => setRemoving(model.id)}>Remove</button>
      </div>
      <span class="hint">{[model.baseModel, sizeText(model.size), model.adult ? "adult" : null].filter(Boolean).join(", ")}</span>
      <Show when={model.trainedWords.length}><span class="hint">Trigger words: {model.trainedWords.join(", ")}</span></Show>
      <Show when={model.fp8}>
        <span class="hint">{model.fp8 === "wide"
          ? "FP8: run as 16-bit, at about twice its size on the card, as LoRAs are much slower in FP8."
          : "FP8, too large for the card as 16-bit: LoRAs make it much slower."}</span>
      </Show>
      <ConfirmPrompt open={removing() === model.id} confirmLabel="Remove" onCancel={() => setRemoving(null)}
        question={`Remove ${model.id} and its ${sizeText(model.size)} of files from this AI Node?`}
        onConfirm={() => { setRemoving(null); void act(() => api.removeImageModel(model.id)); }} />
    </div>
  );
  const audioRow = (model: AiNodeAudioModel) => (
    <div class="ai-node-model mw-box">
      <div class="ai-node-row">
        <strong>{model.name}</strong>
        <FitNote fit={model.fit} />
        <button class="mw-button mw-box ai-node-row-end" onClick={() => setRemoving(model.id)}>Remove</button>
      </div>
      <span class="hint">{[audioKindLabel(model), sizeText(model.size), model.license].join(", ")}</span>
      <ConfirmPrompt open={removing() === model.id} confirmLabel="Remove" onCancel={() => setRemoving(null)}
        question={`Remove ${model.name} and its ${sizeText(model.size)} of files from this AI Node?`}
        onConfirm={() => { setRemoving(null); void act(() => api.removeAudioModel(model.id)); }} />
    </div>
  );
  return (
    <div class="settings-section ai-node-view">
      <Show when={error()}><p class="warning">{error()}</p></Show>
      <Show when={state.status} fallback={<Show when={!error()}><span class="mw-spinner" aria-label="Reaching the AI Node" /></Show>}>
        {(s) => (
          <div class="ai-node-layout">
            <div class="ai-node-side">
              <Show when={s().activity}>{(activity) => <AiNodeActivityCard activity={activity()} onStop={(id) => void act(() => api.stopActivity(id))} />}</Show>
              <ThisComputer status={s()} act={act} api={api}
                onHardware={() => act(async () => setState("status", "hardware", reconcile(await api.refreshHardware())))} />
              <Show when={s().runtime}>{(runtime) => <RunsModels status={s()} runtime={runtime()} act={act} api={api} />}</Show>
              <Show when={s().search}>{(search) => <WebSearch search={search()} pages={s().pages} programs={s().programs} url={props.source.url} here={onThisComputer() ?? false} act={act} api={api} />}</Show>
              <section class="ai-node-card mw-box">
                <h3>llama.cpp</h3>
                <p>
                  {s().llama
                    ? s().llama!.build ? `Build ${s().llama!.build}, ${s().llama!.backend}` : "Installed separately"
                    : "Not installed. It runs the models."}
                </p>
                <Show when={s().llama}><p class="hint ai-node-path">{s().llama!.server}</p></Show>
                <Show when={s().install}>{(job) => <Progress {...job()} />}</Show>
                <div class="ai-node-row">
                  <Show when={!s().install || s().install!.error}>
                    <button class="mw-button mw-box" onClick={() => void act(api.installLlama)}>
                      {s().llama?.build ? "Update" : docker() ? "Get its image" : "Install"}
                    </button>
                  </Show>
                  <Show when={s().llama?.build}>
                    <button class="mw-button mw-box" onClick={() => setRemovingLlama(true)}>Remove</button>
                  </Show>
                </div>
                <ConfirmPrompt open={removingLlama()} confirmLabel="Remove" onCancel={() => setRemovingLlama(false)}
                  question={`Remove llama.cpp${docker() ? "'s image" : ""} from this AI Node? Running models stop; the models themselves stay.`}
                  onConfirm={() => { setRemovingLlama(false); void act(api.removeLlama); }} />
              </section>
              <Show when={s().images}>
                <section class="ai-node-card mw-box">
                  <h3>stable-diffusion.cpp</h3>
                  <p>
                    {s().sdcpp
                      ? `Build ${s().sdcpp!.build}, ${s().sdcpp!.backend}${s().sdState === "ready" ? ", running" : s().sdState === "loading" ? ", starting" : ""}`
                      : "Not installed. It makes pictures with image models."}
                  </p>
                  <Show when={s().sdError}><p class="warning">{s().sdError}</p></Show>
                  <Show when={s().sdInstall}>{(job) => <Progress {...job()} />}</Show>
                  <div class="ai-node-row">
                    <Show when={!s().sdInstall || s().sdInstall!.error}>
                      <button class="mw-button mw-box" onClick={() => void act(api.installSd)}>
                        {s().sdcpp ? "Update" : docker() ? "Get its image" : "Install"}
                      </button>
                    </Show>
                    <Show when={s().sdcpp}>
                      <button class="mw-button mw-box" onClick={() => setRemovingSd(true)}>Remove</button>
                    </Show>
                  </div>
                  <ConfirmPrompt open={removingSd()} confirmLabel="Remove" onCancel={() => setRemovingSd(false)}
                    question={`Remove stable-diffusion.cpp${docker() ? "'s image" : ""} from this AI Node? The image models stay.`}
                    onConfirm={() => { setRemovingSd(false); void act(api.removeSd); }} />
                </section>
              </Show>
              <Show when={s().audio}>{(audio) => (
                <section class="ai-node-card mw-box">
                  <h3>audio.cpp</h3>
                  <p>
                    {audio().audiocpp
                      ? `Build ${audio().audiocpp!.build}, ${audio().audiocpp!.backend}${audio().state === "ready" ? ", running" : audio().state === "loading" ? ", starting" : ""}`
                      : "Not installed. It makes music, sound effects and speech with audio models."}
                  </p>
                  <Show when={docker()}><p class="hint">It has no Docker image, so it runs as a program on this computer.</p></Show>
                  <Show when={audio().error}><p class="warning">{audio().error}</p></Show>
                  <Show when={audio().install}>{(job) => <Progress {...job()} />}</Show>
                  <div class="ai-node-row">
                    <Show when={!audio().install || audio().install!.error}>
                      <button class="mw-button mw-box" onClick={() => void act(api.installAudio)}>{audio().audiocpp ? "Update" : "Install"}</button>
                    </Show>
                    <Show when={audio().audiocpp}>
                      <button class="mw-button mw-box" onClick={() => setRemovingAudio(true)}>Remove</button>
                    </Show>
                  </div>
                  <ConfirmPrompt open={removingAudio()} confirmLabel="Remove" onCancel={() => setRemovingAudio(false)}
                    question="Remove audio.cpp from this AI Node? The audio models stay."
                    onConfirm={() => { setRemovingAudio(false); void act(api.removeAudio); }} />
                </section>
              )}</Show>
              <Show when={s().layers}>{(layers) => (
                <section class="ai-node-card mw-box">
                  <h3>See-through</h3>
                  <p>{layers().installed ? "Installed. Image channels have Split into layers." : "Not installed. It takes drawn characters apart into layers (hair, face, eyes, clothes), for rigs and animation."}</p>
                  <Show when={!layers().installed}>
                    <p class="hint">
                      Downloads about {Math.round(layers().size / 1e9)} GB, with a Python of its own. Its models are under the CreativeML Open RAIL++-M
                      license, which allows commercial use and forbids some harmful ones. <a href="https://github.com/shitagaki-lab/see-through" target="_blank" rel="noreferrer">About See-through</a>
                    </p>
                  </Show>
                  <Show when={layers().problem}><p class="warning">{layers().problem}</p></Show>
                  <Show when={layers().install}>{(job) => <Progress {...job()} onStop={() => void act(api.stopLayersInstall)} />}</Show>
                  <div class="ai-node-row">
                    <Show when={!layers().installed && (!layers().install || layers().install!.error)}>
                      <button class="mw-button mw-box" disabled={!!layers().problem} onClick={() => void act(api.installLayers)}>Install</button>
                    </Show>
                    <Show when={layers().installed}>
                      <button class="mw-button mw-box" onClick={() => setRemovingLayers(true)}>Remove</button>
                    </Show>
                  </div>
                  <ConfirmPrompt open={removingLayers()} confirmLabel="Remove" onCancel={() => setRemovingLayers(false)}
                    question="Remove See-through and its models from this AI Node?"
                    onConfirm={() => { setRemovingLayers(false); void act(api.removeLayers); }} />
                </section>
              )}</Show>
              <For each={s().others ?? []}>{(other) => (
                <section class="ai-node-card mw-box mw-fade-in">
                  <h3>{other.label}</h3>
                  <p>Runs on this computer. Its models are offered as {other.id}/name.</p>
                  <OfferedModels models={other.models} />
                </section>
              )}</For>
            </div>
            <section class="ai-node-column">
              <div class="ai-node-heading">
                <h3>Models</h3>
                <Show when={onThisComputer()}>
                  <button class="icon-button" title="Open the models folder, to add or move files by hand" aria-label="Open the models folder"
                    onClick={() => void openModels()}><Icon name="code-folder" size={14} /></button>
                </Show>
              </div>
              <Show when={!s().llama && s().models.length}><p class="hint">Install llama.cpp to run them.</p></Show>
              <For each={s().downloads}>
                {(d) => <Progress {...d} onStop={() => void act(() => api.dropDownload(d.id))} />}
              </For>
              <Show when={!s().models.length && !(s().images ?? []).length && !audioHere().length && !s().downloads.length}>
                <p class="hint">None yet: pick one under Get models.</p>
              </Show>
              <For each={textCategories}>
                {(category) => (
                  <Show when={s().models.filter(category.has).length}>
                    <h4 class="ai-node-category">{category.label}</h4>
                    <For each={s().models.filter(category.has)}>{textRow}</For>
                  </Show>
                )}
              </For>
              {/* Older AI Nodes have no such tokens. */}
              <Show when={s().programs && s().models.some((m) => !m.imageModel)}>
                <Disclosure open={connecting()} onToggle={() => setConnecting(!connecting())}>Use them from other programs</Disclosure>
                <Collapse open={connecting()}><ModelPrograms status={s()} url={props.source.url} api={api} act={act} /></Collapse>
              </Show>
              <For each={imageCategories}>
                {(category) => (
                  <Show when={(s().images ?? []).filter(category.has).length}>
                    <h4 class="ai-node-category">{category.label}</h4>
                    <Show when={!s().sdcpp}><p class="hint">Install stable-diffusion.cpp to run them.</p></Show>
                    <For each={(s().images ?? []).filter(category.has)}>{(model) => imageRow(model)}</For>
                  </Show>
                )}
              </For>
              <Show when={audioHere().length}>
                <h4 class="ai-node-category">Audio models</h4>
                <Show when={!s().audio?.audiocpp}><p class="hint">Install audio.cpp to run them.</p></Show>
                <For each={audioHere()}>{(model) => audioRow(model)}</For>
              </Show>
            </section>
            <GetModels api={api} status={s()} act={act} onDownload={() => void refetch()} />
          </div>
        )}
      </Show>
    </div>
  );
}
