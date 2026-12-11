// Settings > AI and Workspace settings > AI (docs/ai.md): where models come from and which model each role uses.
// Shown only while "Use AI features" is on (Settings > Application).
import { For, Show, createResource, createSignal } from "solid-js";
import {
  aiChoice, aiModelNames, aiNodeOffers, aiRoles, newSourceId, ownRoles, ownSources, removeOwnSource, saveOwnSource, setAiChoice,
  setOwnRole, setSourceKey, setWorkspaceAi, sourceKey, workspaceAi,
  type AiChoice, type AiRole, type AiSource, type AiSourceKind, type WorkspaceAi,
} from "../core/ai";
import { llmModels } from "../core/llm";
import { claudeModels } from "../core/ai/anthropic";
import { connectLocalAiNode, findAiNodes, hostedAiNodeStatus, localAiNode, pairAiNode } from "../core/ai/aiNode";
import { hostsAiNode, setHostsAiNode } from "../core/ai/settings";
import { Switch } from "../ui/Switch";
import { desktop, type AiGraphicsChoice } from "../core/desktop";
import { showOverlay } from "../core/ui";
import { showToast } from "../core/notices";
import { can } from "../core/roles";
import { workspaceApi, workspaceList } from "../core/workspaces";
import { dailyTokensKey } from "../system/workspace";
import { userMessage } from "../api/client";
import Combobox from "../ui/Combobox";
import Select from "../ui/Select";
import { RestartToApply } from "./RestartToApply";

const kindLabels: Record<AiSourceKind, string> = { openai: "OpenAI-compatible server", anthropic: "Claude (Anthropic API)" };
const onThisComputer = (url: string) => /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(url);
const sourceKind = (source: AiSource) =>
  source.aiNode ? (onThisComputer(source.url) ? "AI Node on this computer" : "AI Node") : kindLabels[source.kind];
const openAiUrl = "https://api.openai.com";

async function checkSource(source: AiSource, key: string | null): Promise<string> {
  const models = source.kind === "anthropic"
    ? (await claudeModels(key)).map((m) => m.id)
    : await llmModels({ baseUrl: source.url, apiKey: key ?? undefined });
  return models.length ? `Offers ${models.slice(0, 8).join(", ")}${models.length > 8 ? ` and ${models.length - 8} more` : ""}.` : "Answers, but lists no models.";
}

function SourceCard(props: { source: AiSource; onChange: (source: AiSource) => void; onRemove: () => void; withKey: boolean; disabled?: boolean }) {
  const [hasKey, { refetch }] = createResource(() => (props.withKey ? props.source.id : null), async (id) => !!(await sourceKey(id)));
  const [status, setStatus] = createSignal("");
  const check = async () => {
    setStatus("Checking...");
    try {
      setStatus(await checkSource(props.source, props.withKey ? await sourceKey(props.source.id) : null));
    } catch (e) {
      setStatus(userMessage(e));
    }
  };
  return (
    <div class="ai-source mw-box">
      <div class="ai-source-head">
        <span class="ai-source-title">
          <input class="mw-input mw-box ai-source-name" type="text" placeholder={sourceKind(props.source)} aria-label="Name" value={props.source.label}
            disabled={props.disabled} onChange={(e) => props.onChange({ ...props.source, label: e.currentTarget.value.trim() })} />
          <span class="hint">{props.source.aiNode ? `${sourceKind(props.source)}, ${props.source.url}` : sourceKind(props.source)}</span>
        </span>
        <span class="ai-source-buttons">
          <Show when={props.source.aiNode}>
            <button class="mw-button mw-box" onClick={() => showOverlay({ kind: "aiNode", sourceId: props.source.id })}>Models and hardware</button>
          </Show>
          <button class="mw-button mw-box" onClick={() => void check()}>Check</button>
          <Show when={!props.disabled}>
            <button class="mw-button mw-box" onClick={props.onRemove}>Remove</button>
          </Show>
        </span>
      </div>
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
      <Show when={status()}><p class="hint ai-source-status">{status()}</p></Show>
    </div>
  );
}

