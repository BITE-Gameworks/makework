import { Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import Popover from "./Popover";
import "./ConfirmPrompt.css";

interface ConfirmProps {
  open: boolean;
  anchor?: HTMLElement;
  question: string;
  confirmLabel: string;
  word?: string;
  onConfirm: () => void;
  onCancel: () => void;
  // A choice that goes with the answer (a checkbox), between the question and the buttons.
  children?: JSX.Element;
}

export default function ConfirmPrompt(props: ConfirmProps) {
  const [typed, setTyped] = createSignal("");
  const anchor = createMemo<HTMLElement | undefined>((previous) => {
    if (!props.open) return previous;
    const active = document.activeElement;
    return props.anchor ?? (active instanceof HTMLElement && active !== document.body ? active : undefined);
  });
  const question = createMemo((previous: string) => props.open ? props.question : previous, "");
  const label = createMemo((previous: string) => props.open ? props.confirmLabel : previous, "");
  const allowed = () => props.word === undefined || typed() === props.word;
  let confirm!: HTMLButtonElement;
  let input: HTMLInputElement | undefined;

  createEffect(() => {
    if (!props.open) return setTyped("");
    // The popover is hidden until its first placement.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => (input ?? confirm).focus({ preventScroll: true }));
    });
    onCleanup(() => cancelAnimationFrame(frame));
  });

  return (
    <Popover open={props.open} anchor={anchor()} role="alertdialog" label={question()} onClose={props.onCancel}>
      <div class="mw-confirm" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key !== "Tab") return;
        const stops = [...e.currentTarget.querySelectorAll<HTMLElement>("input, button:not(:disabled)")];
        const [first, last] = [stops[0], stops.at(-1)];
        if (e.target === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        }
      }}>
        <p>{question()}</p>
        <Show when={props.word !== undefined}>
          <label>
            <span>Type <code>{props.word}</code> to confirm</span>
            <input ref={input} class="mw-input mw-box" value={typed()} onInput={(e) => setTyped(e.currentTarget.value)}
              autocomplete="off" onKeyDown={(e) => {
                if (e.key === "Enter" && !e.isComposing && allowed()) props.onConfirm();
              }} />
          </label>
        </Show>
        {props.children}
        <div class="mw-confirm-buttons">
          <button class="mw-button mw-box" type="button" onClick={() => {
            anchor()?.focus({ preventScroll: true });
            props.onCancel();
          }}>Cancel</button>
          <button ref={confirm} class="mw-button mw-box mw-confirm-yes" type="button" disabled={!allowed()}
            onClick={() => props.onConfirm()}>{label()}</button>
        </div>
      </div>
    </Popover>
  );
}
