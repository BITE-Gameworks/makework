// Settings > AI, Other programs (desktop app): lets OpenCode and other programs on this computer use every language model
// this app reaches, its workspaces' included (core/ai/programs.ts).
import { For, Show, createResource, createSignal } from "solid-js";
import { aiProgramModels, type ProgramModel } from "../core/ai";
import { agentContext, openCodeSettings } from "../core/ai/programSettings";
import { allowPrograms, programAccess } from "../core/ai/programs";
import { copyText } from "../core/clipboard";
import { detailedMessage } from "../api/client";
import Collapse from "../ui/Collapse";
import Disclosure from "../ui/Disclosure";
import { Switch } from "../ui/Switch";

const marks = (model: ProgramModel) => [
  model.from,
  ...(model.old ? ["needs an update of MakeWork there"] : []),
  ...(model.context === null ? [] : model.context < agentContext ? [`context of ${model.context}, too small for coding agents (${agentContext})`] : [`context of ${model.context}`]),
].join(", ");

export default function ProgramModels() {
  const [error, setError] = createSignal("");
  const [open, setOpen] = createSignal(false);
  const [models, { refetch }] = createResource(() => !!programAccess(), () => aiProgramModels().catch(() => []));
  const work = async (what: () => Promise<unknown>) => {
    setError("");
    await what().catch((e) => setError(detailedMessage(e)));
  };
  // Asked for again, so settings copied after a node came back hold its models too.
  const settings = async () => openCodeSettings({ name: "MakeWork", url: programAccess()!.url, token: programAccess()!.token },
    (await refetch() ?? []).map((m) => ({ id: m.id, name: `${m.model} (${m.from})`, context: m.context })));
  return (
    <section>
      <h3>Other programs</h3>
      <Switch label="Let programs on this computer use these models" checked={!!programAccess()} onChange={(on) => void work(() => allowPrograms(on))} />
      <p class="hint">
        For OpenCode and other programs that take an OpenAI-compatible server: every language model of yours and your workspaces',
        while MakeWork runs. Turning it off makes the token useless.
      </p>
      <Collapse open={!!programAccess()}>
        <div class="ai-node-search-on">
          <p class="ai-node-path">{programAccess()?.url}</p>
          <div class="ai-node-row">
            <button class="mw-button mw-box" onClick={() => void copyText(programAccess()!.url, "Address copied")}>Copy address</button>
            <button class="mw-button mw-box" onClick={() => void copyText(programAccess()!.token, "Token copied")}>Copy token</button>
            <button class="mw-button mw-box" onClick={() => void work(async () => copyText(await settings(), "Settings copied"))}>Copy for OpenCode</button>
          </div>
          <p class="hint">
            OpenCode's settings go in opencode.json, in ~/.config/opencode or a project's folder. If it has providers already, add
            only the "makework" one to them. Copy them again when the models change.
          </p>
          <Show when={models()?.length} fallback={<Show when={!models.loading}><span class="hint">No source offers a language model now.</span></Show>}>
            <Disclosure class="ai-check-toggle" open={open()} onToggle={() => setOpen(!open())}>{models()!.length} {models()!.length === 1 ? "model" : "models"}</Disclosure>
            <Collapse open={open()}>
              <ul class="ai-check-models" aria-label="Models for other programs" tabIndex={0}>
                <For each={models()}>{(model) => <li>{model.model} <span class="hint">{marks(model)}</span></li>}</For>
              </ul>
            </Collapse>
          </Show>
        </div>
      </Collapse>
      <Show when={error()}><p class="warning">{error()}</p></Show>
    </section>
  );
}
