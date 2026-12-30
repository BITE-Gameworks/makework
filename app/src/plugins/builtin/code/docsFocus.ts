// The passages of the documentation that fit a place in the code (docsSpot.ts): those named after what the line is about.
// Where nothing fits, nothing is given. It goes by words alone, as every suggestion waits for it.
import { createSlices } from "../../../core/breathe";
import { nameParts, nameWords, namePattern } from "../../../core/textRank";
import { beginning, headingOf, pagesWith, type DocsPage, type Heading, type OpenPage, type OpenPassage, type Shelf } from "./docsIndex";
import type { Passage } from "./docsPassages";
import type { Spot, SpotName } from "./docsSpot";

const titleWeight = 1.5;
const headingWeight = 1.2;
const textWeight = 0.5;
const helperWeight = 0.4;
// Of a title or heading with the very name.
const sameName = 1.4;
// Of a page about something the file uses already.
const inUse = 1.3;
// Of a further piece of a long text, whose beginning says what it is.
const laterPart = 0.85;
// Of a section named after something else.
const asideShare = 0.4;
// What changed, and listings of source code, name everything and explain little.
const unexplained = /\b(?:what.s new|change ?log|release notes|release history|source (?:file|code))\b/i;
const unexplainedShare = 0.5;
// A heading above the section's own, and one inside it, which only a part of the passage is under.
const outerShare = 0.8;
const innerShare = 0.8;
// Pages opened: named after a topic, and with a heading that is.
const mostTitled = 5;
const mostHeaded = 5;
// What the least fitting passage has of the best one's score, more when it is about something else, and what the best has
// to have.
const leastShare = 0.5;
const otherShare = 0.7;
const leastScore = 0.8;
// How much of a title or heading has to be about the topic, when it has only one word of it: "Version Numbers" isn't about
// numbers.
const leastFit = 0.6;
// A site's own name is in more than so many of its titles.
const ownName = 0.3;
const mostCompletions = 5;
// The channel's own pages are also about a name from the line that so few of them have in their text.
const mostMentions = 3;
const mentionWeight = 1;

// How much a word tells, from 1 for one that a single page has to 0 for one that a quarter of them have. A few pages
// count like this many.
const fewPages = 40;
const rarity = (having: number, pages: number): number => (having ? Math.max(0, 1 - Math.log(having) / Math.log(Math.max(pages, fewPages) / 4)) : 0);

// A site with a page the member ticked is `meant` for this code, whether the code shows it or not.
export type UsedShelf = Shelf & { meant?: boolean };

// Whether the code works with what a saved site documents, so that a plain word such as "line" may mean its line.
function uses(shelf: UsedShelf, { used }: Spot): boolean {
  if (shelf.from !== "site" || shelf.meant) return true;
  let headed = 0;
  return used.some(({ whole, parts }) => {
    const word = shelf.words.get(whole);
    if (!word?.named) return false;
    if (word.titled > shelf.pages.length * ownName) return true;
    return parts.length > 1 && (word.titled > 0 || ++headed > 1);
  });
}

// Whether one shelf has most of these words in titles, headings or what it defines.
const enoughWords = 2 / 3;
export function covers(shelves: readonly Shelf[], words: readonly string[]): boolean {
  const names = words.flatMap((word) => word.match(namePattern) ?? []).flatMap((word) => nameWords(word) ?? []);
  const isNamed = (shelf: Shelf, word: string) => !!shelf.words.get(word)?.named;
  return shelves.some((shelf) => names.filter(({ whole, parts }) => isNamed(shelf, whole) || parts.every((part) => isNamed(shelf, part))).length >= Math.max(1, names.length * enoughWords));
}

interface Wanted { weight: number; direct: boolean }
// A name the line is about, with those of its words that tell something here: of "Fl_Button" only "button".
interface Telling { written: string; words: readonly string[] }
// `mentions`: names that are enough by themselves where a text has them.
interface Sought { words: ReadonlyMap<string, Wanted>; names: readonly Telling[]; wholes: ReadonlySet<string>; mentions: readonly SpotName[] }

