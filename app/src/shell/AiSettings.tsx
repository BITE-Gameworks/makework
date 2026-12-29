// Settings > AI and Workspace settings > AI (docs/ai.md): where models come from and which model each role uses.
// Shown only while "Use AI features" is on (Settings > Application).
import { Icon } from "../theme/icons";
import HelpButton from "../ui/HelpButton";
import OfferedModels, { ModelList } from "./OfferedModels";
import Collapse from "../ui/Collapse";
import Disclosure from "../ui/Disclosure";
import { Command } from "./NodesSettings";
import "./WorkspaceSettings.css";
import { For, Show, createResource, createSignal, type JSX } from "solid-js";
import {
  aiChoice, aiImageModels, aiModelOptions, aiNodeOffers, aiOn, aiRoles, aiWorkspaceRoles, newSourceId, ownRolePlace, ownRoles, ownSources, removeOwnSource, saveOwnSource, setAiChoice,
  setOwnRole, setSourceKey, setWorkspaceAi, sourceKey, usualChatModel, workspaceAi,
  type AiChoice, type AiRole, type AiSource, type AiSourceKind, type WorkspaceAi,
} from "../core/ai";
import { llmModels } from "../core/llm";
import { imageModels, type ImageModelInfo } from "../core/imageGen";
import { claudeModels } from "../core/ai/anthropic";
import { connectLocalAiNode, findAiNodes, hostedAiNodeStatus, localAiNode, pairAiNode } from "../core/ai/aiNode";
import { aiNodeLan, hostsAiNode, setAiNodeLan, setHostsAiNode } from "../core/ai/settings";
import ModelsAndHardware from "./ModelsAndHardware";
import NodeFolder, { driveAway } from "./NodeFolder";
import { downloadLocalSegment, localSegment, localSegmentPlan, removeLocalSegment } from "../core/ai/segment";
import { downloadSpeech, localSpeech, removeSpeech, speechPlan } from "../core/ai/speech";
import { onGraphicsCard } from "../core/speech";
import { cutoutPlan, downloadCutout, localCutout, removeCutout } from "../core/ai/cutout";
import { ProgressBar } from "../ui/UploadList";
import { Switch } from "../ui/Switch";
import { Checkbox } from "../ui/Checkbox";
import { desktop, type AiGraphicsChoice } from "../core/desktop";
import { showToast } from "../core/notices";
import { can } from "../core/roles";
import { workspaceApi, workspaceList } from "../core/workspaces";
import { dailyTokensKey } from "../system/workspace";
import { userMessage } from "../api/client";
import Combobox, { type Suggestion } from "../ui/Combobox";
import ModelPicker, { createEveryModel, type EveryModel } from "../ui/ModelPicker";
import ProgramModels from "./ProgramModels";
import Select from "../ui/Select";
import { RestartToApply } from "./RestartToApply";

const kindLabels: Record<AiSourceKind, string> = { openai: "OpenAI-compatible server", anthropic: "Claude (Anthropic API)" };
const onThisComputer = (url: string) => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(url);
const sourceKind = (source: AiSource) =>
  source.aiNode ? (onThisComputer(source.url) ? "AI Node on this computer" : "AI Node") : kindLabels[source.kind];
const openAiUrl = "https://api.openai.com";

interface CheckResult { groups: { label: string; models: string[] }[]; error?: string }

async function checkSource(source: AiSource, key: string | null): Promise<CheckResult> {
  const text = source.kind === "anthropic"
    ? (await claudeModels(key)).map((m) => m.id)
    : await llmModels({ baseUrl: source.url, apiKey: key ?? undefined });
  const images = source.aiNode ? await imageModels({ baseUrl: source.url, apiKey: key ?? undefined }).catch((): ImageModelInfo[] => []) : [];
  const ofKind = (kind: ImageModelInfo["kind"]) => images.filter((m) => m.kind === kind).map((m) => m.id);
  return {
    groups: [
      { label: "Language models", models: text },
      { label: "Image models", models: ofKind("checkpoint") },
      { label: "LoRAs", models: ofKind("lora") },
      { label: "Upscalers", models: ofKind("upscaler") },
      { label: "Layer splitters", models: ofKind("layers") },
    ].filter((g) => g.models.length),
  };
}

