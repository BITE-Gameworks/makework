import { Show } from "solid-js";
import { IconImage } from "../../../ui/IconSearch";
import type { ObjectType } from "./model";

// A type's icon in its color, or a dot of its color when it has no icon.
export default function TypeMark(props: { type?: ObjectType; size?: number }) {
  const color = () => props.type?.color || "var(--mw-text-disabled)";
  return (
    <Show when={props.type?.iconSvg} fallback={<span class="objects-dot" style={{ background: color() }} />}>
      <span class="objects-type-icon" style={{ color: props.type!.color || undefined }}>
        <IconImage name={props.type!.icon} svg={props.type!.iconSvg} size={props.size ?? 14} />
      </span>
    </Show>
  );
}
