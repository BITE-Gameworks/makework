// Help with the prompt for the image model picked (core/promptStyles.ts): how it wants prompts written, its usual
// quality words, earlier and saved prompts, and a language model writing both prompts from a description.
import { For, Show, createResource, createSignal, type JSX } from "solid-js";
import { readJson, writeJson } from "../../../core/storage";
import { promptWriterInstructions, type PromptStyle } from "../../../core/promptStyles";
import { Icon } from "../../../theme/icons";
import { autoGrow } from "../../../ui/autoGrow";
import Popover from "../../../ui/Popover";
import Select from "../../../ui/Select";
import type { ChannelContext } from "../../types";
import { earlierPrompts, savedPrompts, type PromptList } from "./promptHistory";

export interface PromptTarget {
  style: PromptStyle;
  model: string;
  prompt: string;
  negative: string;
  use(prompt: string, negative: string): void;
  fail(e: unknown): void;
}

// The language model picked for writing prompts, on this device; "" for the Fast role's.
const writerKey = "paint.promptWriter";
const [writer, setWriter] = createSignal(readJson<string>(writerKey, ""));
export const writerModel = () => writer() || undefined;
const pickWriter = (model: string) => {
  setWriter(model);
  writeJson(writerKey, model);
};

const when = (at: number) => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

// Picks that language model. What is offered changes, so it's asked for each time this shows.
export function WriterSelect(props: { ctx: ChannelContext }) {
  const [offered] = createResource(() => !!props.ctx.ai?.chatModels, () => props.ctx.ai!.chatModels!("fast").catch(() => null));
  const options = () => {
    const { models, usual } = offered.latest ?? { models: [], usual: null };
    return [
      { value: "", label: usual ? `Fast role (${usual})` : "Fast role's model" },
      ...models.map((m) => ({ value: m, label: m, detail: offered.latest?.sources?.[m] })),
      ...(writer() && !models.includes(writer()) ? [{ value: writer(), label: writer(), detail: offered.loading ? undefined : "not offered now" }] : []),
    ];
  };
  return (
    <Show when={props.ctx.ai?.chatModels}>
      <Select label="Language model that writes the prompts" value={writer()} options={options()} search={options().length > 12} onChange={pickWriter} />
    </Show>
  );
}

// A button that opens a list of kept prompts, to use or delete; earlier ones can be saved from there too.
type KeptIn = Pick<PromptTarget, "prompt" | "negative" | "model" | "use">;
function PromptListButton(props: { label: string; icon: string; prompts: PromptList; saved: PromptList; target: KeptIn; canClear?: boolean }) {
  const [open, setOpen] = createSignal(false);
  return (
    <span class="paint-prompt-anchor">
      <button class="mw-button mw-box" disabled={!props.prompts.list().length} aria-expanded={open()} onClick={() => setOpen(!open())}>
        <Icon name={props.icon} size={14} /> {props.label}
      </button>
      <Popover open={open()} onClose={() => setOpen(false)} label={props.label} placement="below">
        <div class="paint-prompt-history">
          <For each={props.prompts.list()}>
            {(past) => (
              <div class="paint-prompt-past">
                <button class="paint-prompt-use" title="Use this prompt" onClick={() => {
                  props.target.use(past.prompt, past.negative);
                  setOpen(false);
                }}>
                  <span class="paint-prompt-text">{past.prompt}</span>
                  <Show when={past.negative}><span class="paint-prompt-negative">Not: {past.negative}</span></Show>
                  <span class="paint-prompt-meta">{past.model}, {when(past.at)}</span>
                </button>
                <Show when={props.prompts !== props.saved}>
                  <button class="icon-button" title={props.saved.has(past) ? "Saved" : "Save it"} aria-label={props.saved.has(past) ? "Saved" : "Save it"}
                    disabled={props.saved.has(past)} onClick={() => props.saved.add(past)}>
                    <Icon name={props.saved.has(past) ? "check" : "channel-bookmarks"} size={14} />
                  </button>
                </Show>
                <button class="icon-button" title="Delete it" aria-label="Delete it" onClick={() => {
                  props.prompts.remove(past);
                  if (!props.prompts.list().length) setOpen(false);
                }}><Icon name="close" size={14} /></button>
              </div>
            )}
          </For>
          <Show when={props.canClear}>
            <button class="mw-button mw-box" onClick={() => {
              props.prompts.clear();
              setOpen(false);
            }}>Delete them all</button>
          </Show>
        </div>
      </Popover>
    </span>
  );
}

