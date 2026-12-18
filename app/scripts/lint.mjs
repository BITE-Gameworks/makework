// The repo's rules that a pattern can check (AGENTS.md "Consistency" and "Conventions"), so they hold without anyone
// remembering them: `npm run lint`, run in CI next to the typecheck and the tests. Each problem says what to use.
// A line can opt out with a `lint-allow: <why>` comment.
import { readdirSync, readFileSync } from "node:fs";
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
];

const comment = /^\s*(\/\/|\/?\*)/;

// The problems in one file's text; `file` is its path (forward slashes), which decides the rules that apply.
export function lintText(file, text) {
  const problems = [];
  const name = file.replaceAll("\\", "/");
  text.split("\n").forEach((line, index) => {
    if (comment.test(line) || line.includes("lint-allow")) return;
    for (const r of rules) {
      if (!r.files.test(name) || r.skip?.test(name) || r.unless?.test(line) || !r.pattern.test(line)) continue;
      problems.push({ file: name, line: index + 1, rule: r.rule, message: r.message });
    }
  });
  return problems;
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
  const problems = [...walk(path.join(root, "src"), /\.(ts|tsx|css)$/), ...walk(path.join(root, "electron"), /\.(js|cjs)$/)]
    .flatMap((file) => lintText(path.relative(root, file), readFileSync(file, "utf8")));
  for (const p of problems) console.log(`${p.file}:${p.line} ${p.rule}: ${p.message}`);
  if (problems.length) {
    console.log(`\n${problems.length} problem${problems.length === 1 ? "" : "s"}.`);
    process.exit(1);
  }
}
