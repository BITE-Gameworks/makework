// A web page's text as markdown the app shows (markdown/parse.ts): headings, lists, tables, code with its language,
// links and pictures. What only works with scripts or belongs to the site around the text is left out.
import { trimEnd } from "../../../../core/text";
import { absolute, squash } from "../../../pageCopy";

export interface MarkdownOptions {
  url: string;
  // What to write for a picture's address: a path in the archive, "" for one that isn't kept.
  picture(address: string): string;
}

const skipped = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "BUTTON", "SELECT", "TEXTAREA", "NAV", "FOOTER", "DIALOG", "CANVAS", "LINK", "META"]);
const blocks = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "BODY", "DD", "DETAILS", "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FORM", "H1", "H2", "H3",
  "H4", "H5", "H6", "HEADER", "HGROUP", "HR", "IFRAME", "LI", "MAIN", "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE", "UL", "VIDEO",
]);
// Links beside a heading that point at it, and line numbers beside code.
const extras = ".headerlink, .anchor, .anchorjs-link, .hash-link, .header-anchor, .heading-anchor, .sr-only, .visually-hidden, .linenos, .lineno, .line-numbers-rows, .copybtn";

const isElement = (node: Node): node is Element => node.nodeType === 1;
const tagOf = (node: Node) => node.nodeName.toUpperCase();

function isLeftOut(element: Element): boolean {
  if (skipped.has(tagOf(element)) || element.matches(extras)) return true;
  return element.getAttribute("aria-hidden") === "true" && !element.querySelector("img, pre, code");
}

const hasBlocks = (element: Element) => [...element.querySelectorAll("*")].some((e) => blocks.has(tagOf(e)));

