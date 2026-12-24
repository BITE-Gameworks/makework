// The side panel with the credits of a channel or category, to copy or save when its work is used outside the app.
import { Show, createResource, createSignal } from "solid-js";
import { userMessage } from "../api/client";
import { listCredits } from "../core/creditList";
import { setSidePanel } from "../core/ui";
import type { Channel } from "../core/workspaces";
import { creditSourceFor } from "../plugins/registry";
import { Checkbox } from "../ui/Checkbox";
import { CreditList } from "../ui/Credits";
import InfoPanel from "../ui/InfoPanel";
import type { MenuEntry } from "../ui/contextMenu";

export function creditsEntry(workspaceId: string, name: string, channels: Channel[]): MenuEntry[] {
  const credited = channels.filter((c) => creditSourceFor(c.type));
  return credited.length ? [{
    label: "Export credits", icon: "info",
    action: () => setSidePanel({ title: "Credits", render: () => <ExportCredits workspaceId={workspaceId} name={name} channelIds={credited.map((c) => c.id)} /> }),
  }] : [];
}

function ExportCredits(props: { workspaceId: string; name: string; channelIds: number[] }) {
  const [all, setAll] = createSignal(false);
  const [list] = createResource(() => ({ all: all() }), (want) => listCredits(props.workspaceId, props.channelIds.map((channelId) => ({ channelId })), want.all));
  return (
    <InfoPanel>
      <Checkbox label="Also what isn't used in a timeline" checked={all()} onChange={setAll} />
      <Show when={!list.error} fallback={<p class="warning">{userMessage(list.error)}</p>}>
        <Show when={list.latest} fallback={<span class="mw-spinner" />}>
          {(found) => <CreditList title={props.name} list={found()} where={props.channelIds.length > 1} />}
        </Show>
      </Show>
    </InfoPanel>
  );
}
