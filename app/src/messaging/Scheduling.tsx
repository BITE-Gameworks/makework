// Sending later from the message box: the clock button with its times, and the messages waiting to go.
import Notice from "../ui/Notice";
import { For, Show, createSignal } from "solid-js";
import { userMessage } from "../api/client";
import { formatWhen, localDateTimeInput, now } from "../core/time";
import { decodeEmoji } from "../markdown/emoji";
import { Icon } from "../theme/icons";
import Popover from "../ui/Popover";
import { focusWhenShown } from "../ui/focus";
import { cancelScheduled, scheduledIn, sendScheduledNow } from "./scheduled";
import "./scheduling.css";

const at = (days: number, hour: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
};
const nextMonday = () => at(((8 - new Date().getDay()) % 7) || 7, 9);

function choices(): { label: string; at: number }[] {
  const hour = Date.now() + 3_600_000;
  return [
    { label: "In 1 hour", at: Math.ceil(hour / 300_000) * 300_000 },
    ...(new Date().getHours() < 17 ? [{ label: "This evening", at: at(0, 18) }] : []),
    { label: "Tomorrow morning", at: at(1, 9) },
    { label: "Monday morning", at: nextMonday() },
  ];
}

export function ScheduleButton(props: { disabled: boolean; note: string; onPick: (at: number) => Promise<boolean> }) {
  const [open, setOpen] = createSignal(false);
  const [custom, setCustom] = createSignal("");
  const pick = async (time: number) => {
    if (await props.onPick(time)) setOpen(false);
  };
  return (
    <div class="mw-popover-anchor">
      <button type="button" class="icon-button" classList={{ on: open() }} title="Send later" aria-label="Send later" aria-expanded={open()}
        disabled={props.disabled} onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (!open()) setCustom(localDateTimeInput(new Date(at(1, 9))));
          setOpen(!open());
        }}>
        <Icon name="schedule" />
      </button>
      <Popover open={open()} onClose={() => setOpen(false)} label="Send later" placement="above" align="end">
        <div class="schedule-picker">
          <For each={choices()}>{(choice) => (
            <button type="button" class="mw-menu-item" onClick={() => void pick(choice.at)}>
              <span>{choice.label}</span><span class="muted">{formatWhen(choice.at)}</span>
            </button>
          )}</For>
          <form class="schedule-custom" onSubmit={(e) => {
            e.preventDefault();
            const time = new Date(custom()).getTime();
            if (Number.isFinite(time)) void pick(time);
          }}>
            <input class="mw-input mw-box" type="datetime-local" value={custom()} min={localDateTimeInput(new Date())} aria-label="Send at"
              ref={focusWhenShown} onInput={(e) => setCustom(e.currentTarget.value)} />
            <button type="submit" class="mw-button primary mw-box" disabled={!custom()}>Schedule</button>
          </form>
          <p class="hint">{props.note}</p>
        </div>
      </Popover>
    </div>
  );
}

// The messages scheduled in this place, soonest first: send one now, edit it (back into the box) or cancel it.
export function ScheduledList(props: { place: string; onEdit: (text: string) => void }) {
  const [error, setError] = createSignal("");
  const run = async (action: () => Promise<void>) => {
    try {
      await action();
      setError("");
    } catch (e) {
      setError(userMessage(e));
    }
  };
  return (
    <Show when={scheduledIn(props.place).length > 0}>
      <ul class="scheduled-list mw-fade-in" aria-label="Scheduled messages">
        <For each={scheduledIn(props.place)}>{(message) => (
          <li class="scheduled-item mw-box mw-fade-in">
            <Icon name="schedule" size={14} />
            <span class="scheduled-when" title={new Date(message.at).toLocaleString()}>
              {message.at <= now() ? "Sending..." : formatWhen(message.at)}
            </span>
            <span class="scheduled-text">{decodeEmoji(message.text)}</span>
            <Show when={message.error}><span class="warning scheduled-error" title={message.error}>Not sent yet</span></Show>
            <button type="button" class="icon-button" title="Send now" aria-label="Send now" onClick={() => void run(() => sendScheduledNow(message.id))}>
              <Icon name="send" size={14} />
            </button>
            <button type="button" class="icon-button" title="Edit" aria-label="Edit scheduled message"
              onClick={() => void run(async () => props.onEdit(await cancelScheduled(message.id)))}>
              <Icon name="rename" size={14} />
            </button>
            <button type="button" class="icon-button" title="Cancel" aria-label="Cancel scheduled message"
              onClick={() => void run(async () => void await cancelScheduled(message.id))}>
              <Icon name="close" size={14} />
            </button>
          </li>
        )}</For>
      </ul>
      <Notice message={error()} onDismiss={() => setError("")} />
    </Show>
  );
}
