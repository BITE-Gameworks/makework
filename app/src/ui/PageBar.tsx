// The parts of the bar over a web page (a search result, a saved site): its buttons and its address. A view puts them in
// its `view-header`, with its own tools after them.
import { Show } from "solid-js";
import { addressParts } from "../core/addresses";
import { Icon } from "../theme/icons";
import "./PageBar.css";

export function PageButtons(props: {
  onBack: () => void; onForward: () => void; onReload?: () => void;
  backLabel?: string; canGoBack?: boolean; canGoForward: boolean; reloading?: boolean;
}) {
  return (
    <div class="view-tools mw-box">
      <button class="icon-button" title={props.backLabel ?? "Back"} aria-label="Back" disabled={props.canGoBack === false} onClick={() => props.onBack()}><Icon name="back" /></button>
      <button class="icon-button" title="Forward" aria-label="Forward" disabled={!props.canGoForward} onClick={() => props.onForward()}><Icon name="forward" /></button>
      <Show when={props.onReload}>
        <button class="icon-button" title="Reload" aria-label="Reload" disabled={props.reloading} onClick={() => props.onReload!()}><Icon name="refresh" /></button>
      </Show>
    </div>
  );
}

export function PageAddress(props: { url: string; loading?: boolean }) {
  const address = () => addressParts(props.url);
  return (
    <div class="view-tools mw-box page-bar-address" title={props.url}>
      <Show when={props.loading} fallback={<Icon name="globe" size={16} />}><span class="mw-spinner" role="status" aria-label="Loading" /></Show>
      <span class="page-bar-url"><b>{address().site}</b>{address().rest}</span>
    </div>
  );
}