// Earlier and saved prompts, and saving this one, with any buttons after them.
export function PromptLists(props: { target: KeptIn; earlier: PromptList; saved: PromptList; children?: JSX.Element }) {
  const current = () => ({ prompt: props.target.prompt.trim(), negative: props.target.negative.trim(), model: props.target.model });
  return (
    <div class="paint-prompt-buttons">
      <PromptListButton label="Earlier prompts" icon="history" prompts={props.earlier} saved={props.saved} target={props.target} canClear />
      <PromptListButton label="Saved prompts" icon="notes" prompts={props.saved} saved={props.saved} target={props.target} />
      <button class="mw-button mw-box" disabled={!current().prompt || props.saved.has(current())}
        title="Keep this prompt and its negative prompt under Saved prompts" onClick={() => props.saved.add(current())}>
        <Icon name={props.saved.has(current()) ? "check" : "add"} size={14} /> {props.saved.has(current()) ? "Saved" : "Save prompt"}
      </button>
      {props.children}
    </div>
  );
}

// The buttons above the prompt: earlier and saved prompts, saving this one, and writing one with a language model.
export function PromptButtons(props: { ctx: ChannelContext; target: PromptTarget }) {
  const [writing, setWriting] = createSignal(false);
  const [description, setDescription] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const canWrite = () => !!props.ctx.ai?.on("text");

  const write = async () => {
    const wanted = description().trim();
    if (!wanted) return;
    setBusy(true);
    try {
      const reply = await props.ctx.ai!.json<{ prompt: string; negative: string }>({ role: "fast", model: writer() || undefined }, [
        { role: "system", content: promptWriterInstructions(props.target.style, props.target.model) },
        { role: "user", content: wanted },
      ], {
        type: "object", additionalProperties: false, required: ["prompt", "negative"],
        properties: { prompt: { type: "string" }, negative: { type: "string" } },
      }, { temperature: 0.7, maxTokens: 3000, think: false });
      props.target.use(reply.prompt.trim(), props.target.style.negatives ? reply.negative.trim() : "");
      setWriting(false);
    } catch (e) {
      props.target.fail(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PromptLists target={props.target} earlier={earlierPrompts} saved={savedPrompts}>
        <Show when={canWrite()}>
          <button class="mw-button mw-box" aria-expanded={writing()} onClick={() => setWriting(!writing())}>
            <Icon name="ai-generate" size={14} /> Write with AI
          </button>
        </Show>
      </PromptLists>
      <Show when={writing()}>
        <div class="paint-prompt-writer mw-box mw-fade-in">
          <textarea class="mw-input mw-box" rows={2} placeholder="Describe the picture in your own words" aria-label="Description for the prompt writer"
            value={description()} ref={(el) => {
              autoGrow(el, description);
              requestAnimationFrame(() => el.focus());
            }} onInput={(e) => setDescription(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void write();
              }
            }} />
          <WriterSelect ctx={props.ctx} />
          <button class="mw-button mw-box" disabled={busy() || !description().trim()} onClick={() => void write()}>
            <Show when={busy()} fallback={<Icon name="ai-generate" size={14} />}><span class="mw-spinner" /></Show>
            Write the prompts for {props.target.style.label}
          </button>
        </div>
      </Show>
    </>
  );
}

// Under the model: how it wants prompts, and its usual quality words to add.
export function PromptStyleHint(props: { target: PromptTarget }) {
  const missing = () => {
    const { style, prompt, negative } = props.target;
    return {
      positive: !!style.positive && !prompt.includes(style.positive.split(",")[0]!.trim()),
      negative: style.negatives && !!style.negative && !negative.includes(style.negative.split(",")[0]!.trim()),
    };
  };
  const add = () => {
    const { style, prompt, negative } = props.target;
    const join = (front: string, rest: string) => (rest.trim() ? `${front}, ${rest.trim()}` : front);
    props.target.use(missing().positive ? join(style.positive, prompt) : prompt, missing().negative ? join(style.negative, negative) : negative);
  };
  return (
    <div class="paint-prompt-style">
      <p class="paint-hint"><strong>{props.target.style.label}:</strong> {props.target.style.how}{props.target.style.negatives ? "" : " It ignores the negative prompt."}</p>
      <Show when={missing().positive || missing().negative}>
        <button class="mw-button mw-box" title={[props.target.style.positive, props.target.style.negatives ? `Not: ${props.target.style.negative}` : ""].filter(Boolean).join("\n")}
          onClick={add}>Add its usual quality words</button>
      </Show>
    </div>
  );
}
