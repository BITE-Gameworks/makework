// What to do with unsaved edits of files opened in place: when their tab or folder closes, and when a file changed on
// disk since it was opened.
import { createMemo, type JSX } from "solid-js";
import Dialog from "../../../ui/Dialog";
import type { SaveResult } from "./source";

export interface Unsaved {
  names: string[];
  // Resolves with whether everything was saved.
  save(): Promise<boolean>;
  // What closing goes on with, after saving or without.
  then(): void;
}

export interface Conflict { id: number; name: string; reason: Exclude<SaveResult, "saved"> }

// What was asked stays readable while the dialog closes.
const lastAsked = <T,>(asked: () => T | null) => createMemo<T | null>((last) => asked() ?? last, null);

function Prompt(props: { open: boolean; title: string; text: string; onClose: () => void; children: JSX.Element }) {
  return (
    <Dialog open={props.open} title={props.title} onClose={props.onClose}>
      <p class="hint">{props.text}</p>
      <div class="code-prompt-actions">{props.children}</div>
    </Dialog>
  );
}

export function UnsavedPrompt(props: { unsaved: Unsaved | null; onClose: () => void }) {
  const go = async (save: boolean) => {
    const unsaved = props.unsaved;
    props.onClose();
    if (unsaved && (!save || (await unsaved.save()))) unsaved.then();
  };
  const asked = lastAsked(() => props.unsaved);
  const names = () => asked()?.names ?? [];
  return (
    <Prompt open={!!props.unsaved} title="Save your changes?" onClose={props.onClose}
      text={`${names().length === 1 ? `${names()[0]} has` : `${names().length} files have`} edits that aren't saved. They are lost if you don't save them.`}>
      <button type="button" class="mw-button mw-box" onClick={props.onClose}>Cancel</button>
      <button type="button" class="mw-button mw-box" onClick={() => void go(false)}>Don't save</button>
      <button type="button" class="mw-button primary mw-box" onClick={() => void go(true)}>{names().length === 1 ? "Save" : "Save all"}</button>
    </Prompt>
  );
}

export function ConflictPrompt(props: { conflict: Conflict | null; onOverwrite: (id: number) => void; onReload: (id: number) => void; onClose: () => void }) {
  const asked = lastAsked(() => props.conflict);
  const changed = () => asked()?.reason === "changed";
  const pick = (action: (id: number) => void) => {
    const id = props.conflict?.id;
    props.onClose();
    if (id !== undefined) action(id);
  };
  return (
    <Prompt open={!!props.conflict} title={changed() ? "This file changed on disk" : "This file isn't there any more"} onClose={props.onClose}
      text={changed() ? `Something else changed ${asked()?.name} after you opened it. Nothing was saved yet.`
        : `${asked()?.name} was moved or deleted after you opened it. Your text is still here.`}>
      <button type="button" class="mw-button mw-box" onClick={props.onClose}>Cancel</button>
      <button type="button" class="mw-button mw-box" onClick={() => pick(props.onReload)}>{changed() ? "Load from disk" : "Discard my text"}</button>
      <button type="button" class="mw-button primary mw-box" onClick={() => pick(props.onOverwrite)}>{changed() ? "Overwrite" : "Save it again"}</button>
    </Prompt>
  );
}