const languageClass = /(?:^|\s)(?:language|lang|highlight-source|highlight|brush:)[-\s]?([\w+#.-]+)/i;
const noLanguage = /^(default|text|txt|plain|plaintext|none|notranslate|highlight|console-output|source|wrapper)$/i;

function languageOf(pre: Element): string {
  const places = [pre.querySelector("code"), pre, pre.parentElement, pre.parentElement?.parentElement];
  for (const place of places) {
    const named = place?.getAttribute("data-lang") ?? place?.getAttribute("data-language") ?? languageClass.exec(place?.getAttribute("class") ?? "")?.[1];
    if (named && !noLanguage.test(named) && /^[\w+#.-]+$/.test(named)) return named.toLowerCase();
  }
  return "";
}

// Code as it reads: highlighters put each line in an element, with or without the line break between them.
function codeText(node: Node): string {
  if (node.nodeType === 3) return node.nodeValue ?? "";
  if (!isElement(node)) return "";
  if (tagOf(node) === "BR") return "\n";
  if (["BUTTON", "STYLE", "SCRIPT", "SVG"].includes(tagOf(node)) || node.matches(extras)) return "";
  const text = [...node.childNodes].map(codeText).join("");
  return ["DIV", "LI", "TR", "P"].includes(tagOf(node)) && !text.endsWith("\n") ? `${text}\n` : text;
}

function codeBlock(pre: Element): string {
  const code = codeText(pre).replaceAll("\u00a0", " ").replace(/^\n+/, "").trimEnd();
  if (!code) return "";
  const fence = "`".repeat(Math.max(3, ...[...code.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)));
  return `${fence}${languageOf(pre)}\n${code}\n${fence}`;
}

const wrapped = (text: string, mark: string) => {
  const inner = text.trim();
  if (!inner) return text;
  return `${/^\s/.test(text) ? " " : ""}${mark}${inner}${mark}${/\s$/.test(text) ? " " : ""}`;
};

const indented = (text: string, by: string) => text.split("\n").map((line, i) => (i > 0 && line ? by + line : line)).join("\n");
// Addresses end at the first bracket or space in the app's markdown.
const linkAddress = (address: string) => address.replaceAll("(", "%28").replaceAll(")", "%29").replaceAll(" ", "%20");

export function toMarkdown(root: Element, options: MarkdownOptions): string {
  const picture = (img: Element): string => {
    const from = img.getAttribute("src") || img.getAttribute("data-src") || (img.getAttribute("srcset") ?? "").trim().split(/\s+/)[0] || "";
    const kept = options.picture(absolute(from, options.url));
    return kept ? `![${squash(img.getAttribute("alt") ?? "").replaceAll(/[[\]]/g, "")}](${linkAddress(kept)})` : "";
  };

  const inline = (node: Node): string => {
    if (node.nodeType === 3) return (node.nodeValue ?? "").replaceAll(/\s+/g, " ");
    if (!isElement(node) || isLeftOut(node)) return "";
    const inner = () => [...node.childNodes].map(inline).join("");
    switch (tagOf(node)) {
      case "BR": return "  \n";
      case "IMG": return picture(node);
      case "B": case "STRONG": return wrapped(inner().replaceAll("**", ""), "**");
      case "I": case "EM": return wrapped(inner().replaceAll(/(?<!\*)\*(?!\*)/g, ""), "*");
      case "S": case "DEL": return wrapped(inner(), "~~");
      case "CODE": case "KBD": case "SAMP": case "TT": {
        const text = squash(node.textContent ?? "").replaceAll("`", "'");
        return text ? `\`${text}\`` : "";
      }
      case "INPUT": return node.getAttribute("type") === "checkbox" ? (node.hasAttribute("checked") ? "[x] " : "[ ] ") : "";
      case "A": {
        const text = inner();
        const address = absolute(node.getAttribute("href") ?? "", options.url);
        const label = squash(text);
        // Many headings are links to themselves.
        if (node.closest("h1, h2, h3, h4, h5, h6") && address.split("#")[0] === options.url.split("#")[0]) return text;
        // A picture that is a link stays a picture: the app has no links around pictures.
        if (!address || !label || label.startsWith("![") || address.startsWith("data:")) return text;
        return `${/^\s/.test(text) ? " " : ""}[${label.replaceAll(/[[\]]/g, "")}](${linkAddress(address)})${/\s$/.test(text) ? " " : ""}`;
      }
      default: return inner();
    }
  };
  const line = (nodes: readonly Node[]) => nodes.map(inline).join("").replaceAll(/[ \t]+(?!\n)/g, " ").replaceAll(/ *\n */g, "  \n").trim();
  const oneLine = (element: Element) => squash(line([...element.childNodes]));

  const list = (element: Element): string => {
    const ordered = tagOf(element) === "OL";
    let n = Number(element.getAttribute("start")) || 1;
    const items: string[] = [];
    for (const child of element.children) {
      if (isLeftOut(child)) continue;
      const text = content(child, true);
      if (!text) continue;
      const mark = ordered ? `${n++}. ` : "- ";
      items.push(mark + indented(text, " ".repeat(mark.length)));
    }
    return items.join("\n");
  };

  const definitions = (element: Element): string => {
    const items: string[] = [];
    for (const child of element.children) {
      // Newer pages put each term and its text in a div.
      if (tagOf(child) === "DIV") items.push(definitions(child));
      else if (tagOf(child) === "DT") {
        const code = child.matches(".sig") || (!!child.querySelector("code") && !child.querySelector("p"));
        const text = code ? `\`${squash(codeText(child)).replaceAll("`", "'").replace(/[¶#]$/, "").trim()}\`` : wrapped(oneLine(child).replaceAll("**", ""), "**");
        if (text && text !== "``") items.push(`- ${text}`);
      } else if (tagOf(child) === "DD") {
        const text = content(child);
        if (text) items.push(items.length ? `\n  ${indented(text, "  ")}\n` : text);
      }
    }
    return items.join("\n").trim();
  };

  const table = (element: Element): string => {
    // A table that only holds code beside its line numbers.
    const code = element.querySelector("td.code pre, td:last-child > pre, td:last-child > .highlight pre");
    if (code && element.querySelectorAll("tr").length === 1) return codeBlock(code);
    const rows = [...element.querySelectorAll("tr")].filter((row) => row.closest("table") === element)
      .map((row) => [...row.children].filter((c) => /^T[HD]$/.test(tagOf(c))).map((cell) => squash(line([...cell.childNodes])).replaceAll("|", String.raw`\|`)));
    const width = Math.max(0, ...rows.map((r) => r.length));
    if (!width) return "";
    const row = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? "").join(" | ")} |`;
    return [row(rows[0]), row(new Array<string>(width).fill("---")), ...rows.slice(1).map(row)].join("\n");
  };

  // Something from elsewhere shown in the page, as a link to it.
  const embedded = (element: Element): string => {
    const address = absolute(element.getAttribute("src") ?? element.querySelector("source")?.getAttribute("src") ?? "", options.url);
    return address && !address.startsWith("data:") ? `[${squash(element.getAttribute("title") ?? "") || new URL(address).host}](${linkAddress(address)})` : "";
  };

  const block = (element: Element): string => {
    const tag = tagOf(element);
    if (/^H[1-6]$/.test(tag)) {
      const text = trimEnd(oneLine(element), "¶#\u200b").trim();
      return text ? `${"#".repeat(Number(tag[1]))} ${text}` : "";
    }
    switch (tag) {
      case "PRE": return codeBlock(element);
      case "UL": case "OL": return list(element);
      case "DL": return definitions(element);
      case "TABLE": return table(element);
      case "HR": return "---";
      case "IFRAME": case "VIDEO": return embedded(element);
      case "BLOCKQUOTE": return content(element).split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");
      case "SUMMARY": return wrapped(oneLine(element).replaceAll("**", ""), "**");
      default: return content(element);
    }
  };

  // The blocks in an element, and the text between them as paragraphs. `tight`: a list right after text, as in list items.
  const content = (element: Element, tight = false): string => {
    const parts: string[] = [];
    let text: Node[] = [];
    const flush = () => {
      const paragraph = line(text);
      if (paragraph) parts.push(paragraph);
      text = [];
    };
    for (const node of element.childNodes) {
      if (!isElement(node)) {
        text.push(node);
        continue;
      }
      if (isLeftOut(node)) continue;
      // Elements of the site's own (custom elements, a link around a card) are blocks when they hold some.
      if (!blocks.has(tagOf(node)) && !hasBlocks(node)) {
        text.push(node);
        continue;
      }
      flush();
      const made = block(node);
      if (made) parts.push(made);
    }
    flush();
    const isList = (part: string) => /^([-*]|\d+\.) /.test(part);
    return parts.reduce((all, part) => (all ? `${all}${tight && isList(part) ? "\n" : "\n\n"}${part}` : part), "");
  };

  return content(root).replaceAll(/\n{3,}/g, "\n\n").trim();
}
