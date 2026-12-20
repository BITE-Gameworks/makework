// A titled section of a side panel (design, paint, sound): folds from its title, remembered on this device by title.
// `fixed` keeps it open, for a panel's only section.
import { Show, createSignal, type JSX } from "solid-js";
import { readJson, writeJson } from "../core/storage";
import { Icon } from "../theme/icons";

export default function PanelSection(props: { title: string; children: JSX.Element; actions?: JSX.Element; fixed?: boolean }) {
  const key = "design.section." + props.title;
  const [closed, setClosed] = createSignal<boolean>(!props.fixed && readJson(key, false));
  return (
    <section class="design-section" data-section={props.title}>
      <header class="design-section-title">
        <Show when={!props.fixed} fallback={<span>{props.title}</span>}>
          <button class="design-disclosure" aria-expanded={!closed()} onClick={() => writeJson(key, setClosed(!closed()))}>
            <Icon name={closed() ? "collapsed" : "expanded"} size={14} />{props.title}
          </button>
        </Show>
        {props.actions}
      </header>
      {/* Hidden rather than unmounted, so work inside (a picture being made) carries on while folded. */}
      <div class="design-section-body" style={{ display: closed() ? "none" : "contents" }}>{props.children}</div>
    </section>
  );
}
