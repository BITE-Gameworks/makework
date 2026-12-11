// Help with the prompt for the image model picked (core/promptStyles.ts): how it wants prompts written, its usual
// quality words, earlier prompts, and a language model writing both prompts from a description.
import { For, Show, createSignal } from "solid-js";
import { promptWriterInstructions, type PromptStyle } from "../../../core/promptStyles";
import { Icon } from "../../../theme/icons";
import { autoGrow } from "../../../ui/autoGrow";
import Popover from "../../../ui/Popover";
import type { ChannelContext } from "../../types";
import { forgetAllPrompts, forgetPrompt, promptHistory } from "./promptHistory";

export interface PromptTarget {
  style: PromptStyle;
  model: string;
  prompt: string;
  negative: string;
  use(prompt: string, negative: string): void;
  fail(e: unknown): void;
}

// The buttons above the prompt: earlier prompts, and writing them with a language model.
export function PromptButtons(props: { ctx: ChannelContext; target: PromptTarget }) {
  const [historyOpen, setHistoryOpen] = createSignal(false);
  const [writing, setWriting] = createSignal(false);
  const [description, setDescription] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const canWrite = () => !!props.ctx.ai?.on("text");

  const write = async () => {
    const wanted = description().trim();
    if (!wanted) return;
    setBusy(true);
    try {
      const reply = await props.ctx.ai!.json<{ prompt: string; negative: string }>({ role: "fast" }, [
        { role: "system", content: promptWriterInstructions(props.target.style, props.target.model) },
        { role: "user", content: wanted },
      ], {
        type: "object", additionalProperties: false, required: ["prompt", "negative"],
        properties: { prompt: { type: "string" }, negative: { type: "string" } },
      }, { temperature: 0.7 });
      props.target.use(reply.prompt.trim(), props.target.style.negatives ? reply.negative.trim() : "");
      setWriting(false);
    } catch (e) {
      props.target.fail(e);
    } finally {
      setBusy(false);
    }
  };

  const when = (at: number) => new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <>
      <div class="paint-prompt-buttons">
        <span class="paint-prompt-anchor">
          <button class="mw-button mw-box" disabled={!promptHistory().length} aria-expanded={historyOpen()} onClick={() => setHistoryOpen(!historyOpen())}>
            <Icon name="history" size={14} /> Earlier prompts
          </button>
          <Popover open={historyOpen()} onClose={() => setHistoryOpen(false)} label="Earlier prompts" placement="below">
            <div class="paint-prompt-history">
              <For each={promptHistory()}>
                {(past) => (
                  <div class="paint-prompt-past">
                    <button class="paint-prompt-use" title="Use this prompt" onClick={() => {
                      props.target.use(past.prompt, past.negative);
                      setHistoryOpen(false);
                    }}>
                      <span class="paint-prompt-text">{past.prompt}</span>
                      <Show when={past.negative}><span class="paint-prompt-negative">Not: {past.negative}</span></Show>
                      <span class="paint-prompt-meta">{past.model}, {when(past.at)}</span>
                    </button>
                    <button class="icon-button" title="Delete it" aria-label="Delete it" onClick={() => forgetPrompt(past.at)}><Icon name="close" size={14} /></button>
                  </div>
                )}
              </For>
              <button class="mw-button mw-box" onClick={() => {
                forgetAllPrompts();
                setHistoryOpen(false);
              }}>Delete them all</button>
            </div>
          </Popover>
        </span>
        <Show when={canWrite()}>
          <button class="mw-button mw-box" aria-expanded={writing()} onClick={() => setWriting(!writing())}>
            <Icon name="ai-generate" size={14} /> Write with AI
          </button>
        </Show>
      </div>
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