// The AI Node this desktop app runs itself, with the app's own Node.js.
function HostAiNode() {
  const status = () => hostedAiNodeStatus();
  const note = () => {
    const s = status();
    if (!hostsAiNode()) return "Downloads and runs models on this computer while the app runs. Best with a graphics card.";
    if (!s || s.starting) return "Starting...";
    if (s.external) return "An AI Node started separately already runs on this computer: the app uses that one.";
    if (s.error) return "";
    return s.running ? "Running. Open its Models and hardware below to install llama.cpp and models." : "Stopped.";
  };
  return (
    <div class="ai-host mw-box">
      <Switch label="Run AI on this computer" checked={hostsAiNode()} onChange={setHostsAiNode} />
      <p class="hint">{note()}</p>
      <Show when={hostsAiNode() && status()?.error}><p class="warning">{status()!.error}</p></Show>
      <AiGraphics />
    </div>
  );
}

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
            { value: "auto", label: "Automatic" },
            { value: "normal", label: "As much as it needs" },
            { value: "none", label: "None" },
          ]} />
      </div>
      <p class="hint">
        None draws the app without the graphics card, leaving its memory to models (about 300 MB on a 4K screen);
        animations and video then take more processor time. On Linux with Wayland the app then runs through XWayland:
        it can look softer with fractional scaling, and darker on a screen in HDR mode. Automatic is None while the app
        runs AI on this computer.
      </p>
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
              <button class="mw-button mw-box" onClick={() => {
                try {
                  connectLocalAiNode(node());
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
        <input class="mw-input mw-box ai-node-address" type="text" placeholder="Address, like 192.168.1.20:41434" aria-label="AI Node address"
          value={address()} onInput={(e) => setAddress(e.currentTarget.value)} />
        <input class="mw-input mw-box ai-node-code" type="text" placeholder="Code" aria-label="Pairing code" autocomplete="off"
          value={code()} onInput={(e) => setCode(e.currentTarget.value)} />
        <button class="mw-button mw-box" disabled={!address().trim() || !code().trim()} onClick={() => void pair(address())}>Pair</button>
        <Show when={desktop?.aiNode}>
          <button class="mw-button mw-box" onClick={() => {
            void lookAgain();
            void findAiNodes().then(setFound);
          }}>Find on the network</button>
        </Show>
      </div>
      <Show when={found()}>
        {(list) => (
          <For each={list().filter((n) => !added(n.url))} fallback={<p class="hint">No AI Node answered. It is found only when started with --lan.</p>}>
            {(node) => (
              <div class="ai-source-actions">
                <span>{node.name} <span class="hint">{node.url}</span></span>
                <button class="mw-button mw-box" onClick={() => setAddress(node.url)}>Pair with the code above</button>
              </div>
            )}
          </For>
        )}
      </Show>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </>
  );
}

function RoleFields(props: { roles: Partial<Record<AiRole, string>>; models: string[]; onChange: (role: AiRole, model: string) => void; disabled?: boolean }) {
  return (
    <div class="ai-roles">
      <For each={aiRoles}>
        {(role) => (
          <>
            <span class="ai-role-label">{role.label}<span class="hint">{role.hint}</span></span>
            <Show when={!props.disabled} fallback={<input class="mw-input mw-box" type="text" value={props.roles[role.id] ?? ""} aria-label={`${role.label} model`} disabled />}>
              <Combobox label={`${role.label} model`} value={props.roles[role.id] ?? ""} suggestions={props.models}
                placeholder={role.id === "smart" || role.id === "embed" ? "None picked" : "Same as Smart"} onCommit={(model) => props.onChange(role.id, model)} />
            </Show>
          </>
        )}
      </For>
    </div>
  );
}

export default function AiSettings() {
  const [models, { refetch }] = createResource(() => aiModelNames().catch((): string[] => []));
  const add = (kind: AiSourceKind, url = "") => saveOwnSource({ id: newSourceId(), label: "", kind, url });
  const choices: { value: AiChoice; label: string }[] = [
    { value: "both", label: "The workspace's, then my own" },
    { value: "workspace", label: "The workspace's only" },
    { value: "own", label: "My own only" },
  ];
  const sourceCard = (source: AiSource) => (
    <SourceCard source={source} withKey onChange={(next) => { saveOwnSource(next); void refetch(); }}
      onRemove={() => void removeOwnSource(source.id).then(() => refetch())} />
  );
  return (
    <div class="settings-section account-settings ai-settings">
      <h2>AI</h2>
      <div class="ai-panels">
        <section class="ai-panel">
          <h3>AI Nodes</h3>
          <p class="hint">
            The MakeWork AI Node downloads and runs models on a computer with a graphics card. The desktop app can run one
            itself; on another computer, start the separate download with <code>makework-ai start</code>{" "}
            (<code>--lan</code> to reach it from other computers), then pair with the code it shows.
          </p>
          <Show when={desktop?.aiNode?.host}><HostAiNode /></Show>
          <For each={ownSources().filter((s) => s.aiNode)}>{sourceCard}</For>
          <AddAiNode onAdded={() => void refetch()} />
        </section>
        <section class="ai-panel">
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
        <section class="ai-panel">
          <h3>Models for each role</h3>
          <p class="hint">The model each kind of work uses when a plugin or bot has none of its own picked.</p>
          <RoleFields roles={ownRoles()} models={models() ?? []} onChange={(role, model) => { setOwnRole(role, model); showToast("Saved"); }} />
        </section>
        <Show when={workspaceList().length}>
          <section class="ai-panel">
            <h3>In workspaces</h3>
            <p class="hint">Which AI this device uses in each workspace, also for bots it runs there.</p>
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
      </div>
    </div>
  );
}

export function WorkspaceAiSettings(props: { workspaceId: string }) {
  const manage = () => can(props.workspaceId, "manage_ai");
  const [ai, { mutate }] = createResource(() => props.workspaceId, workspaceAi);
  const [models, { refetch }] = createResource(() => props.workspaceId, (id) => aiModelNames(id).catch((): string[] => []));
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
                whose role has "Use nodes' AI". The keys never leave the node.
              </p>
              <Show when={offers()?.some((o) => o.models.length)} fallback={<p class="hint">No node reached now offers you models.</p>}>
                <div class="ai-roles">
                  <For each={offers()?.filter((o) => o.models.length)}>
                    {(offer) => <><span class="ai-role-label">{offer.name}</span><span class="hint">{offer.models.join(", ")}</span></>}
                  </For>
                </div>
              </Show>
              <div class="ai-roles ai-limit">
                <span class="ai-role-label">Tokens per member per day<span class="hint">Read and written, on the nodes' AI</span></span>
                <input class="mw-input mw-box" type="number" min="0" step="1000" placeholder="No limit" value={limit() ?? ""}
                  aria-label="Tokens per member per day" disabled={!manage()} onChange={(e) => void saveLimit(e.currentTarget.value)} />
              </div>
            </section>
            <section class="ai-panel">
              <h3>Models for each role</h3>
              <p class="hint">For members who use the workspace's AI and have no model of their own set for a role.</p>
              <RoleFields roles={current().roles} models={models() ?? []} disabled={!manage()}
                onChange={(role, model) => void save({ ...current(), roles: { ...current().roles, [role]: model.trim() || undefined } })} />
            </section>
          </div>
        )}
      </Show>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </div>
  );
}
