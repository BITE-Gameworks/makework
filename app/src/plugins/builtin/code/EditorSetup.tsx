// Settings > Plugins > Code: what to enter in another program so that it opens its files in the code editor.
import { For, Show, createResource, createSignal } from "solid-js";
import { desktop } from "../../../core/desktop";
import { Icon } from "../../../theme/icons";
import { copyText } from "../../../core/clipboard";
import Select from "../../../ui/Select";
import { editorSetups, type EditorCommand } from "./editorSetups";
import "./EditorSetup.css";

export default function EditorSetup() {
  const [command] = createResource(() => desktop!.code!.editorCommand());
  return <Show when={command()}>{(found) => <Setup command={found()} />}</Show>;
}

function Setup(props: { command: EditorCommand & { kdeRule: boolean } }) {
  const [chosen, setChosen] = createSignal(editorSetups[0].id);
  const setup = () => editorSetups.find((each) => each.id === chosen())!;
  return (
    <div class="code-editor-setup">
      <Select value={chosen()} label="Program" options={editorSetups.map(({ id, label }) => ({ value: id, label }))} onChange={setChosen} />
      <p class="hint">{setup().where}</p>
      <dl>
        <For each={setup().fields(props.command)}>{([name, value]) => (
          <>
            <dt>{name}</dt>
            <dd>
              <code class="mw-box">{value}</code>
              <button type="button" class="icon-button" title="Copy" aria-label={`Copy ${name}`} onClick={() => void copyText(value)}><Icon name="copy" size={16} /></button>
            </dd>
          </>
        )}</For>
      </dl>
      <p class="hint">Its files then open in a window of their own with Code and Write beside each other. A button at the top of it connects it to a workspace.</p>
      <Show when={props.command.kdeRule}>
        <p class="hint">
          While that window is open, KDE only highlights it in the taskbar for the next file. To have it come to the front, go to System
          Settings &gt; Window Management &gt; Window Rules, choose Add New, enter <code>makework</code> as the window class, add the property
          Focus stealing prevention and choose OK.
        </p>
      </Show>
    </div>
  );
}