// What Check last found for each source, kept while the app runs.
const [checks, setChecks] = createSignal<Record<string, CheckResult | "checking">>({});
const checked = new Set<string>();

function checkSummary(result: CheckResult): string {
  if (result.error) return result.error;
  if (!result.groups.length) return "Answers, but lists no models.";
  return `Answers: ${result.groups.map((g) => `${g.models.length} ${g.models.length === 1 ? g.label.toLowerCase().replace(/s$/, "") : g.label.toLowerCase()}`).join(", ")}.`;
}

function CheckStatus(props: { result: CheckResult }) {
  const [open, setOpen] = createSignal(false);
  return (
    <div class="ai-check">
      <Show when={props.result.groups.length} fallback={<p class="hint ai-source-status" classList={{ warning: !!props.result.error }}>{checkSummary(props.result)}</p>}>
        <Disclosure class="ai-check-toggle" open={open()} onToggle={() => setOpen(!open())}>{checkSummary(props.result)}</Disclosure>
        <Collapse open={open()}>
          <div class="ai-check-groups">
            <For each={props.result.groups}>
              {(group) => (
                <div class="ai-check-group">
                  <span class="hint">{group.label}</span>
                  <ModelList models={group.models} />
                </div>
              )}
            </For>
          </div>
        </Collapse>
      </Show>
    </div>
  );
}

function SourceCard(props: { source: AiSource; onChange: (source: AiSource) => void; onRemove: () => void; withKey: boolean; disabled?: boolean }) {
  const [hasKey, { refetch }] = createResource(() => (props.withKey ? props.source.id : null), async (id) => !!(await sourceKey(id)));
  const status = () => checks()[props.source.id];
  const check = async () => {
    const id = props.source.id;
    checked.add(id);
    setChecks((all) => ({ ...all, [id]: "checking" }));
    let result: CheckResult;
    try {
      result = await checkSource(props.source, props.withKey ? await sourceKey(id) : null);
    } catch (e) {
      result = { groups: [], error: userMessage(e) };
    }
    setChecks((all) => ({ ...all, [id]: result }));
  };
  // Checked by itself once while the app runs, for AI Nodes and servers that need no key; services wait for Check.
  if (!checked.has(props.source.id) && (props.source.aiNode || (props.source.kind === "openai" && props.source.url && props.source.url !== openAiUrl))) {
    void check();
  }
  return (
    <div class="ai-source mw-box">
      <div class="ai-source-head">
        <span class="ai-source-title">
          <input class="mw-input mw-box ai-source-name" type="text" placeholder={sourceKind(props.source)} aria-label="Name" value={props.source.label}
            disabled={props.disabled} onChange={(e) => props.onChange({ ...props.source, label: e.currentTarget.value.trim() })} />
          <span class="hint">{props.source.aiNode ? `${sourceKind(props.source)}, ${props.source.url}` : props.source.url || sourceKind(props.source)}</span>
        </span>
        <span class="ai-source-buttons">
          <button class="mw-button mw-box" disabled={status() === "checking"} onClick={() => void check()}>{status() === "checking" ? "Checking..." : "Check"}</button>
          <Show when={!props.disabled}>
            <button class="mw-button mw-box" onClick={props.onRemove}>Remove</button>
          </Show>
        </span>
      </div>
      <Show when={props.source.aiNode}>
        <ModelsAndHardware sourceId={props.source.id} />
      </Show>
      <Show when={(props.source.kind === "openai" && !props.source.aiNode) || (props.withKey && !props.source.aiNode)}>
        <div class="ai-source-fields">
          <Show when={props.source.kind === "openai"}>
            <input class="mw-input mw-box" type="text" placeholder="http://localhost:8080" aria-label="Address" value={props.source.url}
              disabled={props.disabled} onChange={(e) => props.onChange({ ...props.source, url: e.currentTarget.value.trim() })} />
          </Show>
          <Show when={props.withKey}>
            <input class="mw-input mw-box" type="password" autocomplete="off" aria-label="API key"
              placeholder={hasKey() ? "Key saved (type to replace)" : props.source.kind === "anthropic" ? "API key" : "API key (if it needs one)"}
              onChange={async (e) => {
                await setSourceKey(props.source.id, e.currentTarget.value);
                e.currentTarget.value = "";
                await refetch();
                showToast("Saved");
              }} />
          </Show>
        </div>
      </Show>
      <Show when={status() !== "checking" && status()}>{(result) => <CheckStatus result={result() as CheckResult} />}</Show>
    </div>
  );
}

