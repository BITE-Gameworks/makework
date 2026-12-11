// An AI Node's own page, opened from Settings > AI (docs/ai.md, AI Node): what its computer has, llama.cpp, its models,
// and models to get from Hugging Face, with how each would run there.
import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { aiNodeApi, fitLabels, type AiNodeStatus, type Fit, type ModelSummary } from "../core/ai/aiNode";
import type { AiSource } from "../core/ai";
import { showToast } from "../core/notices";
import { userMessage } from "../api/client";
import ConfirmPrompt from "../ui/ConfirmPrompt";
import { ProgressBar } from "../ui/UploadList";
import { Switch } from "../ui/Switch";
import Select from "../ui/Select";
import Collapse from "../ui/Collapse";
import Disclosure from "../ui/Disclosure";

type Api = ReturnType<typeof aiNodeApi>;

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
const pollMs = 1500;

function FitNote(props: { fit: Fit | null }) {
  return <Show when={props.fit}>{(fit) => <span class="ai-fit" classList={{ [fit()]: true }}>{fitLabels[fit()]}</span>}</Show>;
}

function Progress(props: { text: string; done: number; total: number | null; error: string | null; onStop?: () => void }) {
  return (
    <div class="ai-node-progress">
      <span>{props.text}</span>
      <Show when={!props.error} fallback={<span class="warning">{props.error}</span>}>
        <Show when={props.total} fallback={<span class="hint">{props.done ? gb(props.done) : ""}</span>}>
          {(total) => <><ProgressBar value={Math.min(1, props.done / total())} label={props.text} /><span class="hint">{gb(props.done)} of {gb(total())}</span></>}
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
            <Show when={props.model.best} fallback={<span class="hint">No GGUF files found.</span>}>
              {(best) => <><FitNote fit={best().fit} /><span class="hint">{best().quant}, {gb(best().size)}</span></>}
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
                  <span class="hint">{gb(choice.size)}, {choice.context.toLocaleString()} context</span>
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

type Kind = "all" | "chat" | "vision" | "embeddings";
const kindChoices: { value: Kind; label: string }[] = [
  { value: "all", label: "All kinds" },
  { value: "chat", label: "Chat and text" },
  { value: "vision", label: "Sees pictures" },
  { value: "embeddings", label: "Embeddings" },
];
// Where models come from; Civitai joins with image models.
type Origin = "huggingface";
const originChoices: { value: Origin; label: string }[] = [{ value: "huggingface", label: "Hugging Face" }];

const sees = (m: ModelSummary) => m.pipeline === "image-text-to-text" || m.pipeline === "any-to-any" || m.pipeline === "image-to-text";
const ofKind = (kind: Kind) => (m: ModelSummary) =>
  kind === "all" || (kind === "embeddings" ? m.embeddings : kind === "vision" ? sees(m) : !m.embeddings);

// Tokens for the places models come from, kept on the AI Node.
function Accounts(props: { status: AiNodeStatus; api: Api; act: (work: () => Promise<unknown>) => Promise<void> }) {
  const [open, setOpen] = createSignal(false);
  const [token, setToken] = createSignal("");
  return (
    <div>
      <Disclosure open={open()} onToggle={() => setOpen(!open())}>Accounts</Disclosure>
      <Collapse open={open()}>
        <div class="ai-node-accounts">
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
        </div>
      </Collapse>
    </div>
  );
}

function GetModels(props: { api: Api; status: AiNodeStatus; act: (work: () => Promise<unknown>) => Promise<void>; onDownload: () => void }) {
  const [query, setQuery] = createSignal("");
  const [kind, setKind] = createSignal<Kind>("all");
  const [origin, setOrigin] = createSignal<Origin>("huggingface");
  const [results, setResults] = createSignal<ModelSummary[] | null>(null);
  const [searching, setSearching] = createSignal(false);
  const [error, setError] = createSignal("");
  const [recommended] = createResource(() => props.api.recommended().catch((e) => {
    setError(userMessage(e));
    return [];
  }));
  const search = async () => {
    setError("");
    if (!query().trim()) return setResults(null);
    setSearching(true);
    try {
      setResults(await props.api.search(query()));
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setSearching(false);
    }
  };
  const shown = (list: ModelSummary[] | undefined) => (list ?? []).filter(ofKind(kind()));
  return (
    <section class="ai-node-column">
      <h3>Get models</h3>
      <div class="ai-node-row">
        <input class="mw-input mw-box ai-node-search" type="search" placeholder="Search (qwen, gemma, embedding...)" aria-label="Search models"
          value={query()} onInput={(e) => setQuery(e.currentTarget.value)} onKeyDown={(e) => e.key === "Enter" && void search()} />
        <button class="mw-button mw-box" onClick={() => void search()}>Search</button>
        <Show when={searching()}><span class="mw-spinner" aria-label="Searching" /></Show>
      </div>
      <div class="ai-node-row">
        <Select<Kind> label="Kind of model" value={kind()} options={kindChoices} onChange={setKind} />
        <Select<Origin> label="Where from" value={origin()} options={originChoices} onChange={setOrigin} />
      </div>
      <Accounts status={props.status} api={props.api} act={props.act} />
      <Show when={error()}><p class="warning">{error()}</p></Show>
      <Show when={results()} fallback={
        <>
          <p class="hint">
            {props.status.models.length ? "Popular" : "Start with one of these: popular"} models that run well on this
            computer, each in the quantization that fits best. Sizes are estimates until a model is opened.
          </p>
          <Show when={!recommended.loading} fallback={<span class="mw-spinner" aria-label="Finding models for this computer" />}>
            <For each={shown(recommended())} fallback={<p class="hint">None of this kind.</p>}>
              {(model) => <ModelRow model={model} api={props.api} onDownload={props.onDownload} />}
            </For>
          </Show>
        </>
      }>
        {(list) => (
          <>
            <button class="mw-button mw-box ai-node-back" onClick={() => { setQuery(""); setResults(null); }}>Back to recommended</button>
            <For each={shown(list())} fallback={<p class="hint">Nothing found.</p>}>
              {(model) => <ModelRow model={model} api={props.api} onDownload={props.onDownload} />}
            </For>
          </>
        )}
      </Show>
    </section>
  );
}

const idleChoices = [
  { value: "0", label: "Never" },
  { value: "5", label: "After 5 minutes unused" },
  { value: "15", label: "After 15 minutes unused" },
  { value: "30", label: "After 30 minutes unused" },
  { value: "60", label: "After an hour unused" },
];

// The computer's graphics card and memory, what holds that memory, and how much of it models may plan for.
function ThisComputer(props: { status: AiNodeStatus; act: (work: () => Promise<unknown>) => Promise<void>; api: Api; onHardware: () => Promise<void> }) {
  const [usersOpen, setUsersOpen] = createSignal(false);
  const hardware = () => props.status.hardware;
  const free = () => hardware().gpus.reduce((sum, g) => sum + (g.free ?? 0), 0);
  const running = () => props.status.models.some((m) => m.state !== "stopped");
  const setBudget = (text: string) => {
    const amount = Number(text);
    void props.act(() => props.api.setMemory({ graphicsBudget: text.trim() && amount > 0 ? amount * 1024 ** 3 : null }));
  };
  return (
    <section class="ai-node-card mw-box">
      <h3>This computer</h3>
      <For each={hardware().gpus} fallback={<p>No graphics card found: models run on the CPU.</p>}>
        {(g) => <p>{g.name}<br /><span class="hint">{gb(g.memory)}{g.free !== null ? `, ${gb(g.free)} free now` : ""}</span></p>}
      </For>
      <p class="hint">
        {gb(hardware().ram)} memory, {hardware().cpu.cores} threads{hardware().freeDisk !== null ? `, ${gb(hardware().freeDisk!)} free disk` : ""}
      </p>
      <Show when={hardware().programs.length}>
        <div>
          <Disclosure open={usersOpen()} onToggle={() => setUsersOpen(!usersOpen())}>What uses the graphics memory</Disclosure>
          <Collapse open={usersOpen()}>
            <div class="ai-node-programs">
              <For each={hardware().programs.filter((p) => p.memory >= 0.05 * 1024 ** 3).slice(0, 8)}>
                {(p) => <><span>{p.name === "llama-server" ? "AI models (llama-server)" : p.name}</span><span class="hint">{gb(p.memory)}</span></>}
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
          placeholder={`Free now, ${gb(free())}`}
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

export default function AiNodeView(props: { source: AiSource }) {
  const api = aiNodeApi(props.source);
  const [error, setError] = createSignal("");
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
  return (
    <div class="settings-section ai-node-view">
      <Show when={error()}><p class="warning">{error()}</p></Show>
      <Show when={state.status} fallback={<Show when={!error()}><span class="mw-spinner" aria-label="Reaching the AI Node" /></Show>}>
        {(s) => (
          <div class="ai-node-layout">
            <div class="ai-node-side">
              <ThisComputer status={s()} act={act} api={api}
                onHardware={() => act(async () => setState("status", "hardware", reconcile(await api.refreshHardware())))} />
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
                    <button class="mw-button mw-box" onClick={() => void act(api.installLlama)}>{s().llama?.build ? "Update" : "Install"}</button>
                  </Show>
                  <Show when={s().llama?.build}>
                    <button class="mw-button mw-box" onClick={() => setRemovingLlama(true)}>Remove</button>
                  </Show>
                </div>
                <ConfirmPrompt open={removingLlama()} confirmLabel="Remove" onCancel={() => setRemovingLlama(false)}
                  question="Remove llama.cpp from this AI Node? Running models stop; the models themselves stay."
                  onConfirm={() => { setRemovingLlama(false); void act(api.removeLlama); }} />
              </section>
              <For each={s().others ?? []}>{(other) => (
                <section class="ai-node-card mw-box mw-fade-in">
                  <h3>{other.label}</h3>
                  <p>Runs on this computer. Its models are offered as {other.id}/name.</p>
                  <span class="hint">{other.models.length ? other.models.join(", ") : "No models in it yet."}</span>
                </section>
              )}</For>
            </div>
            <section class="ai-node-column">
              <h3>Models</h3>
              <Show when={!s().llama && s().models.length}><p class="hint">Install llama.cpp to run them.</p></Show>
              <For each={s().downloads}>
                {(d) => <Progress {...d} onStop={() => void act(() => api.dropDownload(d.id))} />}
              </For>
              <For each={s().models} fallback={<Show when={!s().downloads.length}><p class="hint">None yet: pick one under Get models.</p></Show>}>
                {(model) => (
                  <div class="ai-node-model mw-box">
                    <div class="ai-node-row">
                      <strong>{model.id}</strong>
                      <FitNote fit={model.fit} />
                      <span class="ai-node-state ai-node-row-end">
                        {model.state === "ready" ? "Running" : model.state === "loading" ? "Loading..." : model.state === "failed" ? "Failed" : "Stopped"}
                      </span>
                    </div>
                    <span class="hint">
                      {[gb(model.size), model.embeddings ? "embeddings" : null, model.mmproj ? "sees pictures" : null, model.license].filter(Boolean).join(", ")}
                    </span>
                    <div class="ai-node-row">
                      <Show when={model.state === "stopped" || model.state === "failed"}
                        fallback={<button class="mw-button mw-box" onClick={() => void act(() => api.stop(model.id))}>Stop</button>}>
                        <button class="mw-button mw-box" disabled={!s().llama} onClick={() => void act(() => api.start(model.id))}>Start</button>
                      </Show>
                      <label class="ai-node-context">
                        <span>Context</span>
                        <input class="mw-input mw-box" type="number" min="512" step="1024" value={model.context} aria-label="Context length"
                          onChange={(e) => void act(() => api.update(model.id, { context: Number(e.currentTarget.value) }))} />
                      </label>
                      <Switch label="Start with the AI Node" checked={model.autostart} onChange={(on) => void act(() => api.update(model.id, { autostart: on }))} />
                      <button class="mw-button mw-box ai-node-row-end" onClick={() => setRemoving(model.id)}>Remove</button>
                    </div>
                    <ConfirmPrompt open={removing() === model.id} confirmLabel="Remove" onCancel={() => setRemoving(null)}
                      question={`Remove ${model.id} and its ${gb(model.size)} of files from this AI Node?`}
                      onConfirm={() => { setRemoving(null); void act(() => api.remove(model.id)); }} />
                    <Show when={model.error}><p class="warning">{model.error}</p></Show>
                  </div>
                )}
              </For>
            </section>
            <GetModels api={api} status={s()} act={act} onDownload={() => void refetch()} />
          </div>
        )}
      </Show>
    </div>
  );
}
