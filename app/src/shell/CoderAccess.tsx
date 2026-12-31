// Over the workspace console: what keeps coding agents here from the workspace (no Coding agent bot served on this
// computer, or a permission an agent asked for), with the fix for members who manage bots and a way to ask for others.
import { For, Show, createEffect, createResource, createSignal, untrack } from "solid-js";
import { Icon } from "../theme/icons";
import {
  addCoder, askManagers, coderRequested, coderSetup, dropCoderRequest, dropRequest, grantPermission, hostCoderHere, managesBots, permissionRequests,
  servedCoders, type CoderSetup, type PermissionRequest,
} from "../agents/coderAccess";
import { offerConnector } from "../agents/connector";
import { showToast } from "../core/notices";
import { terminals } from "../plugins/builtin/code/terminals";
import { consolePlace } from "./consoles";

function Bar(props: { text: string; children: import("solid-js").JSX.Element; onDismiss?: () => void }) {
  return (
    <div class="mw-notice mw-box info coder-access" role="status">
      <Icon name="info" size={16} />
      <span class="mw-notice-text">{props.text}</span>
      {props.children}
      <Show when={props.onDismiss}>
        <button class="icon-button" title="Dismiss" aria-label="Dismiss" onClick={() => props.onDismiss!()}><Icon name="close" size={14} /></button>
      </Show>
    </div>
  );
}

export default function CoderAccess(props: { workspaceId: string }) {
  const [busy, setBusy] = createSignal(false);
  const [hidden, setHidden] = createSignal(false);
  const missing = () => servedCoders(props.workspaceId).length === 0;
  const [setup, { refetch }] = createResource(() => missing() || null, () => coderSetup(props.workspaceId));
  offerConnector(props.workspaceId);
  const act = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await work();
      if (done) showToast(done);
      void refetch();
    } catch (e) {
      showToast((e as Error)?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  const ask = (text: string) => act(() => askManagers(props.workspaceId, text), "Asked the members who manage bots in chat.");

  const setupText = () => `${coderRequested(props.workspaceId) ? "An agent asks for a Coder. " : ""}${problem()}`;
  const problem = () => {
    const s = setup();
    if (!s) return "";
    const name = "row" in s ? String(s.row.nickname) : "";
    return s.kind === "none" ? "Coding agents here can't reach the workspace: it has no Coding agent bot."
      : s.kind === "off" ? `Coding agents here can't reach the workspace: the Coding agent bot ${name} is off.`
      : s.kind === "free" ? `Coding agents here can't reach the workspace yet. The Coding agent bot ${name} is free.`
      : `Coding agents here can't reach the workspace: the Coding agent bot ${name} runs on another computer.`;
  };
  const fixSetup = () => {
    const s = setup();
    if (!s) return;
    if (s.kind !== "off" && s.kind !== "free") void act(() => addCoder(props.workspaceId), "Added a Coding agent bot. Agents here get its tools in a moment.");
    else moveHere(s.row);
  };
  const moveHere = (row: Extract<CoderSetup, { row: unknown }>["row"]) =>
    void act(() => hostCoderHere(props.workspaceId, row), `${String(row.nickname)} runs here now. Agents here get its tools in a moment.`);
  // A coding agent that starts here takes a free one.
  const agentRuns = () => (terminals[consolePlace(props.workspaceId)] ?? []).some((t) => t.running && t.agent);
  let took = false;
  createEffect(() => {
    const s = setup();
    if (took || !agentRuns() || s?.kind !== "free" || !managesBots(props.workspaceId)) return;
    took = true;
    untrack(() => moveHere(s.row));
  });
  const elsewhere = () => { const s = setup(); return s?.kind === "elsewhere" ? s : null; };
  const grant = (request: PermissionRequest) =>
    void act(() => grantPermission(props.workspaceId, request), `${request.botName} has ${request.permission} now.`);

  return (
    <>
      <Show when={missing() && setup() && setup()!.kind !== "starting" && (!hidden() || coderRequested(props.workspaceId))}>
        <Bar text={setupText()} onDismiss={() => { setHidden(true); dropCoderRequest(props.workspaceId); }}>
          <Show when={managesBots(props.workspaceId)} fallback={
            <button class="mw-button" disabled={busy()} onClick={() => void ask(`Could you set up a Coding agent bot hosted on my computer, so coding agents in my console can work in the workspace? ${setupText()}`)}>
              Ask someone with permissions
            </button>
          }>
            {/* Moving a bot takes it from whoever uses it there, so one of their own comes first. */}
            <Show when={elsewhere()}>{(s) =>
              <button class="mw-button" disabled={busy()} onClick={() => moveHere(s().row)}>Move it to this computer</button>
            }</Show>
            <button class="mw-button primary" disabled={busy()} onClick={fixSetup}>
              {setup()!.kind === "free" ? "Use it on this computer" : setup()!.kind === "off" ? "Run it on this computer" : elsewhere() ? "Add one for this computer" : "Add a Coding agent bot"}
            </button>
          </Show>
        </Bar>
      </Show>
      <For each={permissionRequests(props.workspaceId)}>{(request) =>
        <Bar text={`${request.botName} asks for ${request.permission}${request.reason ? `: ${request.reason}` : "."}`} onDismiss={() => dropRequest(props.workspaceId, request)}>
          <Show when={managesBots(props.workspaceId)} fallback={
            <button class="mw-button" disabled={busy()} onClick={() => void ask(`Could you give the bot ${request.botName} the permission ${request.permission}? ${request.reason}`)}>
              Ask someone with permissions
            </button>
          }>
            <button class="mw-button primary" disabled={busy()} onClick={() => grant(request)}>Grant</button>
          </Show>
        </Bar>
      }</For>
    </>
  );
}
