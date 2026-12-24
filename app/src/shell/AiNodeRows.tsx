// AI Nodes in Workspace settings > Nodes: this device's own, each with a checkbox that shares it with the workspace, and
// the ones other members share (p2p/memberAi.ts).
import { For, Show, createResource, createSignal, onCleanup } from "solid-js";
import { aiNodeApi } from "../core/ai/aiNode";
import { allowSharer, readSharers, sharedSources, sourceName } from "../core/ai/sharing";
import { aiEnabled, ownSources, setSourceShared, sharedSourceIds, type AiSource } from "../core/ai/settings";
import { member, myId } from "../core/members";
import { can } from "../core/roles";
import { openSettings, workspacePage } from "../core/ui";
import { workspaceApi } from "../core/workspaces";
import { aiSharers, type AiSharer } from "../p2p/memberAi";
import { Icon } from "../theme/icons";
import ModelsAndHardware from "./ModelsAndHardware";
import AiBadge from "../ui/AiBadge";
import Avatar from "../ui/Avatar";
import { Checkbox } from "../ui/Checkbox";

export type AiNodes = ReturnType<typeof createAiNodes>;
type Run = (action: () => Promise<unknown>) => Promise<void>;

// Called in the page's setup; `allowed` is undefined until read.
export function createAiNodes(workspaceId: string) {
  const [allowed, { refetch }] = createResource(() => readSharers(workspaceId).catch((): number[] => []));
  onCleanup(workspaceApi(workspaceId).plugin("workspace").onEvent(() => void refetch()));
  const isAllowed = (user: number) => allowed.latest?.includes(user) ?? false;
  // This member's other devices are among them: they need no permission.
  const sharers = () => (aiEnabled() ? aiSharers(workspaceId) : []);
  const usable = (s: AiSharer) => s.user === myId(workspaceId) || isAllowed(s.user);
  const sharing = () => new Set([
    ...aiSharers(workspaceId).map((s) => s.user), ...(sharedSources(workspaceId).length ? [myId(workspaceId)] : []),
  ].filter((user) => user !== null && isAllowed(user)));
  return {
    // Whether a member shares an AI Node the workspace uses, for their badge on the globe.
    sharedBy: (user: number) => aiEnabled() && sharing().has(user),
    own: () => (aiEnabled() ? ownSources().filter((s) => s.aiNode) : []),
    waiting: () => sharers().filter((s) => !usable(s)),
    shared: () => sharers().filter(usable),
    isAllowed,
  };
}

const gb = (bytes: number) => `${Math.round(bytes / 1024 ** 3)} GB`;
const modelCount = (count: number) => `${count} ${count === 1 ? "model" : "models"}`;

export function OwnAiNodeRow(props: { workspaceId: string; source: AiSource; allowed: boolean; run: Run }) {
  const [status] = createResource(() => props.source, (source) => aiNodeApi(source).status().catch(() => null));
  const shared = () => sharedSourceIds(props.workspaceId).includes(props.source.id);
  const manage = () => can(props.workspaceId, "manage_ai");
  const me = () => myId(props.workspaceId);
  const facts = () => {
    const s = status();
    if (!s) return "";
    const [gpu] = s.hardware.gpus;
    return [gpu ? `${gpu.name}, ${gb(gpu.memory)}` : "no graphics card", modelCount(s.models.length + (s.images?.length ?? 0))].join(" · ");
  };
  const share = (on: boolean) => props.run(async () => {
    setSourceShared(props.workspaceId, props.source.id, on);
    const user = me();
    if (on && manage() && !props.allowed && user !== null) await allowSharer(props.workspaceId, user, true);
  });
  return (
    <li class="workspace-member node-row own-ai-node">
      <span class="node-ai-icon"><Icon name="bot" size={20} /></span>
      <div class="workspace-member-names node-names">
        <span>
          {sourceName(props.source)} <AiBadge />
          <span class="node-dot" classList={{ online: !!status() }} aria-hidden="true" />
        </span>
        <span class="hint">{status.loading ? "Checking..." : status() ? "Yours, online" : "Yours, not reached now"}</span>
      </div>
      <div class="node-facts">
        <Show when={facts()}><span>{facts()}</span></Show>
        <Checkbox label="Share with this workspace" checked={shared()} onChange={(on) => void share(on)} />
        <Show when={shared() && !props.allowed}><span>Waiting for a member with "Manage AI" to allow it</span></Show>
        <Show when={shared()}>
          <span class="hint">Members whose role has "Use nodes' AI" can use its models while this app runs. What they ask goes through this device.</span>
        </Show>
      </div>
      <button class="icon-button own-ai-node-settings" title="AI settings" aria-label="AI settings" onClick={() => openSettings("ai")}>
        <Icon name="settings" />
      </button>
      <ModelsAndHardware sourceId={props.source.id} from={workspacePage(props.workspaceId, "nodes")} />
    </li>
  );
}

export function SharedAiNodeRow(props: { workspaceId: string; sharer: AiSharer; allowed: boolean; run: Run }) {
  const who = () => member(props.workspaceId, props.sharer.user);
  const mine = () => props.sharer.user === myId(props.workspaceId);
  const [busy, setBusy] = createSignal(false);
  const allow = async (on: boolean) => {
    setBusy(true);
    await props.run(() => allowSharer(props.workspaceId, props.sharer.user, on));
    setBusy(false);
  };
  return (
    <li class="workspace-member node-row">
      <Avatar user={who()} size={32} />
      <div class="workspace-member-names node-names">
        <span>
          {props.sharer.names.join(", ")} <AiBadge />
          <span class="node-dot online" aria-hidden="true" />
        </span>
        <span class="hint">{mine() ? "Shared from another of your devices" : `Shared by ${who().displayName}`}</span>
      </div>
      <div class="node-facts">
        <span>{mine() ? "Used on your devices" : props.allowed ? "Used for members whose role has \"Use nodes' AI\"" : "Its owner can read what members ask it, and its answers drive agents."}</span>
      </div>
      <Show when={!mine() && can(props.workspaceId, "manage_ai")}>
        <div class="workspace-member-actions">
          <button class="mw-button mw-box" classList={{ primary: !props.allowed }} disabled={busy()} onClick={() => void allow(!props.allowed)}>
            {props.allowed ? "Stop using" : "Authorize"}
          </button>
        </div>
      </Show>
    </li>
  );
}

export function SharedAiNodeRows(props: { workspaceId: string; sharers: AiSharer[]; allowed: boolean; run: Run }) {
  return <For each={props.sharers}>{(sharer) => <SharedAiNodeRow workspaceId={props.workspaceId} sharer={sharer} allowed={props.allowed} run={props.run} />}</For>;
}
