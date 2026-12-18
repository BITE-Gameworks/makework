import type { JSX } from "solid-js";
import { Icon } from "../theme/icons";

// A view's search or filter field: the search icon, then the text. Styled in views.css (`mw-search`); ui/SearchBox
// is the same field with operator suggestions.
export default function SearchField(props: {
  value: string;
  onInput: (value: string) => void;
  placeholder: string;
  label: string;
  class?: string;
  ref?: (el: HTMLInputElement) => void;
  onKeyDown?: JSX.EventHandler<HTMLInputElement, KeyboardEvent>;
  children?: JSX.Element;
}) {
  return (
    <label class={`mw-search mw-box ${props.class ?? ""}`}>
      <Icon name="search" size={16} />
      <input type="search" ref={props.ref} value={props.value} placeholder={props.placeholder} aria-label={props.label}
        onInput={(e) => props.onInput(e.currentTarget.value)} onKeyDown={props.onKeyDown} />
      {props.children}
    </label>
  );
}