// The AI Node this desktop app runs itself, with the app's own Node.js.
function HostAiNode() {
  const status = () => hostedAiNodeStatus();
  const note = () => {
    const s = status();
    if (!hostsAiNode()) return "";
    if (!s || s.starting) return "Starting...";
    if (s.external) return "An AI Node started separately already runs on this computer: the app uses that one.";
    if (s.error || s.unreachable) return "";
    return s.running ? "Running. Open Models and hardware below to install llama.cpp and get models." : "Stopped.";
  };
  return (
    <div class="ai-host mw-box">
      <div class="ai-host-row">
        <Switch label="Run AI on this computer" checked={hostsAiNode()} onChange={setHostsAiNode} />
        <HelpButton label="About running AI on this computer">
          <p>
            The desktop app runs an AI Node itself while it runs, hidden in the tray too: it downloads and runs models on
            this computer, best with a graphics card. It uses the same models as an AI Node started by hand, and when
            one already runs, the app uses that one instead.
          </p>
        </HelpButton>
      </div>
      <Show when={note()}><p class="hint">{note()}</p></Show>
      <Show when={hostsAiNode() && status()?.error}><p class="warning">{status()!.error}</p></Show>
      <Show when={hostsAiNode() && status()?.unreachable}><p class="warning">{driveAway}</p></Show>
      <Checkbox class="settings-check" label="Share this AI Node on the local network" checked={aiNodeLan() ?? status()?.info?.lan === true} onChange={setAiNodeLan}
        disabled={hostsAiNode() && status()?.external} />
      <p class="hint">Paired devices can reach this AI Node. Your firewall may need to allow its port (default 41434). Changing this restarts the app's AI Node.</p>
      <NodeFolder kind="ai" disabled={status()?.external} />
      <AiGraphics />
    </div>
  );
}

const graphicsNotes: Record<AiGraphicsChoice, string> = {
  normal: "The app draws with the graphics card as usual.",
  none: "Models get about 300 MB more. The processor then draws the app, which makes all of it slow.",
};

// How much of the graphics card the app itself takes, so models get the rest (electron/background.js).
function AiGraphics() {
  const [saved, { mutate }] = createResource(() => desktop?.background?.get() ?? null);
  const change = async (aiGraphics: AiGraphicsChoice) => {
    const next = await desktop?.background?.set({ aiGraphics });
    if (next) mutate(next);
  };
  return (
    <Show when={saved()?.aiGraphics}>
      <div class="settings-field">
        <span>The app's graphics memory</span>
        <Select<AiGraphicsChoice> label="The app's graphics memory" value={saved()!.aiGraphics} onChange={(choice) => void change(choice)}
          options={[
            { value: "normal", label: "As much as it needs" },
            { value: "none", label: "None" },
          ]} />
        <HelpButton label="About the app's graphics memory">
          <p>
            The app and the models share the graphics card's memory. The app takes about 300 MB of it, which only matters
            for a model that nearly fits on the card: with a little more room it answers faster.
          </p>
          <p>
            None leaves that memory to models. The processor then draws the app, so scrolling, animations and video get
            slow, more so on a large screen, and windows can't be see-through.
          </p>
          <p>
            On Linux with Wayland the app then runs through XWayland: it can look softer with fractional scaling, and
            darker on a screen in HDR mode.
          </p>
        </HelpButton>
      </div>
      <p class="hint">{graphicsNotes[saved()!.aiGraphics!]}</p>
      <RestartToApply when={saved()!.aiGraphicsRestart} />
    </Show>
  );
}

