// Code and plain text with line numbers. Highlighting is on for known code extensions.
import { Checkbox } from "../ui/Checkbox";
import Skeleton from "../ui/Skeleton";
import { For, Show, createMemo, createSignal } from "solid-js";
import { highlight, type Token } from "../markdown/highlight";
import type { FileContext } from "../plugins/types";
import { parseCsv } from "../plugins/csv";
import { createProgressive } from "../ui/progressive";
import { createText } from "./content";

const maxLines = 20_000;
const firstLines = 200;
const plainExtensions = new Set(["txt", "log", "csv", "tsv", "text", ""]);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function splitLines(tokens: Token[]): Token[][] {
  const lines: Token[][] = [[]];
  for (const token of tokens) {
    const parts = token.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines.at(-1)!.push({ kind: token.kind, text: part });
    });
  }
  return lines;
}

export function CodeView(props: { text: string; name: string; highlight?: boolean }) {
  const [wrap, setWrap] = createSignal(false);
  const lines = createMemo(() => {
    const all = props.text.split("\n");
    const truncated = all.length > maxLines;
    const text = truncated ? all.slice(0, maxLines).join("\n") : props.text;
    const tokens = props.highlight ? highlight(text) : [{ kind: "plain" as const, text }];
    return { lines: splitLines(tokens), truncated, total: all.length };
  });
  const shown = createProgressive(() => lines().lines, { from: "start", first: firstLines, key: lines });

  return (
    <div class="text-viewer">
      <div class="viewer-toolbar mw-box">
        <span class="muted">{lines().total.toLocaleString()} lines</span>
        <Checkbox class="toggle" checked={wrap()} onChange={(on) => setWrap(on)} label="Wrap lines" />
      </div>
      <Show when={lines().truncated}>
        <p class="viewer-note-inline warning">Showing the first {maxLines.toLocaleString()} lines. Download the file to see all of it.</p>
      </Show>
      <div class="text-scroll mw-scroll-fade">
        <div class="text-lines" classList={{ wrap: wrap() }}>
          <For each={shown.shown()}>
            {(line, i) => (
              <div class="text-line">
                <span class="text-number">{i() + 1}</span>
                <code>
                  <For each={line}>{(t) => (t.kind === "plain" ? t.text : <span class={`tok-${t.kind}`}>{t.text}</span>)}</For>
                </code>
              </div>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}

function CsvPreview(props: { text: string; name: string }) {
  const [raw, setRaw] = createSignal(false);
  const rows = createMemo(() => parseCsv(props.text));
  const rowLimit = 500;
  const columnLimit = 50;
  return (
    <div class="text-viewer">
      <div class="viewer-toolbar mw-box">
        <span class="muted">{rows().length.toLocaleString()} rows</span>
        <button class="mw-button mw-box" onClick={() => setRaw(!raw())}>{raw() ? "Show table" : "Show raw text"}</button>
      </div>
      <Show when={!raw()} fallback={<CodeView text={props.text} name={props.name} />}>
        <Show when={rows().length > rowLimit || rows().some((row) => row.length > columnLimit)}>
          <p class="viewer-note-inline">Preview limited to {rowLimit} rows and {columnLimit} columns.</p>
        </Show>
        <div class="text-scroll">
          <table class="csv-preview"><tbody>
            <For each={rows().slice(0, rowLimit)}>{(row) => (
              <tr><For each={row.slice(0, columnLimit)}>{(cell) => <td>{cell}</td>}</For></tr>
            )}</For>
          </tbody></table>
        </div>
      </Show>
    </div>
  );
}

export default function TextViewer(props: { file: FileContext }) {
  const text = createText(props.file);
  return (
    <Show when={text() !== undefined} fallback={<Skeleton kind="document" header={false} />}>
      <Show when={extensionOf(props.file.name) === "csv" || props.file.mimeType === "text/csv"}
        fallback={<CodeView text={text()!} name={props.file.name} highlight={!plainExtensions.has(extensionOf(props.file.name))} />}>
        <CsvPreview text={text()!} name={props.file.name} />
      </Show>
    </Show>
  );
}
