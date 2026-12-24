import { For, Show, type JSX } from "solid-js";
import { createCopied } from "./clipboard";
import "./ContainerProblem.css";

// Why containers can't run on this computer, with the programs to install for it or the command that allows it
// (ainode/engine.ts). `children`: more to do about it, beside those.
export default function ContainerProblem(props: { problem: string | null | undefined; get?: { name: string; url: string }[]; command?: string | null; children?: JSX.Element }) {
  const { copied, copy } = createCopied();
  return (
    <Show when={props.problem}>
      <div class="mw-container-problem mw-fade-in" role="alert">
        <p class="warning">{props.problem}</p>
        <Show when={props.command}>
          {(command) => (
            <div>
              <code>{command()}</code>
              <button class="mw-button mw-box" onClick={() => void copy(command())}>{copied() ? "Copied" : "Copy"}</button>
            </div>
          )}
        </Show>
        <div>
          <For each={props.get}>{(program) => <a class="mw-button mw-box" href={program.url} target="_blank" rel="noopener noreferrer">Get {program.name}</a>}</For>
          {props.children}
        </div>
      </div>
    </Show>
  );
}
