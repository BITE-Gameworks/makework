// The repo's rules that a pattern can check (AGENTS.md, docs/ui.md), so they hold without anyone
// remembering them: `npm run lint`, run in CI next to the typecheck and the tests. Each problem says what to use.
// A line can opt out with a `lint-allow: <why>` comment. lint-known.json counts the older problems of rules that came
// later, by rule and file: more than that fails, and `npm run lint -- --known` lowers the counts once some are gone.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./isMain.mjs";

const code = /\.(ts|tsx)$/;
const dragRegion = "A hidden kept view keeps its window drag area over the view shown in its place, eating its " +
  "clicks: window dragging belongs to the shell's bars (tab bar, workspace bar, channel bar).";
const rules = [
  {
    rule: "native-picker", files: /\.tsx$/, pattern: /<(select|datalist)[\s>/]/,
    message: "A native <select> or <datalist> ignores the theme: use ui/Select or ui/Combobox.",
  },
  {
    rule: "autofocus", files: /\.tsx$/, pattern: /\bauto[fF]ocus\b/,
    message: "Browsers honor autofocus once per page: use ref={focusWhenShown} (ui/focus.ts).",
  },
  {
    rule: "browser-dialog", files: code, pattern: /\b(?:window|globalThis)\.(?:prompt|alert|confirm)\s*\(/,
    message: "Electron has no prompt() (it throws) and the browser's dialogs ignore the theme: use ui/Dialog or ui/ConfirmPrompt.",
  },
  {
    rule: "clipboard", files: code, pattern: /clipboard\??\.writeText\s*\(/,
    skip: /(^|\/)src\/(core\/clipboard\.ts|node\/page\.ts)$/,
    message: "A refused copy would go unnoticed: use copyText (core/clipboard.ts), or copyToClipboard or createCopied (ui/clipboard.ts).",
  },
  {
    rule: "drag-region", files: code, pattern: /\bdata-drag-region\b/,
    skip: /(^|\/)src\/(shell\/(TabBar|WorkspaceBar|ChannelBar|Auth)|plugins\/builtin\/code\/TerminalWindow)\.tsx$/,
    message: dragRegion,
  },
  {
    rule: "drag-region", files: /\.css$/, pattern: /app-region:\s*drag\b/, skip: /(^|\/)src\/shell\/shell\.css$/,
    message: dragRegion,
  },
  {
    rule: "hex-color", files: /\.css$/, pattern: /#[0-9a-fA-F]{3,8}\b/, unless: /mask-image/,
    message: "Colors come from the theme: use a var(--mw-...) color (a mask's #000 is fine).",
  },
  {
    rule: "font-size", files: /\.css$/, pattern: /font-size:/,
    unless: /font-size:\s*(var\(--mw-(text-[a-z]+|font-size)\)|var\(--shape-font-size\)|1em|inherit)\s*(!important)?\s*;/,
    message: "Text sizes come from the scale in theme/base.css: var(--mw-text-small), -base, -large or -title. " +
      "Only display text (big numbers, emoji) goes larger, with a lint-allow saying so.",
  },
  {
    rule: "radius", files: /\.css$/, pattern: /border-radius:[^;]*\d(px|em|rem)/, unless: /var\(--mw-radius|999px|\b0px\b/,
    message: "Corners come from the theme: var(--mw-radius) (or mw-box), 50% or 999px for round ones.",
  },
  {
    rule: "font-weight", files: /\.css$/, pattern: /font-weight:/, unless: /font-weight:\s*(400|500|600|700|inherit)\b/,
    message: "Weights are 400, 500, 600 or 700, so text set apart looks set apart on purpose.",
  },
  {
    rule: "font-family", files: /\.css$/, pattern: /font-family:/, unless: /font-family:\s*(var\(--mw-font|inherit)/,
    message: "Fonts come from the theme: var(--mw-font-ui) or var(--mw-font-mono).",
  },
  {
    rule: "timing", files: /\.css$/, pattern: /transition:[^;]*\b\d+(\.\d+)?m?s\b/, unless: /\b0s\b/,
    message: "Transitions use var(--mw-duration) or var(--mw-quick), which the theme and reduced motion set.",
  },
  {
    rule: "rgb-color", files: /\.css$/, pattern: /\b(rgba?|hsla?)\((?!from )/,
    message: "Colors come from the theme: use a var(--mw-...) color, mixed with color-mix() if needed.",
  },
  {
    rule: "search-field", files: /\.tsx$/, pattern: /type="search"/, skip: /(^|\/)src\/ui\/(SearchField|SearchBox|Select)\.tsx$/,
    message: "A search or filter box is ui/SearchField (ui/SearchBox with suggestions).",
  },
  {
    rule: "checkbox", files: /\.tsx$/, pattern: /type="checkbox"/, skip: /(^|\/)src\/ui\/Checkbox\.tsx$/,
    message: "A yes or no choice is ui/Checkbox (with label, or aria-label when a column or field names it).",
  },
  {
    rule: "disclosure", files: /\.tsx$/, pattern: /["'][+−]["']\s*:\s*["'][+−-]["']/,
    message: "Folding uses the expanded and collapsed icons (as design/fields Section), not + and - text.",
  },
  {
    rule: "is-packaged", files: /(^|\/)electron\/[^/]+\.(js|cjs)$/, pattern: /\bapp\.isPackaged\b/,
    skip: /(^|\/)electron\/installed\.js$/,
    message: "Electron counts the dev runs' renamed MakeWork-dev.exe as packaged: use `installed` (electron/installed.js).",
  },
  {
    rule: "endless-animation", files: /\.css$/, pattern: /animation:[^;]*\binfinite\b/, unless: /\bsteps\(/,
    message: "An endless animation draws every frame while it shows: play it a few times, then in steps() (voice.css has examples), " +
      "or use .mw-spinner.",
  },
  {
    rule: "whole-log", files: code, pattern: /\.log\(\)\s*\??\.(at|find|findLast|some)\(/,
    message: "ledger.log() goes through the whole history, and old changes are gone once it is compacted: use ledger.latestHash, " +
      "publicKeysOf (p2p/memberKeys.ts) for a member's key or id, or a Map built once.",
  },
  {
    rule: "trim-pattern", files: code, pattern: /\.replace\(\/(\[[^\]]*\]|\\?.)[+*]\$\//,
    message: "A pattern like /x+$/ is slow on long text: use trimEnd, trimStart or trimChars (core/text.ts).",
  },
  {
    rule: "shortcut-key", files: /(^|\/)src\/plugins\/builtin\/.*\.tsx?$/, pattern: /\.key(\.toLowerCase\(\))?\s*===?\s*"[a-zA-Z]"/,
    message: "People can't rebind a key compared by hand: use a keymap (createKeymap in core/keymap.ts, keymap.find).",
  },
  {
    rule: "download-link", files: code, pattern: /\.download\s*=[^=]|<a\s[^>]*\sdownload\b/, skip: /(^|\/)src\/ui\/saveBlob\.ts$/,
    message: "On desktop content is another origin, so a download link navigates the page and leaves calls: use saveContent or saveBlob (ui/download.ts).",
  },
  {
    rule: "web-frame", files: /\.tsx$/, pattern: /<(webview|iframe)[\s>]/,
    skip: /(^|\/)src\/(messaging\/VideoEmbedView|plugins\/SandboxFrame|plugins\/builtin\/bookmarks\/Reader)\.tsx$/,
    message: "A web page inside a view goes through ChannelContext.showPage (plugins/livePages.ts), never a frame of its own.",
  },
  {
    rule: "policy-clock", files: /(^|\/)src\/p2p\/policy\.ts$/, pattern: /\bDate\.now\(|\bnew Date\(\)/,
    message: "Every member must judge a commit alike: read the commit's time, never the clock (decision 0008).",
  },
];

const dashOrEmoji = /[\u2013\u2014\u{1F300}-\u{1FAFF}]/u;
const hoverMessage = "Touch screens keep :hover on whatever a finger touched last: put it inside @media (hover: hover).";
const pluginMessage = "A plugin never imports another one's code: meet through a contract any plugin can use (ShareTarget, LinkProvider, " +
  "ExportProvider, FileSource), or move the shared part to ui/, canvas/ or builtin/media/. If neither fits, propose a contract first.";

// Folders in plugins/builtin/ whose code is shared by the plugins, and the pieces of plugins every view may use.
const sharedFolders = new Set(["canvas", "generate", "media"]);
const sharedPieces = /^(design\/fields|design\/design\.css|code\/code\.css|code\/TabClose)$/;

function pluginImports(name, text) {
  const own = /(?:^|\/)src\/plugins\/builtin\/([^/]+)\/(.+)$/.exec(name);
  if (!own) return [];
  const found = [];
  text.split("\n").forEach((line, index) => {
    if (comment.test(line) || line.includes("lint-allow")) return;
    for (const [, from] of line.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*"(\.[^"?]+)/g)) {
      const target = path.posix.join(own[1], path.posix.dirname(own[2]), from);
      const folder = target.split("/")[0];
      if (target.startsWith("..") || !target.includes("/") || folder === own[1] || sharedFolders.has(folder) || sharedPieces.test(target)) continue;
      found.push(index + 1);
    }
  });
  return found;
}

// The lines whose :hover selector stands outside @media (hover: hover).
function looseHovers(text) {
  const found = [];
  const open = [];
  let selector = "";
  let line = 1;
  const lines = text.split("\n");
  for (const char of text.replace(/\/\*[\s\S]*?\*\//g, (gone) => gone.replace(/[^\n]/g, " "))) {
    if (char === "\n") line++;
    if (char === "{") {
      const hovers = /:hover\b/.test(selector) && !selector.trim().startsWith("@");
      if (hovers && !open.some((s) => /hover:\s*hover/.test(s)) && !lines[line - 1].includes("lint-allow")) found.push(line);
      open.push(selector);
    }
    if (char === "}") open.pop();
    selector = char === "{" || char === "}" || char === ";" ? "" : selector + char;
  }
  return found;
}

const comment = /^\s*(\/\/|\/?\*)/;

// The problems in one file's text; `file` is its path (forward slashes), which decides the rules that apply.
export function lintText(file, text) {
  const problems = [];
  const name = file.replaceAll("\\", "/");
  const add = (line, rule, message) => problems.push({ file: name, line, rule, message });
  if (/(^|\/)src\/.*\.test\.tsx?$/.test(name)) add(1, "test-place", "Tests live in app/tests/, mirroring src/, never next to the code.");
  if (name.endsWith(".css")) for (const line of looseHovers(text)) add(line, "hover", hoverMessage);
  for (const line of pluginImports(name, text)) add(line, "plugin-import", pluginMessage);
  text.split("\n").forEach((line, index) => {
    if (comment.test(line) && dashOrEmoji.test(line) && !line.includes("lint-allow"))
      add(index + 1, "comment-style", "No dashes or emojis in comments: use a comma, a colon, parentheses or a new sentence.");
    if (comment.test(line) || line.includes("lint-allow")) return;
    for (const r of rules) {
      if (!r.files.test(name) || r.skip?.test(name) || r.unless?.test(line) || !r.pattern.test(line)) continue;
      add(index + 1, r.rule, r.message);
    }
  });
  return problems;
}

const countOf = (problems) => {
  const counts = {};
  for (const { rule, file } of problems) (counts[rule] ??= {})[file] = (counts[rule][file] ?? 0) + 1;
  return counts;
};

// The problems of each rule and file that has more of them than `known` counts.
export function newProblems(problems, known) {
  const counts = countOf(problems);
  return problems.filter(({ rule, file }) => counts[rule][file] > (known[rule]?.[file] ?? 0));
}

// `known` with every count lowered to what is left. It never goes up.
export function lowered(problems, known) {
  const counts = countOf(problems);
  return Object.fromEntries(Object.entries(known).map(([rule, files]) => [rule, Object.fromEntries(Object.entries(files)
    .map(([file, count]) => [file, Math.min(count, counts[rule]?.[file] ?? 0)]).filter(([, count]) => count > 0))])
    .filter(([, files]) => Object.keys(files).length));
}

function* walk(dir, files) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full, files);
    else if (files.test(entry.name)) yield full;
  }
}

if (isMain(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const knownFile = path.join(root, "scripts", "lint-known.json");
  const known = JSON.parse(readFileSync(knownFile, "utf8"));
  const all = [...walk(path.join(root, "src"), /\.(ts|tsx|css)$/), ...walk(path.join(root, "electron"), /\.(js|cjs)$/)]
    .flatMap((file) => lintText(path.relative(root, file), readFileSync(file, "utf8")));
  if (process.argv.includes("--known")) writeFileSync(knownFile, `${JSON.stringify(lowered(all, known), null, 2)}\n`);
  const problems = newProblems(all, known);
  for (const p of problems) console.log(`${p.file}:${p.line} ${p.rule}: ${p.message}`);
  if (problems.length) {
    console.log(`\n${problems.length} problem${problems.length === 1 ? "" : "s"}.`);
    if (problems.some(({ rule, file }) => known[rule]?.[file]))
      console.log("Some of these files had older problems of the same rule (lint-known.json), listed too: fix the one you added.");
    process.exit(1);
  }
}
