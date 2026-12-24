// Who made what a work is made with, and under which license: one shape for every channel type, and the text of a
// credits file. Without app state, so plugin packages can use it (core/creditList.ts gathers the credits of channels).
export interface Credit {
  title?: string;
  author?: string;
  // A name or a link, "" when nobody said.
  license?: string;
  source?: string;
  // The AI model and voice it was made with: "Made with ACE-Step".
  made?: string;
  // A file of another channel, whose own credits count too.
  link?: { channelId: number; itemId: number };
}

const texts = ["title", "author", "license", "source", "made"] as const;
const longest = 500;

export const ownWork = "Our own work";
export const commonLicenses = ["CC0 (public domain)", "CC BY 4.0", "CC BY-NC 4.0 (not for commercial use)"];

export function cleanCredit(value: unknown): Credit {
  const from = (value ?? {}) as Record<string, unknown>;
  const credit: Credit = {};
  for (const key of texts) {
    const text = typeof from[key] === "string" ? from[key].replace(/\s+/g, " ").trim().slice(0, longest) : "";
    if (text) credit[key] = text;
  }
  const { channelId, itemId } = (from.link ?? {}) as { channelId?: unknown; itemId?: unknown };
  if (Number(channelId) > 0 && Number(itemId) > 0) credit.link = { channelId: Number(channelId), itemId: Number(itemId) };
  return credit;
}

// Credits as a column or a JSON field keeps them. What can't be read is no credit.
export function parseCredits(value: unknown): Credit[] {
  try {
    const list: unknown = typeof value === "string" && value ? JSON.parse(value) : value;
    return Array.isArray(list) ? list.map(cleanCredit).filter((c) => Object.keys(c).length) : [];
  } catch {
    return [];
  }
}

// Whether anything is said about where it is from.
export const isStated = (c: Credit) => !!(c.author || c.license || c.source || c.made);
export const creditKey = (c: Credit) => JSON.stringify([...texts.map((key) => c[key] ?? ""), c.link?.channelId, c.link?.itemId]);
export const mergeCredits = (...lists: Credit[][]): Credit[] => [...new Map(lists.flat().map((c) => [creditKey(c), c])).values()];

const ccLink = /creativecommons\.org\/(licenses|publicdomain)\/([a-z-]+)(?:\/([\d.]+))?/i;
const ccName = /^(?:CC|Creative Commons)[ -](BY(?:-(?:NC|SA|ND))*)(?:[ -]([\d.]+))?|^CC-?0\b(?:[ -]1\.0)?/i;
const ccWords = /\b(creative commons|attribution|non-?commercial|share-?alike|no-?deriv(ative)?s|international|universal|unported|public domain|dedication|licen[cs]e|deed)\b/gi;
// What a license says beyond a Creative Commons one, such as "(no AI training)".
function extraTerms(text: string, nonCommercial: boolean): string {
  const rest = text.replace(/\S*creativecommons\.org\S*/i, "").trim().replace(ccName, "").trim();
  const said = nonCommercial ? rest.replace(/not for commercial use/i, "") : rest;
  return /[\p{L}\p{N}]/u.test(said.replace(ccWords, "")) ? rest.replace(/^[\s,;:.-]+/, "") : "";
}
// A license's usual name and page, from a name or a link to it. Terms added to it stay in the name.
export function licenseInfo(license: string): { name: string; url?: string } {
  const text = license.trim();
  const link = ccLink.exec(text);
  const named = ccName.exec(text);
  const withTerms = (name: string) => [name, extraTerms(text, /\bNC\b/.test(name))].filter(Boolean).join(" ");
  if (/^CC-?0\b/i.test(text) || link?.[2]!.toLowerCase() === "zero") return { name: withTerms("CC0 1.0"), url: "https://creativecommons.org/publicdomain/zero/1.0/" };
  const [code, version] = link?.[1]!.toLowerCase() === "licenses" ? [link[2]!, link[3]] : named ? [named[1]!, named[2]] : [];
  if (code) {
    return { name: withTerms(`CC ${code.toUpperCase()}${version ? ` ${version}` : ""}`), ...(version ? { url: `https://creativecommons.org/licenses/${code.toLowerCase()}/${version}/` } : {}) };
  }
  if (/^unsplash license$/i.test(text)) return { name: "Unsplash License", url: "https://unsplash.com/license" };
  return /^https?:\/\/\S+$/i.test(text) ? { name: text, url: text } : { name: text };
}