// Adding AI Nodes: the one on this computer without pairing (desktop app), those found on the network, or one by its
// address; the others pair with the code the AI Node shows.
function AddAiNode(props: { onAdded: () => void }) {
  const [local, { refetch: lookAgain }] = createResource(() => localAiNode());
  const [found, setFound] = createSignal<{ url: string; name: string }[] | null>(null);
  const [address, setAddress] = createSignal("");
  const [code, setCode] = createSignal("");
  const [error, setError] = createSignal("");
  const [pairing, setPairing] = createSignal(false);
  const added = (url: string) => ownSources().some((s) => s.aiNode && s.url === url);
  const pair = async (url: string) => {
    setError("");
    try {
      const source = await pairAiNode(url, code());
      setCode("");
      setAddress("");
      showToast(`Paired with ${source.label}`);
      props.onAdded();
    } catch (e) {
      setError(userMessage(e));
    }
  };
  return (
    <>
      <Show when={local()}>
        {(node) => (
          <Show when={!added(node().url)}>
            <div class="ai-source-actions">
              <span>An AI Node runs on this computer ({node().name}).</span>
              <button class="mw-button mw-box" onClick={async () => {
                try {
                  await connectLocalAiNode(node());
                  props.onAdded();
                } catch (e) {
                  setError(userMessage(e));
                }
              }}>Use it</button>
            </div>
          </Show>
        )}
      </Show>
      <div class="ai-source-actions">
        <button class="mw-button mw-box" aria-expanded={pairing()} onClick={() => setPairing(!pairing())}>Add an AI Node on another computer</button>
        <Show when={desktop?.aiNode}>
          <button class="mw-button mw-box" onClick={() => {
            void lookAgain();
            void findAiNodes().then(setFound);
          }}>Find on the network</button>
        </Show>
      </div>
      <Collapse open={pairing()}>
        <div class="ai-source-actions">
          <input class="mw-input mw-box ai-node-address" type="text" placeholder="Address, like 192.168.1.20:41434" aria-label="AI Node address"
            value={address()} onInput={(e) => setAddress(e.currentTarget.value)} />
          <input class="mw-input mw-box ai-node-code" type="text" placeholder="Code" aria-label="Pairing code" autocomplete="off"
            value={code()} onInput={(e) => setCode(e.currentTarget.value)} />
          <button class="mw-button mw-box" disabled={!address().trim() || !code().trim()} onClick={() => void pair(address())}>Pair</button>
        </div>
      </Collapse>
      <Show when={found()}>
        {(list) => (
          <For each={list().filter((n) => !added(n.url))} fallback={<p class="hint">No AI Node answered. Enable network sharing on the other computer or start its AI Node with --lan.</p>}>
            {(node) => (
              <div class="ai-source-actions">
                <span class="ai-source-title">
                  <span>{node.name}</span>
                  <span class="hint">{node.url}</span>
                </span>
                <span class="ai-source-buttons">
                  <button class="mw-button mw-box" onClick={() => { setAddress(node.url); setPairing(true); }}>Pair with its code</button>
                </span>
              </div>
            )}
          </For>
        )}
      </Show>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </>
  );
}

// How to run the separate AI Node on another computer, folded away like the node's setup.
function AiNodeSetup() {
  const [open, setOpen] = createSignal(false);
  return (
    <div>
      <Disclosure class="mw-link-button node-help-toggle" open={open()} onToggle={() => setOpen(!open())}>How to run one on another computer?</Disclosure>
      <Collapse open={open()}>
        <ol class="node-steps">
          <li>
            <span>On the computer with the graphics card, start the separate AI Node download:</span>
            <Command text="makework-ai start" />
          </li>
          <li>
            <span>To reach it from other computers on the network, start it once with this instead (it remembers):</span>
            <Command text="makework-ai start --lan" />
          </li>
          <li>
            <span>Pair with the code it prints, under Add an AI Node on another computer. To see the code again:</span>
            <Command text="makework-ai code" />
          </li>
        </ol>
      </Collapse>
    </div>
  );
}

