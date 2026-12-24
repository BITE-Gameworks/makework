// The credits of a timeline beside its export, with those of the files it takes from other channels.
import { Show, createResource } from "solid-js";
import { CreditList } from "../../../ui/Credits";
import type { ChannelContext } from "../../types";
import { Section } from "../design/fields";

// `changes`: anything that differs once the timeline is made with other things, to read them again.
export function TimelineCredits(props: { ctx: ChannelContext; timeline: { id: number; name: string }; changes: string; shown: boolean; fail(e: unknown): void }) {
  const [list] = createResource(
    () => (props.shown && props.ctx.credits ? `${props.timeline.id} ${props.changes}` : null),
    () => props.ctx.credits!(props.timeline.id).catch((e) => void props.fail(e)),
  );
  return (
    <Show when={props.ctx.credits}>
      <Section title="Credits">
        <Show when={list.latest}>{(found) => <CreditList title={props.timeline.name} list={found()} />}</Show>
      </Section>
    </Show>
  );
}