export const isNonCommercial = (license = "") => /\bby(-[a-z]+)*-nc\b|non-?commercial|not for commercial/i.test(license);
// A model alone has no license to ask for; a voice or author does.
const lacksLicense = (c: Credit) => isStated(c) && !c.license && !(c.made && !c.author && !c.source);

export function creditLine(c: Credit, withLicense = true): string {
  const by = [c.title && `"${c.title}"`, c.author && `by ${c.author}`].filter(Boolean).join(" ");
  return [by, c.made, withLicense && c.license && licenseInfo(c.license).name, c.source].filter(Boolean).join(", ");
}

export interface CreditGroup<T extends Credit = Credit> { title: string; url?: string; note?: string; credits: T[] }

const byName = (a: { title?: string }, b: { title?: string }) => (a.title ?? "").localeCompare(b.title ?? "", undefined, { numeric: true, sensitivity: "base" });

// What to look at before publishing, and every credit under its license.
export function groupCredits<T extends Credit>(credits: T[]): { check: CreditGroup<T>[]; groups: CreditGroup<T>[] } {
  const sorted = [...credits].sort(byName);
  const check = [
    { title: "Not for commercial use", note: "Their licenses only allow projects that earn no money.", credits: sorted.filter((c) => isNonCommercial(c.license)) },
    { title: "License not stated", note: "Ask the author, or look at where it is from.", credits: sorted.filter(lacksLicense) },
    { title: "No credit given", note: "Say where these are from, or that they are your own work.", credits: sorted.filter((c) => !isStated(c)) },
  ].filter((g) => g.credits.length);
  const licensed = new Map<string, CreditGroup<T>>();
  const [made, own]: T[][] = [[], []];
  for (const c of sorted) {
    if (c.license === ownWork) own!.push(c);
    else if (c.license) {
      const { name, url } = licenseInfo(c.license);
      const group = licensed.get(name) ?? { title: name, url, credits: [] };
      group.credits.push(c);
      licensed.set(name, group);
    } else if (c.made && !lacksLicense(c)) made!.push(c);
  }
  return {
    check,
    groups: [...[...licensed.values()].sort(byName), { title: "Made with AI", credits: made! }, { title: ownWork, credits: own! }].filter((g) => g.credits.length),
  };
}

const escaped = (text: string) => text.replace(/[\\`*_[\]<>#|]/g, "\\$&");
const escapedLine = (line: string, source = "") => (source && line.endsWith(source) ? escaped(line.slice(0, -source.length)) + (/^https?:\/\/[^\s<>]+$/.test(source) ? `<${source}>` : escaped(source)) : escaped(line));

// The credits as a text to paste, or as Markdown for a CREDITS.md.
export function creditsText(title: string, credits: Credit[], markdown = false): string {
  const { check, groups } = groupCredits(credits);
  const heading = (level: number, text: string) => (markdown ? `${"#".repeat(level)} ${escaped(text)}` : text);
  const block = (level: number, g: CreditGroup, withLicense: boolean) => [
    heading(level, g.title),
    ...(g.note ? [g.note] : []),
    ...(g.url && g.url !== g.title ? [markdown ? `<${g.url}>` : g.url] : []),
    g.credits.map((c) => {
      const line = creditLine(c, withLicense) || "Unnamed";
      return `- ${markdown ? escapedLine(line, c.source) : line}`;
    }).join("\n"),
  ].join(markdown ? "\n\n" : "\n");
  return [
    heading(1, title),
    ...(check.length ? [heading(2, "To sort out before publishing"), ...check.map((g) => block(3, g, true))] : []),
    ...groups.map((g) => block(2, g, false)),
  ].join("\n\n") + "\n";
}
