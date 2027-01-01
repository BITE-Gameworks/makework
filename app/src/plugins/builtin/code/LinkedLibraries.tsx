// The libraries linked for a language server on this computer: a button with their list, a field for the path of another
// one, and a remove button each. It sits beside the server in the plugin's settings and in the code view's status bar.
import { For, Show, createSignal, onCleanup } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { userMessage } from "../../../api/client";
import { desktop, desktopError } from "../../../core/desktop";
import type { LinkedLibraries as Libraries } from "../../../core/desktopTypes";
import { plural } from "../../../core/plural";
import { formatBytes } from "../../../core/time";
import { Icon } from "../../../theme/icons";
import Collapse from "../../../ui/Collapse";
import Popover from "../../../ui/Popover";
import Skeleton from "../../../ui/Skeleton";
import { serverLanguages } from "./settings";
import "./LinkedLibraries.css";

const exampleFolder = desktop?.platform === "win32" ? "C:\\libs\\" : "~/libs/";

function describeStandard(standard: NonNullable<Libraries["standard"]>): string {
  const size = standard.size === null ? "" : formatBytes(standard.size);
  if (standard.by === "compiler") return `From this computer's compiler${size && `. The downloaded copy (${size}) isn't used`}`;
  return standard.by === "app" ? `Downloaded by the app, ${size}` : "Not on this computer";
}

function describeHeld(holds: Libraries["linked"][number]["holds"]): string {
  if (holds === null) return "Not there any more";
  if (holds === "unseen") return "Outside your home folder";
  if (holds === "terminals") return "Outside your home folder: only terminals find it";
  if ("names" in holds) return holds.names.join(", ") + (holds.more ? ` and ${holds.more} more` : "");
  return holds.folders ? plural(holds.folders, "header folder") : "The compiler finds it by itself";
}

export default function LinkedLibraries(props: { serverId: string; label: string }) {
  const bridge = desktop!.code!;
  const texts = () => serverLanguages[props.serverId].libraries!;
  const [open, setOpen] = createSignal(false);
  const [list, setList] = createStore<Libraries>({ standard: null, linked: [] });
  const [loaded, setLoaded] = createSignal(false);
  const [typed, setTyped] = createSignal("");
  const [error, setError] = createSignal("");
  // What is being done: a row's id or path, or "link".
  const [busy, setBusy] = createSignal<string | null>(null);
  let input!: HTMLInputElement;

  let asked = 0;
  const load = async () => {
    const mine = ++asked;
    try {
      const next = await bridge.libraries.list(props.serverId);
      if (mine !== asked) return;
      setList("standard", next.standard);
      setList("linked", reconcile(next.linked, { key: "path" }));
      setLoaded(true);
    } catch (e) {
      if (mine === asked) setError(userMessage(desktopError(e)));
    }
  };
  void load();
  onCleanup(bridge.libraries.onChange((serverId) => {
    if (serverId === props.serverId) void load();
  }));

  const act = async (what: string, work: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(what);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(userMessage(desktopError(e)));
    }
    setBusy(null);
  };
  const link = () => act("link", async () => {
    if (await bridge.libraries.link(props.serverId, typed())) setTyped("");
  });
  const remove = (path: string) => act(path, async () => {
    await bridge.libraries.unlink(props.serverId, path);
    input.focus();
  });
  const count = () => list.linked.length + (list.standard?.by ? 1 : 0);

  return (
    <span class="code-libraries">
      <button type="button" class="mw-button mw-box" aria-expanded={open()} title={`Libraries that ${props.label} finds in every code channel on this computer`}
        onClick={() => {
          setOpen(!open());
          if (open()) void load();
        }}>
        <Icon name="link" />Libraries<Show when={count()}><span class="code-libraries-count">{count()}</span></Show>
      </button>
      <Popover open={open()} onClose={() => setOpen(false)} label={`Libraries for ${props.label}`} placement="above" align="end">
        <div class="code-libraries-panel">
          <Show when={loaded()} fallback={<Skeleton kind="line" />}>
            <ul class="code-libraries-list mw-scroll-fade" tabIndex={0} aria-label="Linked libraries">
              <Show when={list.standard}>{(standard) => {
                const working = () => standard().installing || busy() === standard().id;
                return (
                  <li>
                    <div class="code-library-about">
                      <span class="code-library-name">C++ standard library</span>
                      <span class="code-library-detail">{describeStandard(standard())}</span>
                    </div>
                    <Show when={!working()} fallback={<span class="mw-spinner" role="status" aria-label="Working" />}>
                      <Show when={standard().size !== null}>
                        <button type="button" class="icon-button" title="Remove the app's copy" aria-label="Remove the app's copy of the C++ standard library" disabled={!!busy()}
                          onClick={() => void act(standard().id, () => bridge.uninstallServer(standard().id))}><Icon name="close" size={16} /></button>
                      </Show>
                      <Show when={!standard().by && standard().from}>
                        <button type="button" class="mw-button mw-box" title={`Downloads ${standard().from}`} disabled={!!busy()}
                          onClick={() => void act(standard().id, () => bridge.installServer(standard().id))}>Add</button>
                      </Show>
                    </Show>
                  </li>
                );
              }}</Show>
              <For each={list.linked}>{(library) => (
                <li class="mw-fade-in">
                  <div class="code-library-about">
                    <span class="code-library-name">{library.name}</span>
                    <span class="code-library-detail" title={library.path}>{library.shown}</span>
                    <span class="code-library-detail" classList={{ gone: library.holds === null }}>{describeHeld(library.holds)}</span>
                  </div>
                  <button type="button" class="icon-button" title="Remove from the list. Its files stay." aria-label={`Remove ${library.name}`} disabled={!!busy()}
                    onClick={() => void remove(library.path)}><Icon name="close" size={16} /></button>
                </li>
              )}</For>
              <Show when={!count() && !list.standard}><li class="code-library-detail">No libraries yet.</li></Show>
            </ul>
          </Show>
          <form class="code-libraries-add" onSubmit={(e) => {
            e.preventDefault();
            if (typed().trim()) void link();
          }}>
            <input ref={input} class="mw-input mw-box" value={typed()} placeholder={`Path, e.g. ${exampleFolder}${texts().example}`} aria-label="Path to a library" spellcheck={false}
              onInput={(e) => setTyped(e.currentTarget.value)} />
            <button type="button" class="icon-button" title="Choose a folder" aria-label="Choose a folder" disabled={!!busy()}
              onClick={() => void act("link", () => bridge.libraries.pick(props.serverId))}><Icon name="folder" size={16} /></button>
            <button type="submit" class="mw-button mw-box primary" disabled={!!busy() || !typed().trim()}>Link</button>
          </form>
          <Collapse open={!!error()}><p class="code-libraries-error" role="alert">{error()}</p></Collapse>
          <p class="code-library-detail">{texts().hint} New terminals and runs find it too.</p>
        </div>
      </Popover>
    </span>
  );
}
