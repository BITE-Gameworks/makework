// A file outside the channel, shown read only over the editor where go to definition leads: an installed package's
// types in the run folder, or one of TypeScript's own libraries, as VS Code opens them. It keeps its real address, so
// going to definitions from inside it works too.
import { Show, createSignal, onCleanup, onMount } from "solid-js";
import { Icon } from "../../../theme/icons";
import { dialogOpen } from "../../../ui/Dialog";
import Notice from "../../../ui/Notice";
import Skeleton from "../../../ui/Skeleton";
import { createEditor, type CodeEditor } from "./editor";

export interface OutsideTarget {
  uri: string;
  // Where it is, as people read it: "node_modules/fake-lib/lib/index.d.ts".
  label: string;
  name: string;
  line: number;
  column: number;
  read(): Promise<string | null>;
}

export default function OutsideFile(props: { target: OutsideTarget; onClose: () => void }) {
  let host!: HTMLDivElement;
  let editor: CodeEditor | undefined;
  let closed = false;
  const [ready, setReady] = createSignal(false);
  const [error, setError] = createSignal("");
  onMount(() => void (async () => {
    try {
      const text = await props.target.read();
      if (closed) return;
      if (text === null) return setError("This file can't be read here.");
      const made = await createEditor(host);
      if (closed) return made.dispose();
      editor = made;
      editor.openPlain(props.target.name, text, true, props.target.uri);
      setReady(true);
      requestAnimationFrame(() => {
        editor?.layout();
        editor?.revealLine(props.target.line, props.target.column);
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  })());
  onCleanup(() => {
    closed = true;
    editor?.dispose();
  });
  return <div class="code-plain mw-fade-in" role="presentation" onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && !dialogOpen() && props.onClose()}>
    <div class="code-plain-bar">
      <strong>Read only</strong>
      <span class="code-plain-name" title={props.target.label}>{props.target.label}</span>
      <button class="icon-button" title="Close" aria-label="Close" onClick={() => props.onClose()}><Icon name="close" size={22} /></button>
    </div>
    <Notice message={error()} onDismiss={() => setError("")} />
    <div class="code-editor-host">
      <div class="code-monaco" ref={host} />
      <Show when={!ready() && !error()}><div class="code-overlay"><Skeleton kind="document" header={false} /></div></Show>
    </div>
  </div>;
}
