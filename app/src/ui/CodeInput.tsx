// A 6-digit code from an email or an authenticator app: one cell a digit, drawn over one real field so pasting,
// autofill and the phone's code suggestions work. A whole code submits the form, or calls `onComplete`.
import { For, createSignal } from "solid-js";
import { focusWhenShown } from "./focus";
import "./CodeInput.css";

export const codeLength = 6;

export default function CodeInput(props: {
  value: string;
  onInput: (code: string) => void;
  onComplete?: (code: string) => void;
  label?: string;
  disabled?: boolean;
  focus?: boolean;
}) {
  const [focused, setFocused] = createSignal(false);
  let input!: HTMLInputElement;
  const input_ = (raw: string) => {
    const code = raw.replace(/\D/g, "").slice(0, codeLength);
    const was = props.value;
    input.value = code;
    props.onInput(code);
    if (code.length === codeLength && was.length !== codeLength) {
      if (props.onComplete) props.onComplete(code);
      else input.form?.requestSubmit();
    }
  };
  return (
    <div class="mw-code-input" classList={{ focused: focused(), disabled: props.disabled }}>
      <input ref={(el) => {
        input = el;
        if (props.focus !== false) focusWhenShown(el);
      }} inputMode="numeric" autocomplete="one-time-code" maxLength={codeLength} required spellcheck={false}
        aria-label={props.label ?? "Code"} disabled={props.disabled} value={props.value}
        onInput={(e) => input_(e.currentTarget.value)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} />
      <For each={Array.from({ length: codeLength }, (_, i) => i)}>{(i) => (
        <span class="mw-code-cell mw-box" aria-hidden="true"
          classList={{ current: focused() && i === Math.min(props.value.length, codeLength - 1) }}>{props.value[i] ?? ""}</span>
      )}</For>
    </div>
  );
}
