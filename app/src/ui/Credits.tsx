// Credits (core/credits) on screen: a list grouped by license to copy or save, one thing's credits as a line, and the
// form to change them.
import { For, Index, Show, createMemo, createSignal, untrack } from "solid-js";
import { createStore } from "solid-js/store";
import { copyText } from "../core/clipboard";
import type { CreditList as FoundCredits } from "../core/creditList";
import { commonLicenses, cleanCredit, creditLine, creditsText, groupCredits, isNonCommercial, isStated, licenseInfo, ownWork, type Credit, type CreditGroup } from "../core/credits";
import { Icon } from "../theme/icons";
import Dialog from "./Dialog";
import { saveBlob } from "./saveBlob";
import Select from "./Select";
import "./Credits.css";

const isWebLink = (text = "") => /^https?:\/\/\S+$/i.test(text);

function CreditText(props: { credit: Credit; withLicense: boolean; where?: string }) {
  const words = () => creditLine({ ...props.credit, source: isWebLink(props.credit.source) ? "" : props.credit.source }, props.withLicense) || "Unnamed";
  return <>
    {words()}
    <Show when={isWebLink(props.credit.source)}>, <a href={props.credit.source} target="_blank" rel="noreferrer">{props.credit.source!.replace(/^https?:\/\/(www\.)?/i, "").slice(0, 60)}</a></Show>
    <Show when={props.where}> <span class="mw-credit-where">in {props.where}</span></Show>
  </>;
}

// `title`: what they are the credits of. `where`: also says which channels each is used in.
export function CreditList(props: { title: string; list: FoundCredits; where?: boolean }) {
  const grouped = createMemo(() => groupCredits(props.list.credits));
  const text = (markdown = false) => creditsText(`Credits for ${props.title}`, props.list.credits, markdown);
  const Group = (p: { group: CreditGroup<FoundCredits["credits"][number]>; check?: boolean }) => (
    <section classList={{ "mw-credit-check": p.check }}>
      <h4><Show when={p.check}><Icon name="warning" size={14} /></Show>{p.group.title}</h4>
      <Show when={p.group.note}><p class="mw-credit-note">{p.group.note}</p></Show>
      <ul><For each={p.group.credits}>{(c) => <li><CreditText credit={c} withLicense={!!p.check} where={props.where ? c.where.map((name) => `#${name}`).join(", ") : undefined} /></li>}</For></ul>
    </section>
  );
  return (
    <div class="mw-credits">
      <Show when={props.list.unread.length}><p class="warning">The credits of {props.list.unread.map((name) => `#${name}`).join(", ")} couldn't be read, so this list isn't complete.</p></Show>
      <Show when={props.list.credits.length} fallback={<p class="mw-credit-note">Nothing here needs a credit.</p>}>
        <div class="mw-credit-actions">
          <button class="mw-button mw-box" onClick={() => void copyText(text(), "Copied the credits")}><Icon name="copy" size={14} />Copy</button>
          <button class="mw-button mw-box" title="Save them as a CREDITS.md" onClick={() => saveBlob(new Blob([text(true)], { type: "text/markdown" }), "CREDITS.md")}><Icon name="download" size={14} />Save CREDITS.md</button>
        </div>
        <For each={grouped().check}>{(g) => <Group group={g} check />}</For>
        <For each={grouped().groups}>{(g) => <Group group={g} />}</For>
      </Show>
    </div>
  );
}

// The credits of one clip, layer or picture, with a button to change them.
export function CreditSummary(props: { credits: Credit[]; onEdit?: () => void }) {
  const stated = () => props.credits.filter(isStated);
  return (
    <div class="mw-credits">
      <Show when={stated().length} fallback={<p class="mw-credit-note">No credit given.</p>}>
        <ul><For each={stated()}>{(c) => <li><CreditText credit={c} withLicense /></li>}</For></ul>
      </Show>
      <Show when={stated().some((c) => isNonCommercial(c.license))}><p class="warning">Not for commercial use.</p></Show>
      <Show when={props.onEdit}><button class="mw-button mw-box" onClick={() => props.onEdit!()}><Icon name="rename" size={14} />Edit credits</button></Show>
    </div>
  );
}

const other = "other";
const choices = [ownWork, ...commonLicenses, "Unsplash License"];

function LicenseField(props: { value: string; onChange(value: string): void }) {
  const choice = () => choices.find((c) => c === props.value || licenseInfo(c).name === licenseInfo(props.value).name);
  const [typing, setTyping] = createSignal(untrack(() => !!props.value && !choice()));
  return <>
    <Select label="License" value={typing() ? other : choice() ?? ""} onChange={(value) => {
      setTyping(value === other);
      props.onChange(value === other ? "" : value);
    }} options={[{ value: "", label: "License not stated" }, ...choices.map((value) => ({ value, label: value })), { value: other, label: "Another license" }]} />
    <Show when={typing()}>
      <input class="mw-input mw-box" aria-label="Its license" placeholder="Its license, or a link to it" value={props.value} onInput={(e) => props.onChange(e.currentTarget.value)} />
    </Show>
  </>;
}

// `name`: what the credits are of.
export function CreditsDialog(props: { name: string; credits: Credit[]; onClose(): void; onSave(credits: Credit[]): void }) {
  return (
    <Dialog open title={`Credits of ${props.name}`} onClose={props.onClose}>
      <CreditsForm {...props} />
    </Dialog>
  );
}

function CreditsForm(props: { name: string; credits: Credit[]; onClose(): void; onSave(credits: Credit[]): void }) {
  const [drafts, setDrafts] = createStore<Credit[]>(untrack(() => (props.credits.length ? props.credits.map((c) => ({ ...c })) : [{}])));
  const field = (i: () => number, key: "title" | "author" | "source" | "made", label: string, placeholder: string) => (
    <input class="mw-input mw-box" aria-label={label} placeholder={placeholder} value={drafts[i()]?.[key] ?? ""} onInput={(e) => setDrafts(i(), key, e.currentTarget.value)} />
  );
  const save = (e: SubmitEvent) => {
    e.preventDefault();
    props.onSave(drafts.map(cleanCredit).filter((c) => c.link || c.title || isStated(c)));
    props.onClose();
  };
  return (
    <form class="mw-credit-form" onSubmit={save}>
      <Index each={drafts}>{(draft, i) => (
        <fieldset class="mw-box">
          <Show when={drafts.length > 1}>{field(() => i, "title", "Title", "Title")}</Show>
          {field(() => i, "author", "Who made it", "Made by")}
          <LicenseField value={draft().license ?? ""} onChange={(license) => setDrafts(i, "license", license)} />
          {field(() => i, "source", "Where it is from", "Where it is from, such as a link")}
          {field(() => i, "made", "AI model", "AI model, if one made it")}
          <Show when={drafts.length > 1}>
            <button type="button" class="mw-button mw-box" onClick={() => setDrafts((list) => list.filter((_, at) => at !== i))}><Icon name="remove" size={14} />Remove</button>
          </Show>
        </fieldset>
      )}</Index>
      <div class="mw-credit-actions">
        <button type="submit" class="mw-button primary mw-box">Save</button>
        <button type="button" class="mw-button mw-box" onClick={() => setDrafts(drafts.length, {})}><Icon name="add" size={14} />Another credit</button>
        <button type="button" class="mw-button mw-box" onClick={() => props.onClose()}>Cancel</button>
      </div>
    </form>
  );
}