const checkpointNames = (workspaceId?: string) =>
  aiImageModels(workspaceId).then((list) => list.filter((m) => m.kind === "checkpoint").map((m) => ({ value: m.id, detail: m.sources?.join(", ") })), () => []);

type Role = (typeof aiRoles)[number];
const emptyRole = (role: Role) => (role.id === "smart" || role.id === "embed" ? "None picked" : role.kind === "image" ? "The first one offered" : "Same as Smart");

// `smartMissing`: said at the Smart role while it has no model.
function RoleRows(props: { smartMissing: string; field: (role: Role) => JSX.Element }) {
  return (
    <div class="ai-roles">
      <For each={aiRoles.filter((role) => aiOn(role.kind))}>
        {(role) => (
          <>
            <span class="ai-role-label">
              {role.label}
              <span class="hint">{role.hint}</span>
              <Show when={role.id === "smart" && props.smartMissing}>
                <span class="warning ai-role-missing">{props.smartMissing}</span>
              </Show>
            </span>
            {props.field(role)}
          </>
        )}
      </For>
    </div>
  );
}

const agentsNeedOne = "Agents and bots need one to work.";

// The workspace's roles.
function RoleFields(props: { roles: Partial<Record<AiRole, string>>; models: Awaited<ReturnType<typeof aiModelOptions>>; imageModels: Suggestion[]; onChange: (role: AiRole, model: string) => void; disabled?: boolean }) {
  return (
    <RoleRows smartMissing={props.roles.smart || props.disabled ? "" : agentsNeedOne} field={(role) => (
      <Show when={!props.disabled} fallback={<input class="mw-input mw-box" type="text" value={props.roles[role.id] ?? ""} aria-label={`${role.label} model`} disabled />}>
        <span class="ai-role-field">
          <Combobox label={`${role.label} model`} value={props.roles[role.id] ?? ""} suggestions={role.kind === "image" ? props.imageModels : props.models}
            placeholder={emptyRole(role)} onCommit={(model) => props.onChange(role.id, model)} />
          <Show when={role.id === "smart" && !props.roles.smart && usualChatModel(props.models.map((m) => m.value))}>
            {(first) => <button class="mw-button mw-box" onClick={() => props.onChange("smart", first())}>Use {first()}</button>}
          </Show>
        </span>
      </Show>
    )} />
  );
}

// This device's roles: any model of its own sources and of every workspace's, or each workspace's own choice.
function OwnRoleFields(props: { models: EveryModel; images: EveryModel }) {
  const [workspaces] = createResource(() => workspaceList().map((w) => [w.id, aiChoice(w.id)]).join(), () => aiWorkspaceRoles().catch(() => []));
  const theirs = (role: AiRole) => (workspaces() ?? []).map((w) => `${w.name}: ${w.model(role) || "none picked"}`).join(", ");
  const smartMissing = () => {
    if (ownRoles().smart || !workspaces()) return "";
    const without = workspaces()!.filter((w) => !w.model("smart")).map((w) => w.name);
    if (!workspaces()!.length || without.length === workspaces()!.length) return agentsNeedOne;
    return without.length ? `Agents and bots in ${without.join(", ")} need one to work.` : "";
  };
  const first = () => {
    const model = usualChatModel(props.models.entries().map((m) => m.model));
    return props.models.entries().find((m) => m.model === model);
  };
  const pick = (role: AiRole, model: string, place?: string) => {
    setOwnRole(role, model, place);
    showToast("Saved");
  };
  return (
    <RoleRows smartMissing={smartMissing()} field={(role) => (
      <span class="ai-role-field">
        <ModelPicker label={`${role.label} model`} list={role.kind === "image" ? props.images : props.models} model={ownRoles()[role.id] ?? ""} place={ownRolePlace(role.id)}
          empty={workspaceList().length ? "The workspace's choice" : emptyRole(role)} emptyDetail={theirs(role.id)} onPick={(model, place) => pick(role.id, model, place)} />
        <Show when={role.id === "smart" && smartMissing() ? first() : undefined}>
          {(entry) => <button class="mw-button mw-box" title={entry().from} onClick={() => pick("smart", entry().model, entry().place)}>Use {entry().model}</button>}
        </Show>
      </span>
    )} />
  );
}