// What to look for on a shelf, by its words, with how much each tells there.
function wantedOn(shelf: Shelf, spot: Spot): Sought {
  const tells = (word: string) => {
    const there = shelf.words.get(word);
    return there ? rarity(there.named || there.entries.length, shelf.pages.length) : 0;
  };
  const wanted = new Map<string, Wanted>();
  const add = (word: string, weight: number, direct: boolean) => {
    const known = wanted.get(word);
    if (weight > 0 && tells(word) > 0) wanted.set(word, { weight: Math.max(weight, known?.weight ?? 0), direct: direct || !!known?.direct });
  };
  const names: Telling[] = [];
  const addName = ({ written, whole, parts, weight, direct }: SpotName) => {
    const telling = parts.filter((part) => tells(part) > 0), words = telling.length ? telling : [whole];
    if (direct) names.push({ written, words });
    for (const word of words) add(word, weight, direct);
  };
  for (const name of spot.names) addName(name);
  const begun = spot.begun ? nameWords(spot.begun) : null;
  if (begun && !shelf.words.has(begun.whole)) {
    const completions = beginning(shelf, begun.whole, mostCompletions);
    for (const written of completions) addName({ ...nameWords(written)!, written, weight: 1 / Math.sqrt(completions.length), direct: true });
  }
  for (const [word, weight] of spot.helpers) if (!wanted.has(word)) add(word, weight * helperWeight, false);
  const found = new Map([...wanted].map(([word, { weight, direct }]) => [word, { weight: weight * tells(word), direct }]));
  for (const [word, halves] of shelf.compounds) {
    const there = halves.flatMap((half) => found.get(half) ?? []);
    if (there.length < halves.length || found.has(word)) continue;
    found.set(word, { weight: there.reduce((sum, half) => sum + half.weight, 0), direct: there.some(({ direct }) => direct) });
  }
  const direct = spot.names.filter((name) => name.direct);
  const isRare = ({ whole }: SpotName) => (shelf.words.get(whole)?.entries.length ?? Infinity) <= mostMentions;
  const mentions = shelf.from === "channel" ? direct.filter((name) => name.parts.length > 1 && isRare(name)).sort((a, b) => b.weight - a.weight) : [];
  return { words: found, names, wholes: new Set(direct.map(({ whole }) => whole)), mentions };
}

// How well a title or heading fits: what it has of what is wanted, less for each word it has besides.
function fit({ words, wholes }: Heading, shelf: Shelf, sought: Sought): { score: number; share: number | null; found: string[] } {
  let all = 0, there = 0, score = 0;
  const found: string[] = [];
  for (const word of words) {
    const tells = rarity(shelf.words.get(word)?.named ?? 0, shelf.pages.length);
    const want = sought.words.get(word);
    all += tells;
    if (!want) continue;
    there += tells;
    score += want.weight;
    if (want.direct) found.push(word);
  }
  const same = wholes.some((whole) => sought.wholes.has(whole)) ? sameName : 1;
  return { score: all ? score * (there / all) * same : 0, share: all ? there / all : null, found };
}

type Fit = ReturnType<typeof fit>;

// Titles come in parts, as "json - JSON encoder and decoder", and with the site's name.
const titleParts = / +[-\u2013\u2014|] +|: +/;
const fitTitle = ({ title, site }: DocsPage, shelf: Shelf, sought: Sought): Fit =>
  title.split(titleParts).map((part) => fit(headingOf(part, site), shelf, sought)).reduce((best, part) => (part.score > best.score ? part : best));

