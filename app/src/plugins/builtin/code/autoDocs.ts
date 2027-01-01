// Documentation the AI finds by itself while someone works in the code view (docs/ai.md). For each place in the code
// (docsSpot.ts): the passages named after what the line is about (docsFocus.ts), more of them for topics that come up often
// (docsTopics.ts). The model checks each topic once, while no one waits for it (docsAudit.ts). A file is looked at only once
// a suggestion was asked for in it, as before that nothing of it is sent.
import { createEffect, createMemo, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js";
import { nameWords, type NameWords } from "../../../core/textRank";
import { holds } from "../../../markdown/sections";
import type { ChannelContext } from "../../types";
import { answerKey, audit, knownAnswers, mostAsked, type Answers } from "./docsAudit";
import { docsChoice, itemKey, type Tick } from "./docsChoice";
import { choose, covers, fittingPassages, linesWith, type Fitting, type UsedShelf } from "./docsFocus";
import { createOpener, type DocsPage } from "./docsIndex";
import type { Passage } from "./docsPassages";
import { createShelves } from "./docsShelves";
import { spotOf, type OpenCode, type Spot } from "./docsSpot";
import { forgetTopics, topicsOf, useTopics } from "./docsTopics";
import type { ProjectFiles } from "./typescript/client";
import { createWebShelf } from "./webShelf";

// Longer than this a suggestion doesn't wait: it goes without.
const lookMs = 1000;
// The model is asked about topics once no one wrote for so long.
const restMs = 2500;
// After it couldn't answer.
const retryMs = 60_000;

export type AutoState = "idle" | "reading" | "searching" | "checking";
export type AutoDocs = ReturnType<typeof createAutoDocs>;

// A passage that goes along, and what it is for.
type Sent = Pick<Fitting, "topic" | "passage">;
const sameSent = (a: readonly Sent[], b: readonly Sent[]) =>
  a.length === b.length && a.every(({ topic, passage: { key, text } }, i) => topic === b[i].topic && key === b[i].passage.key && text === b[i].passage.text);

const fileOf = ({ name, path }: OpenCode) => path?.join("/") ?? name;
const samePlace = (a: OpenCode, b: OpenCode) => fileOf(a) === fileOf(b) && a.before === b.before && a.after === b.after;

// `enabled`: suggestions take documentation the AI finds now. `linked`: the ids of the connected channels. `busy`: the model
// is working on a suggestion.
export function createAutoDocs({ workspaceId, place, references, files, linked, enabled, busy }: {
  workspaceId: string; place: string; references: ChannelContext["references"]; files: () => ProjectFiles;
  linked: Accessor<number[]>; enabled: Accessor<boolean>; busy: () => boolean;
}) {
  const own = createShelves(references, linked, enabled);
  const onWeb = createMemo(() => enabled() && docsChoice(place).web);
  const web = createWebShelf({ workspaceId, files, enabled: onWeb, covered: (words) => covers(untrack(own.shelves), words) });
  // While the channels are still read, it isn't known what they lack.
  const lookOnWeb = (code: OpenCode) => untrack(own.making) || web.look(code);
  const open = createOpener((page) => (page.channel === undefined ? web : own).read(page));

  const choice = <K extends "ticks" | "leftOut" | "limit">(part: K) => createMemo(() => docsChoice(place)[part]);
  const ticks = choice("ticks"), leftOut = choice("leftOut"), limit = choice("limit");
  const ticked = createMemo(() => {
    const byItem = new Map<string, Tick[]>();
    for (const tick of ticks()) byItem.set(itemKey(tick), [...(byItem.get(itemKey(tick)) ?? []), tick]);
    return byItem;
  });
  const shelves = createMemo(() => {
    const found = web.shelf();
    const isTicked = ({ channel, item }: DocsPage) => channel !== undefined && ticked().has(itemKey({ channel, item }));
    return [...own.shelves(), ...(found ? [found] : [])].map((shelf): UsedShelf => (shelf.from === "site" && ticked().size && shelf.pages.some(isTicked) ? { ...shelf, meant: true } : shelf));
  });

  const [sent, setSent] = createSignal<readonly Sent[]>([], { equals: sameSent });
  const [answers, setAnswers] = createSignal<ReadonlyMap<string, Answers>>(new Map());
  const [checking, setChecking] = createSignal(false);
  let latest: { code: OpenCode; spot: Spot } | undefined;
  let looking: Promise<void> = Promise.resolve();
  // The line topics were counted for last: typing on in it is no new use.
  let counted: { line: string; topics: ReadonlySet<string> } = { line: "", topics: new Set() };
  // The member changed something, so what goes along already has no advantage over what fits a little better.
  let anew = false;

  const favored = ({ at }: Passage) => !!at && !!ticked().get(itemKey(at))?.some((tick) => holds(tick.section, at.section));
  // What the member ticked goes over what the model says.
  const helps = (topic: string, passage: Passage) => {
    const said = answers().get(topic);
    return !said || said[answerKey(passage)] !== false || favored(passage);
  };

  function pick(found: readonly Fitting[], { code, spot }: { code: OpenCode; spot: Spot }, asked: boolean): void {
    const line = `${fileOf(code)}\n${code.before.split("\n").length}`;
    const already = counted.line === line ? counted.topics : new Set<string>();
    const learned = new Map(topicsOf(place).map(({ key, used }) => [key, used]));
    const uses = new Map<string, number>();
    const used = (topic: string) => {
      if (!uses.has(topic)) uses.set(topic, Math.max((learned.get(topic) ?? 0) + (already.has(topic) ? 0 : 1), linesWith(topic, spot)));
      return uses.get(topic)!;
    };
    const out = new Set(leftOut());
    const allowed = ({ topic, passage }: Fitting) => !out.has(passage.key) && helps(topic, passage);
    const chosen = choose(found, { used, allowed, favored, current: anew ? [] : sent().map(({ passage }) => passage), limit: limit() });
    anew = false;
    setSent(chosen.map(({ topic, passage }) => ({ topic, passage })));
    if (!asked) return;
    const topics = new Map(chosen.map(({ topic, name }) => [topic, name]));
    useTopics(place, [...topics].map(([key, name]) => ({ key, name, again: already.has(key) })));
    counted = { line, topics: new Set([...already, ...topics.keys()]) };
  }

  // Picks what fits this place in the code. `asked`: a suggestion waits for it.
  async function look(at: { code: OpenCode; spot: Spot }, asked: boolean): Promise<void> {
    const isLatest = () => latest === at && untrack(enabled);
    const late = setTimeout(() => isLatest() && setSent([]), lookMs);
    const found = await fittingPassages(untrack(shelves), open, at.spot);
    clearTimeout(late);
    if (isLatest()) untrack(() => pick(found, at, asked));
  }
  function visit(code: OpenCode, asked: boolean): void {
    latest = { code, spot: spotOf(code) };
    lookOnWeb(code);
    looking = look(latest, asked);
    checkSoon();
  }
  // Something else may fit here now.
  const again = () => void looking.then(() => {
    if (latest && untrack(enabled)) looking = look(latest, false);
  });

  // What there is on a topic by itself, best first.
  async function passagesOf(topic: string): Promise<Passage[]> {
    // The channel's topics together say which libraries it uses.
    const topics = untrack(() => topicsOf(place)), known = topics.flatMap(({ name: written }) => {
      const words = nameWords(written);
      return words ? [{ ...words, written, lines: 1 }] : [];
    });
    const on = async (names: readonly (NameWords & { written: string })[]) => {
      const spot = { names: names.map((name) => ({ ...name, weight: 1, direct: true })), helpers: new Map(), used: [...known, ...latest?.spot.used ?? []], begun: null };
      return (await fittingPassages(untrack(shelves), open, spot)).filter((one) => one.topic === topic);
    };
    let found = await on(topic.split(" ").map((word) => ({ written: word, whole: word, parts: [word] })));
    // What only the text of a page has, it has as the name in the code.
    if (!found.length) found = await on(known.filter(({ written }) => topics.some(({ key, name }) => key === topic && name === written)));
    return found.slice(0, mostAsked).map(({ passage }) => passage);
  }

  // What the model said about a topic, also in an earlier session.
  async function answersOn(topic: string): Promise<Answers> {
    const held = untrack(answers).get(topic);
    if (held) return held;
    const known = await knownAnswers(place, topic);
    setAnswers((all) => new Map(all).set(topic, known));
    return known;
  }

  let soon: ReturnType<typeof setTimeout> | undefined;
  let asking: AbortController | undefined;
  let notBefore = 0;
  function stopCheck(): void {
    clearTimeout(soon);
    asking?.abort();
    setChecking(false);
  }
  function checkSoon(): void {
    stopCheck();
    soon = setTimeout(() => void check(), Math.max(restMs, notBefore - Date.now()));
  }

  // Asks the model about the topics it hasn't seen, the most used first, until someone writes again.
  async function check(): Promise<void> {
    if (!latest || !untrack(enabled)) return;
    if (busy()) return checkSoon();
    const { signal } = (asking = new AbortController());
    const { code: { language }, spot } = latest;
    const names = spot.used.filter(({ parts }) => parts.length > 1).sort((a, b) => b.lines - a.lines).map(({ written }) => written);
    for (const { key, name } of untrack(() => topicsOf(place))) {
      const going = untrack(sent).filter(({ topic }) => topic === key).map(({ passage }) => passage);
      const others = (await passagesOf(key)).filter((passage) => !going.some((one) => one.key === passage.key));
      const passages = [...going, ...others].slice(0, mostAsked), known = await answersOn(key);
      if (signal.aborted) return;
      if (passages.every((passage) => answerKey(passage) in known)) continue;
      setChecking(true);
      const said = await audit(workspaceId, place, { key, name, language, names }, passages, signal).catch(() => null);
      if (signal.aborted) return;
      if (!said) {
        notBefore = Date.now() + retryMs;
        break;
      }
      setAnswers((all) => new Map(all).set(key, said));
    }
    setChecking(false);
  }

  createEffect(() => enabled() && topicsOf(place).forEach(({ key }) => void answersOn(key)));
  createEffect(on(answers, again, { defer: true }));
  createEffect(on([leftOut, limit, ticked], () => {
    anew = true;
    again();
  }, { defer: true }));
  createEffect(on([shelves, enabled, onWeb], () => {
    if (!enabled()) return stopCheck();
    if (!latest) return;
    again();
    lookOnWeb(latest.code);
    checkSoon();
  }, { defer: true }));
  onCleanup(stopCheck);

  return {
    // Changes when there may be other passages on a topic.
    shelves,
    passagesOf, helps,
    topics: () => topicsOf(place),
    forget: (topic?: string) => forgetTopics(place, topic),
    // A suggestion is asked for here. Done once what goes along with it is picked.
    async asked(code: OpenCode): Promise<void> {
      if (!untrack(enabled)) return;
      visit(code, true);
      await Promise.race([looking, new Promise((resolve) => setTimeout(resolve, lookMs))]);
    },
    // The caret rests here.
    rests(code: OpenCode): void {
      if (untrack(enabled) && !(latest && samePlace(latest.code, code))) visit(code, false);
    },
    sent: createMemo(() => (enabled() ? sent() : [])),
    state: (): AutoState => (web.searching() ? "searching" : checking() ? "checking" : own.making() ? "reading" : "idle"),
    // Why the web couldn't be searched.
    problem: web.problem,
  };
}