// A model this device downloads to run itself, kept until removed.
function DeviceModel(props: {
  title: string; hint: string; downloaded: string | null; plan: { size: number; note?: string } | null | undefined; unavailable?: string;
  // Said next to the download when another place already does the work.
  elsewhere?: string;
  download(onProgress: (share: number) => void, signal: AbortSignal): Promise<void>; remove(): Promise<void>;
}) {
  const [progress, setProgress] = createSignal<number | null>(null);
  const [stop, setStop] = createSignal<AbortController | null>(null);
  const [error, setError] = createSignal("");
  const download = async () => {
    const controller = new AbortController();
    setStop(controller);
    setError("");
    setProgress(0);
    try {
      await props.download(setProgress, controller.signal);
      showToast("Downloaded");
    } catch (e) {
      if (!controller.signal.aborted) setError(userMessage(e));
    } finally {
      setStop(null);
      setProgress(null);
    }
  };
  const mb = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;
  return (
    <div class="ai-device-model">
      <span class="ai-role-label">{props.title}<span class="hint">{props.hint}</span></span>
      <Show when={props.downloaded} fallback={
        <Show when={progress() === null} fallback={
          <div class="ai-source-actions">
            <ProgressBar value={progress() ?? 0} label={`Downloading ${props.title}`} />
            <button class="mw-button mw-box" onClick={() => stop()?.abort()}>Stop</button>
          </div>
        }>
          <div class="ai-source-actions">
            <Show when={props.elsewhere}><span class="hint">{props.elsewhere}</span></Show>
            <Show when={props.plan !== null || !props.unavailable} fallback={<span class="hint">{props.unavailable}</span>}>
              <button class="mw-button mw-box" disabled={!props.plan} onClick={() => void download()}>
                <Icon name="download" size={15} />
                {props.elsewhere ? "Download here too" : "Download"}{props.plan ? ` (${mb(props.plan.size)}${props.plan.note ? `, ${props.plan.note}` : ""})` : ""}
              </button>
            </Show>
          </div>
        </Show>
      }>
        {(where) => (
          <div class="ai-source-actions">
            <span class="hint">{where()}</span>
            <button class="mw-button mw-box" onClick={() => void props.remove().then(() => showToast("Removed"))}>Remove</button>
          </div>
        )}
      </Show>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </div>
  );
}

// Models this device runs itself, downloaded only when asked for.
function ModelsOnDevice() {
  const [segmentPlan] = createResource(() => localSegmentPlan());
  // Whether an AI Node of this member's makes masks already, so the download here is only to make them faster.
  const [onAiNode] = createResource(async () => !!(await (await import("../core/ai")).aiSegmentServer().catch(() => null)));
  const [cutout] = createResource(() => cutoutPlan());
  const [speech] = createResource(() => localSpeech() ?? "none", () => speechPlan());
  return (
    <section>
      <h3>Models on this device</h3>
      <p class="hint">Channels run these here once downloaded.</p>
      <div class="ai-device-models">
        <Show when={aiOn("image")}>
        <DeviceModel title="Masks from clicks" hint="Segment Anything. Without it here, an AI Node of yours makes them, slower."
          downloaded={localSegment() ? `Downloaded, runs on the ${localSegment()!.gpu ? "graphics card" : "processor"}.` : null}
          plan={segmentPlan() && { size: segmentPlan()!.size, note: segmentPlan()!.gpu ? "for the graphics card" : undefined }}
          elsewhere={onAiNode() ? "Your AI Node makes masks now." : undefined} download={downloadLocalSegment} remove={removeLocalSegment} />
        <DeviceModel title="Removing backgrounds" hint="BiRefNet finds a picture's subject. Removing a backdrop by its color needs no model."
          downloaded={localCutout() ? "Downloaded, runs on the graphics card." : null}
          plan={cutout()} unavailable="Needs a graphics card the app can use (WebGPU)." download={downloadCutout} remove={removeCutout} />
        </Show>
        <Show when={aiOn("speech")}>
          <DeviceModel title="Speech to text" hint={`${speech()?.label ?? "Whisper"} writes subtitles from what is said in Video channels.`}
            downloaded={localSpeech() ? `Downloaded, runs on the ${onGraphicsCard(localSpeech()!) ? "graphics card" : "processor"}.` : null}
            plan={speech() && { size: speech()!.size, note: onGraphicsCard(speech()!.variant) ? "for the graphics card" : "for the processor" }}
            download={downloadSpeech} remove={removeSpeech} />
        </Show>
      </div>
    </section>
  );
}