function bestPages(shelf: Shelf, sought: Sought): DocsPage[] {
  const titled = new Map<DocsPage, number>(), headed = new Map<DocsPage, number>();
  for (const [word, { weight, direct }] of sought.words) {
    if (!direct) continue;
    for (const { page, times, titled: inTitle, headed: inHeading } of pagesWith(shelf, word)) {
      if (inTitle) titled.set(page, 0);
      if (inHeading) headed.set(page, (headed.get(page) ?? 0) + weight * (1 + times / (times + 2)));
    }
  }
  for (const page of titled.keys()) {
    titled.set(page, fitTitle(page, shelf, sought).score);
    headed.delete(page);
  }
  const best = (pages: ReadonlyMap<DocsPage, number>, most: number) => [...pages].sort((a, b) => b[1] - a[1]).slice(0, most).map(([page]) => page);
  const mentioning = sought.mentions.flatMap(({ whole }) => [...pagesWith(shelf, whole)].map(({ page }) => page));
  return [...new Set([...best(titled, mostTitled), ...best(headed, mostHeaded), ...mentioning])];
}

// `topic`: what it is about of what the line is about, as words of the index, and `name` as people read it. `place`: the same
// for all pieces of one text.
export interface Fitting { passage: Passage; score: number; topic: string; name: string; place: string }

// The name these words go by in the code, else the words as they are written there.
function topicName(about: readonly string[], shelf: Shelf, { names }: Sought): string {
  const same = names.filter(({ words }) => words.length === about.length && about.every((word) => words.includes(word))).sort((a, b) => a.written.length - b.written.length);
  const name = same.find(({ written }) => /\p{Lu}/u.test(written)) ?? same[0];
  if (name) return name.written;
  const parts = names.flatMap(({ written }) => nameParts(written));
  const asWritten = (word: string) => parts.find((part) => nameWords(part)?.whole === word)?.toLowerCase();
  return about.flatMap((word) => asWritten(word) ?? shelf.compounds.get(word)?.map((half) => asWritten(half) ?? half) ?? word).join(" ");
}

// How many lines of the file have the topic in one name.
export const linesWith = (topic: string, { used }: Spot): number => {
  const words = topic.split(" ");
  return used.reduce((most, { whole, parts, lines }) => (words.every((word) => parts.includes(word) || whole === word) ? Math.max(most, lines) : most), 0);
};

function scorePassage({ passage, words, path, inside, place, part }: OpenPassage, title: Fit, shelf: Shelf, sought: Sought): Fitting | null {
  const headings = path.map((heading) => fit(heading, shelf, sought)), inner = inside.map((heading) => fit(heading, shelf, sought));
  const nearest = headings.findLast(({ share }) => share !== null);
  const heading = Math.max(0, ...headings.map((one) => one.score * (one === nearest ? 1 : outerShare)), ...inner.map((one) => one.score * innerShare));
  const aboutOf = ({ found, share }: Fit): readonly string[] => {
    if (found.length !== 1 || share! >= leastFit) return found;
    const others = [...sought.words].filter(([word, { direct }]) => direct && word !== found[0] && words.has(word)).map(([word]) => word);
    const sameName = sought.names.filter((name) => name.words.includes(found[0])).flatMap((name) => name.words);
    return others.length ? [...found, ...others.filter((word) => sameName.includes(word))] : [];
  };
  const named = [title, ...nearest ? [nearest] : [], ...inner.toSorted((a, b) => b.score - a.score)].map(aboutOf).find(({ length }) => length);
  const mention = named ? undefined : sought.mentions.find(({ whole }) => words.has(whole));
  const about = named ?? sought.names.find(({ written }) => written === mention?.written)?.words;
  if (!about) return null;
  let text = mention ? mentionWeight * mention.weight : 0;
  for (const [word, { weight }] of sought.words) {
    const times = words.get(word) ?? 0;
    text += textWeight * weight * (times / (times + 2));
  }
  const aside = nearest && !nearest.share ? asideShare : 1;
  const share = (unexplained.test(passage.from) ? unexplainedShare : 1) * (part ? laterPart : 1);
  return { passage, place, topic: about.toSorted().join(" "), name: topicName(about, shelf, sought), score: share * (titleWeight * title.score * aside + headingWeight * heading + text) };
}

