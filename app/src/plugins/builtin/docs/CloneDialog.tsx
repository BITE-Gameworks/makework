import { For, Show, createSignal, onCleanup } from "solid-js";
import { userMessage } from "../../../api/client";
import { Icon } from "../../../theme/icons";
import Dialog from "../../../ui/Dialog";
import Notice from "../../../ui/Notice";
import Select from "../../../ui/Select";
import { lookAt, mostPages, usualPages, type Look, type WebPages } from "./clone/clone";
import { pageKey, type CloneScope } from "./clone/scope";
import type { SavedSite } from "./sites";
import "./sites.css";

const limits = [usualPages, 1000, mostPages].map((value) => ({ value, label: `Up to ${value.toLocaleString()} pages` }));
const about: Record<CloneScope, string> = { page: "Only this page", section: "This part of the site", site: "The whole site" };

// Asks for a link, reads its page, and lets the person choose how much of its site to clone.
export default function CloneDialog(props: {
  open: boolean; webPages: WebPages; sites: readonly SavedSite[];
  onClose: () => void;
  // `replaces`: the saved site it is a newer copy of.
  onClone: (look: Look, options: { scope: CloneScope; limit: number; replaces?: number }) => void;
}) {
  return <Dialog open={props.open} title="Clone documentation" onClose={props.onClose}><CloneForm {...props} /></Dialog>;
}

function CloneForm(props: Parameters<typeof CloneDialog>[0]) {
  const [link, setLink] = createSignal("");
  const [look, setLook] = createSignal<Look | null>(null);
  const [looking, setLooking] = createSignal(false);
  const [error, setError] = createSignal("");
  const [scope, setScope] = createSignal<CloneScope>("section");
  const [limit, setLimit] = createSignal(usualPages);
  let asked = 0;
  onCleanup(() => { asked++; });

  const change = (text: string) => {
    asked++;
    setLink(text);
    setLook(null);
    setLooking(false);
  };
  const read = async () => {
    const mine = ++asked;
    setError("");
    setLooking(true);
    try {
      const found = await lookAt(props.webPages, link());
      if (mine !== asked) return;
      setLook(found);
      setScope(found.choices.some((c) => c.scope === "section") ? "section" : "site");
    } catch (e) {
      if (mine === asked) setError(userMessage(e));
    } finally {
      if (mine === asked) setLooking(false);
    }
  };
  const known = () => look()?.choices.find((c) => c.scope === scope())?.known ?? 0;
  const saved = () => {
    const url = look()?.page.url;
    return url ? props.sites.find((site) => site.scope === scope() && pageKey(site.url) === pageKey(url)) : undefined;
  };
  const submit = (e: SubmitEvent) => {
    e.preventDefault();
    const found = look();
    if (!found) return void read();
    props.onClone(found, { scope: scope(), limit: limit(), replaces: saved()?.id });
  };

  return (
    <form class="docs-clone" onSubmit={submit}>
      <label class="docs-clone-link">
        <span>Link to the documentation</span>
        <input class="mw-input mw-box" type="text" inputmode="url" spellcheck={false} autocomplete="off" placeholder="https://react.dev/learn" value={link()} onInput={(e) => change(e.currentTarget.value)} />
      </label>
      <Notice message={error()} onDismiss={() => setError("")} />
      <Show when={look()} fallback={<p class="hint">The app copies its pages into this channel, so everyone here can read them without a connection.</p>}>
        {(found) => (
          <div class="docs-clone-found mw-fade-in">
            <p class="docs-clone-title"><Icon name="globe" size={16} /> <b>{found().siteTitle}</b></p>
            <div class="docs-clone-choices" role="radiogroup" aria-label="How much to clone">
              <For each={found().choices}>
                {(choice) => (
                  <button type="button" class="mw-choice docs-clone-choice mw-box" classList={{ active: scope() === choice.scope }} role="radio" aria-checked={scope() === choice.scope}
                    onClick={() => setScope(choice.scope)}>
                    <span class="docs-clone-choice-text"><b>{about[choice.scope]}</b><span>{choice.scope === "page" ? found().title : choice.name}</span></span>
                    <Show when={choice.scope !== "page"}><span class="docs-clone-count">{choice.known.toLocaleString()} found so far</span></Show>
                  </button>
                )}
              </For>
            </div>
            <Show when={scope() !== "page"}>
              <Select class="docs-clone-limit" label="Most pages to clone" value={limit()} options={limits} onChange={setLimit} />
            </Show>
            <Show when={scope() !== "page" && known() > limit()}><p class="hint">There are more pages than that. The ones closest to your link are taken first.</p></Show>
            <Show when={found().scripted}><p class="hint">This site only shows its text once its scripts ran, so each page is opened in a hidden window. That takes longer.</p></Show>
            <Show when={saved()}><p class="hint">It is already saved here. Cloning it again replaces that copy.</p></Show>
            <p class="hint">Scripts don't run in the copy: tabs and live examples only work in its Live view.</p>
          </div>
        )}
      </Show>
      <div class="docs-clone-buttons">
        <button type="button" class="mw-button mw-box" onClick={() => props.onClose()}>Cancel</button>
        <button type="submit" class="mw-button primary mw-box" disabled={looking() || !link().trim()}>
          <Show when={looking()}><span class="mw-spinner" /></Show>
          {looking() ? "Reading the page..." : !look() ? "Continue" : saved() ? "Update the copy" : "Clone"}
        </button>
      </div>
    </form>
  );
}