export default function AiSettings() {
  const models = createEveryModel("text"), images = createEveryModel("image");
  const add = (kind: AiSourceKind, url = "") => saveOwnSource({ id: newSourceId(), label: "", kind, url });
  const choices: { value: AiChoice; label: string }[] = [
    { value: "both", label: "The workspace's, then my own" },
    { value: "workspace", label: "The workspace's only" },
    { value: "own", label: "My own only" },
  ];
  const sourceCard = (source: AiSource) => (
    <SourceCard source={source} withKey onChange={saveOwnSource} onRemove={() => void removeOwnSource(source.id)} />
  );
  return (
    <div class="settings-section account-settings ai-settings">
      <h2>AI</h2>
      <div class="ai-panels">
        <section class="ai-panel">
          <h3>AI Nodes</h3>
          <p class="hint">The MakeWork AI Node downloads and runs models on a computer with a graphics card.</p>
          <Show when={desktop?.aiNode?.host}><HostAiNode /></Show>
          <For each={ownSources().filter((s) => s.aiNode)}>{sourceCard}</For>
          <AddAiNode onAdded={models.refresh} />
          <AiNodeSetup />
        </section>
        <div class="ai-panel ai-column">
          <section>
            <h3>Servers and services</h3>
            <p class="hint">Other places this device takes models from. Keys stay on this device.</p>
            <For each={ownSources().filter((s) => !s.aiNode)}>{sourceCard}</For>
            <div class="ai-source-actions">
              <button class="mw-button mw-box" onClick={() => add("openai")}>Add a server</button>
              <button class="mw-button mw-box" onClick={() => add("openai", openAiUrl)}>Add OpenAI</button>
              <button class="mw-button mw-box" onClick={() => add("anthropic")}>Add Claude</button>
            </div>
            <p class="hint">A server is anything OpenAI-compatible: llama.cpp, Ollama, LM Studio, vLLM, OpenRouter.</p>
          </section>
          <Show when={aiOn("image") || aiOn("speech")}><ModelsOnDevice /></Show>
        </div>
        <div class="ai-panel ai-column">
          <section>
            <h3>Models for each role</h3>
            <p class="hint">
              The model each kind of work uses when a plugin or bot has none of its own picked. A workspace's model does that
              workspace's work only; the others keep their own choice.
            </p>
            <OwnRoleFields models={models} images={images} />
          </section>
          <Show when={workspaceList().length}>
            <section>
              <h3>In workspaces</h3>
              <p class="hint">
                Whose servers this device may use in each workspace, also for bots it runs there. A model picked above is used
                where one of those servers has it.
              </p>
              <div class="ai-roles">
                <For each={workspaceList()}>
                  {(w) => (
                    <>
                      <span class="ai-role-label">{w.info.name}</span>
                      <Select<AiChoice> label={`AI in ${w.info.name}`} value={aiChoice(w.id)} options={choices} onChange={(choice) => setAiChoice(w.id, choice)} />
                    </>
                  )}
                </For>
              </div>
            </section>
          </Show>
          <Show when={desktop?.programs && aiOn("text")}><ProgramModels /></Show>
        </div>
      </div>
    </div>
  );
}