// All passages that fit the spot, best first.
export async function fittingPassages(shelves: readonly UsedShelf[], open: OpenPage, spot: Spot): Promise<Fitting[]> {
  const slices = createSlices();
  const used = new Set(spot.used.map(({ whole }) => whole));
  const found: Fitting[] = [];
  for (const shelf of shelves) {
    if (!uses(shelf, spot)) continue;
    const sought = wantedOn(shelf, spot);
    for (const page of bestPages(shelf, sought)) {
      const title = fitTitle(page, shelf, sought);
      const known = isInUse(page, shelf, used) ? inUse : 1;
      for (const passage of await open(page)) {
        const fitting = scorePassage(passage, title, shelf, sought);
        if (fitting) found.push({ ...fitting, score: fitting.score * known });
      }
      if (slices.due()) await slices.rest();
    }
  }
  return found.sort((a, b) => b.score - a.score);
}

// It is named after something the file has: a module it imports, a class it makes.
function isInUse({ title, site }: DocsPage, shelf: Shelf, used: ReadonlySet<string>): boolean {
  return title.split(titleParts).some((part) => {
    const { words, wholes } = headingOf(part, site);
    const telling = words.filter((word) => rarity(shelf.words.get(word)?.titled ?? 0, shelf.pages.length) > 0);
    return wholes.some((whole) => used.has(whole)) || (telling.length === 1 && used.has(telling[0]));
  });
}

// What a topic gets, by how often it was used: so many places of its documentation, and tokens for all that goes along.
// Whoever keeps coming back to a thing needs more of it than its first lines, and the model has read them already then. More
// takes one on a home computer seconds to read, and helps no more.
interface Depth { from: number; places: number; tokens: number }
const depths: readonly [Depth, ...Depth[]] = [{ from: 0, places: 1, tokens: 400 }, { from: 1.5, places: 3, tokens: 600 }, { from: 3.5, places: 6, tokens: 800 }];
const depthOf = (used: number): Depth => depths.findLast(({ from }) => used >= from) ?? depths[0];
const favorOf = (used: number): number => 1 + Math.log2(1 + used) / 8;
const favoredShare = 1.25;
// Passages that went along before stay, also when others fit a little better: a model reads anew what changes.
const stayShare = 0.8;
const keepShare = 0.35;

export interface Choice {
  // How often a topic is used, this time included.
  used(topic: string): number;
  // Not left out by the member, and nothing the model said no to.
  allowed(fitting: Fitting): boolean;
  // The member ticked it, so it goes before others that fit alike.
  favored(passage: Passage): boolean;
  // What went along before.
  current: readonly Passage[];
  // Tokens the member lets it take at most, null when they didn't say.
  limit: number | null;
}

// What goes along, of all that fits.
export function choose(fitting: readonly Fitting[], { used, allowed, favored, current, limit }: Choice): Fitting[] {
  const ranked = fitting.filter(allowed)
    .map((one) => ({ ...one, score: one.score * favorOf(used(one.topic)) * (favored(one.passage) ? favoredShare : 1) })).sort((a, b) => b.score - a.score);
  const [best] = ranked;
  if (!best || best.score < leastScore) return [];
  const before = current.flatMap(({ key }) => ranked.find(({ passage, score }) => passage.key === key && score >= best.score * keepShare) ?? []);
  const stays = before.some(({ score }) => score >= best.score * stayShare);
  const chosen: Fitting[] = [];
  const places = new Map<string, Set<string>>();
  let left = Math.min(limit ?? Infinity, depthOf(used(best.topic)).tokens);
  const take = (one: Fitting) => {
    const taken = places.get(one.topic) ?? new Set();
    if (one.passage.tokens > left || chosen.includes(one) || (!taken.has(one.place) && taken.size >= depthOf(used(one.topic)).places)) return;
    places.set(one.topic, taken.add(one.place));
    chosen.push(one);
    left -= one.passage.tokens;
  };
  if (stays) before.forEach(take);
  for (const one of ranked) if (one.score >= best.score * (one.topic === best.topic ? leastShare : otherShare)) take(one);
  return chosen;
}