export function WorkspaceAiSettings(props: { workspaceId: string }) {
  const manage = () => can(props.workspaceId, "manage_ai");
  const [ai, { mutate }] = createResource(() => props.workspaceId, workspaceAi);
  const [models, { refetch }] = createResource(() => props.workspaceId, (id) => aiModelOptions(id).catch(() => []));
  const [images] = createResource(() => props.workspaceId, (id) => checkpointNames(id));
  const [offers] = createResource(() => props.workspaceId, (id) => aiNodeOffers(id).catch(() => []));
  const settingsApi = () => workspaceApi(props.workspaceId).plugin("workspace");
  const [limit, setLimit] = createResource(() => props.workspaceId, async () =>
    String((await settingsApi().read("workspace_settings", { key: dailyTokensKey }).catch(() => []))[0]?.value ?? ""));
  const saveLimit = async (text: string) => {
    setError("");
    const value = Math.max(0, Math.round(Number(text) || 0));
    try {
      await settingsApi().call("set", { key: dailyTokensKey, value: value ? String(value) : "" });
      setLimit.mutate(value ? String(value) : "");
      showToast("Saved");
    } catch (e) {
      setError(userMessage(e));
    }
  };
  const [error, setError] = createSignal("");
  const save = async (next: WorkspaceAi) => {
    setError("");
    mutate(next);
    try {
      await setWorkspaceAi(props.workspaceId, next);
      showToast("Saved");
      void refetch();
    } catch (e) {
      setError(userMessage(e));
    }
  };
  return (
    <div class="settings-section account-settings ai-settings">
      <h2>AI</h2>
      <Show when={ai()}>
        {(current) => (
          <div class="ai-panels">
            <section class="ai-panel">
              <h3>Shared servers</h3>
              <p class="hint">
                OpenAI-compatible servers members can use. Each member's device reaches them itself, so use addresses they
                can reach (not localhost). Keys are never shared here.
              </p>
              <For each={current().sources}>
                {(source) => (
                  <SourceCard source={source} withKey={false} disabled={!manage()}
                    onChange={(next) => void save({ ...current(), sources: current().sources.map((s) => (s.id === next.id ? next : s)) })}
                    onRemove={() => void save({ ...current(), sources: current().sources.filter((s) => s.id !== source.id) })} />
                )}
              </For>
              <Show when={manage()}>
                <div class="ai-source-actions">
                  <button class="mw-button mw-box" onClick={() => void save({ ...current(), sources: [...current().sources, { id: newSourceId(), label: "", kind: "openai", url: "" }] })}>
                    Add a server
                  </button>
                </div>
              </Show>
            </section>
            <section class="ai-panel">
              <h3>Nodes</h3>
              <p class="hint">
                Nodes can offer models with keys and servers of their own (<code>makework-node ai add</code>), to members
                whose role has "Use nodes' AI". The keys never leave the node. Members can share an AI Node of theirs the
                same way, under Nodes.
              </p>
              <Show when={offers()?.some((o) => o.models.length || o.search)} fallback={<p class="hint">No node or shared AI Node reached now offers you models.</p>}>
                <div class="ai-roles">
                  <For each={offers()?.filter((o) => o.models.length || o.search)}>
                    {(offer) => (
                      <>
                        <span class="ai-role-label">{offer.name}<Show when={offer.search}><span class="hint">{offer.pages ? "Searches the web and opens its pages too" : "Searches the web too"}</span></Show></span>
                        <OfferedModels models={offer.models} />
                      </>
                    )}
                  </For>
                </div>
              </Show>
              <div class="ai-roles ai-limit">
                <span class="ai-role-label">Tokens per member per day<span class="hint">Read and written, on each node or shared AI Node</span></span>
                <input class="mw-input mw-box" type="number" min="0" step="1000" placeholder="No limit" value={limit() ?? ""}
                  aria-label="Tokens per member per day" disabled={!manage()} onChange={(e) => void saveLimit(e.currentTarget.value)} />
              </div>
            </section>
            <section class="ai-panel">
              <h3>Models for each role</h3>
              <p class="hint">For members who use the workspace's AI and have no model of their own set for a role.</p>
              <RoleFields roles={current().roles} models={models() ?? []} imageModels={images() ?? []} disabled={!manage()}
                onChange={(role, model) => void save({ ...current(), roles: { ...current().roles, [role]: model.trim() || undefined } })} />
            </section>
          </div>
        )}
      </Show>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </div>
  );
}
