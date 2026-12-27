// Terminals of code channels (desktop): a shell in the project the channel was imported from (project.ts) or in its
// run folder, or a Run's command in the run folder. They live here, not in the view, so a running program keeps going
// (and keeps its output) while the member is elsewhere. A terminal can be popped out into a terminal window
// (TerminalWindow.tsx); its tab stays here, marked away, until it returns.
import { needsAnswer } from "../../../core/attention";
import { brokenAtSpace, pathsIn } from "./terminalPaths";
import { createEffect, createRoot, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { desktop, desktopError, type TerminalState } from "../../../core/desktop";
import { openContextMenu } from "../../../ui/contextMenu";
import { pageLink, type SidebarTerminal, type ToPage } from "./awayTerminals";
import { themeColors } from "./editor";
import { copyToClipboard } from "../../../ui/clipboard";
import { openFile } from "../../../core/files";
import { mimeOfName } from "../../../core/fileNames";
import { showToast } from "../../../core/notices";
import { readJson, writeJson } from "../../../core/storage";

export interface CodeTerminal {
  key: number;
  title: string;
  command: string | null;
  running: boolean;
  starting?: boolean;
  exitCode: number | null;
  // In its own terminal window.
  away: boolean;
  // What the tab shows instead of its title while a known program (an agent) runs in it.
  label?: string | null;
  // A sub agent's terminal: its parent's key, shown in the parent's sidebar instead of as a tab.
  parent?: number;
  role?: string;
  // What the sub agent said it did.
  summary?: string;
  // Files the agent in it showed, by their path in the terminal's folder.
  shown?: string[];
  // The coding agent CLI that ran in it (claude, codex, copilot, opencode), its model, and for a sub agent the bot
  // that started it: what resuming needs.
  agent?: string;
  model?: string;
  botId?: number;
  // The Coding agent bot the agent in it works as, once picked or connected.
  coderId?: number;
  // The agent's own session id, once known: started with it, or matched to its records.
  sessionId?: string;
  // Output came in the last moments: agents animate while they work and go quiet when they wait for the member.
  busy?: boolean;
}

// What is kept of a terminal for resuming it after a restart.
export type SavedTerminal = Pick<CodeTerminal, "key" | "title" | "agent" | "model" | "role" | "parent" | "botId" | "sessionId" | "coderId">;
const savedKey = (place: string) => `code.terminals.${place}`;
export const savedTerminals = (place: string) => readJson<SavedTerminal[]>(savedKey(place), []);
export const forgetTerminals = (place: string) => writeJson(savedKey(place), []);
// Not while the page closes: what was open then is what resumes.
let closingPage = false;
if (typeof window !== "undefined") window.addEventListener("beforeunload", () => { closingPage = true; });
function saveTerminals(place: string) {
  if (closingPage) return;
  writeJson(savedKey(place), (terminals[place] ?? []).map(({ key, title, agent, model, role, parent, botId, sessionId, coderId }) => ({ key, title, agent, model, role, parent, botId, sessionId, coderId })));
}
const resumable = new Set(["claude", "codex", "copilot", "opencode"]);

// Agents and tools that take over a terminal, by program name, as their tabs are named.
const programLabels: Record<string, string> = {
  claude: "Claude Code", codex: "Codex", copilot: "Copilot", opencode: "OpenCode", gemini: "Gemini", aider: "Aider",
  amp: "Amp", cursor: "Cursor", "cursor-agent": "Cursor", goose: "Goose", vim: "Vim", nvim: "Neovim", nano: "nano",
  htop: "htop", top: "top", less: "less", man: "man", python: "Python", python3: "Python", node: "Node",
};
const shells = new Set(["bash", "zsh", "fish", "sh", "dash", "ksh", "nu", "pwsh", "powershell", "cmd", "login"]);
const knownProgram = (name: string) => programLabels[name.toLowerCase().replace(/\.exe$/, "")] ?? null;
// Agents run on Node often show as "node": their window title then names them.
const labelFromTitle = (title: string) => {
  const word = /\b(claude|codex|copilot|opencode|gemini|aider|goose)\b/i.exec(title)?.[1];
  return word ? knownProgram(word) : null;
};
// Whether its coding agent runs in it now, rather than its shell or another program.
export const agentInFront = (t: CodeTerminal) => !!t.agent && t.label === programLabels[t.agent];
export const tabTitle = (t: CodeTerminal) => t.label || t.title;
// A tab's tooltip. Its own title joins a program's name, so tabs running the same agent can be told apart.
export function tabHint(t: CodeTerminal): string {
  const notes = [t.label ? t.title : "", t.away ? "in its own window" : ""].filter(Boolean);
  return notes.length ? `${tabTitle(t)} (${notes.join(", ")})` : tabTitle(t);
}

// The wanted title, or with the lowest free number when another tab has it: "Console", "Console 2", "Console 3".
export function freeTitle(wanted: string, taken: string[]): string {
  if (!taken.includes(wanted)) return wanted;
  const base = wanted.replace(/ \d+$/, "");
  let title = base;
  for (let n = 2; taken.includes(title); n++) title = `${base} ${n}`;
  return title;
}

// The sub agent whose terminal the panel shows in place of its parent's, by the parent's key.
const [viewing, setViewing] = createStore<Record<number, number | null>>({});
export const viewedAgent = (parent: number) => viewing[parent] ?? null;
export const viewAgent = (parent: number, child: number | null) => setViewing(parent, child);

export interface Screen {
  term: Terminal;
  fit: FitAddon;
  element: HTMLDivElement;
}

interface Live extends Screen {
  opened: boolean;
  process: number | null;
  options: { workspaceId: string; channelId: number; shell?: string; workspaceName?: string; project?: string; coderId?: number };
  program: string | null;
  windowTitle: string;
}

// By place (`workspace:channel`).
const [terminals, setTerminals] = createStore<Record<string, CodeTerminal[]>>({});
const [activeKeys, setActiveKeys] = createStore<Record<string, number | null>>({});
export { terminals };
export const activeTerminal = (place: string) => activeKeys[place] ?? null;
export const setActiveTerminal = (place: string, key: number | null) => setActiveKeys(place, key);
const [shown, setShown] = createSignal<Record<string, boolean>>({});
export const panelShown = (place: string) => shown()[place] === true;
export const showPanel = (place: string, on: boolean) => setShown({ ...shown(), [place]: on });

const live = new Map<number, Live>();
const byProcess = new Map<number, { place: string; key: number }>();
let nextKey = 1;
let listening = false;

export const exitLine = (code: number) => `\r\n\x1b[2m[Exited with code ${code}]\x1b[0m\r\n`;
export const commandLine = (command: string) => `\x1b[2m$ ${command.replaceAll("\n", "\r\n")}\x1b[0m\r\n`;

function listen() {
  if (listening || !desktop?.code) return;
  listening = true;
  watchTheme();
  linkWindows();
  desktop.code.onTerminal((process, event) => {
    if (event.returned) return void returned(process, event.returned);
    const owner = byProcess.get(process);
    const entry = owner && live.get(owner.key);
    if (!owner || !entry) return;
    if (event.program !== undefined) {
      entry.program = event.program;
      relabel(owner.place, owner.key);
    }
    if (event.data !== undefined) {
      entry.term.write(event.data);
      collectImages(owner.place, owner.key, process, event.data);
      markBusy(owner.place, owner.key);
    }
    if (event.closes) return closeTerminal(owner.place, owner.key);
    if (event.exit !== undefined) {
      entry.term.write(exitLine(event.exit));
      update(owner.place, owner.key, { running: false, exitCode: event.exit });
    }
  });
}

export const sidebarTerminal = (t: CodeTerminal): SidebarTerminal => ({ ...t, shown: [...t.shown ?? []], process: processOfTerminal(t.key) });

// Keeps the windows of popped-out terminals told of what their sidebar shows, and does what is asked there.
function linkWindows() {
  const send = (place: string, t: CodeTerminal) => {
    const process = processOfTerminal(t.key);
    if (process != null) link.send(process, { terminal: sidebarTerminal(t), agents: childTerminals(place, t.key).map(sidebarTerminal) });
  };
  const link = pageLink((message: ToPage) => {
    const owner = byProcess.get(message.process);
    const item = owner && terminalItem(owner.place, owner.key);
    const entry = owner && live.get(owner.key);
    if (!item || !entry) return;
    if (message.kind === "hello") send(owner.place, item);
    else if (message.kind === "shown") addShown(owner.place, owner.key, message.path);
    else if (message.kind === "program") {
      if (message.program !== undefined) entry.program = message.program;
      if (message.windowTitle !== undefined) entry.windowTitle = message.windowTitle;
      relabel(owner.place, owner.key);
    } else if (childTerminals(owner.place, owner.key).some((t) => t.key === message.key)) {
      if (message.kind === "open") void popOut(owner.place, message.key);
      else closeTerminal(owner.place, message.key);
    }
  });
  createRoot(() => createEffect(() => {
    for (const [place, list] of Object.entries(terminals)) for (const t of list) if (t.away) send(place, t);
  }));
}

const update = (place: string, key: number, changes: Partial<CodeTerminal>) => setTerminals(place, (t) => t.key === key, changes);

const quietMs = 2500;
const quietTimers = new Map<number, ReturnType<typeof setTimeout>>();
// An agent that worked while the member was elsewhere and went quiet is done or has a question. Said once until they
// are back.
const leastWorkMs = 1500;
const busySince = new Map<number, number>();
const toldQuiet = new Set<number>();
if (typeof window !== "undefined") window.addEventListener("focus", () => toldQuiet.clear());
function wentQuiet(place: string, key: number) {
  const worked = Date.now() - quietMs - (busySince.get(key) ?? Date.now());
  busySince.delete(key);
  const item = terminalItem(place, key);
  if (!item?.running || !item.label || item.parent !== undefined || worked < leastWorkMs || document.hasFocus() || toldQuiet.has(key)) return;
  toldQuiet.add(key);
  needsAnswer({ tag: `terminal:${key}`, title: `${item.label} is waiting for you`, body: "It is done or has a question." });
}
function markBusy(place: string, key: number) {
  clearTimeout(quietTimers.get(key));
  if (!terminalItem(place, key)?.busy) {
    busySince.set(key, Date.now());
    update(place, key, { busy: true });
  }
  quietTimers.set(key, setTimeout(() => {
    quietTimers.delete(key);
    update(place, key, { busy: false });
    wentQuiet(place, key);
  }, quietMs));
}

function relabel(place: string, key: number) {
  const entry = live.get(key);
  if (!entry) return;
  const program = entry.program;
  const inShell = !program || shells.has(program.toLowerCase().replace(/\.exe$/, ""));
  const label = inShell ? null : labelFromTitle(entry.windowTitle) ?? knownProgram(program) ?? program;
  if (label && !terminalItem(place, key)?.label) nudgeSize(key);
  update(place, key, { label });
  const word = /\b(claude|codex|copilot|opencode)\b/i.exec(`${program ?? ""} ${entry.windowTitle}`)?.[1]?.toLowerCase();
  if (!inShell && word && resumable.has(word) && terminalItem(place, key)?.agent !== word) {
    update(place, key, { agent: word });
    saveTerminals(place);
  }
}

const placeOf = (key: number) => Object.keys(terminals).find((place) => terminals[place]?.some((t) => t.key === key));

const imageExtension = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/i;
// Pictures by terminal and path, as object URLs, kept while the terminal is open.
const pictures = new Map<string, Promise<string | null>>();
export function terminalPicture(process: number, path: string): Promise<string | null> {
  const id = `${process}:${path}`;
  let picture = pictures.get(id);
  if (!picture) {
    picture = desktop!.code!.readTerminalFile(process, path)
      .then((file) => URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: mimeOfName(file.name) })), () => null);
    pictures.set(id, picture);
  }
  return picture;
}

async function firstPicture(process: number, paths: string[]): Promise<{ path: string; url: string } | null> {
  for (const path of paths) {
    const url = imageExtension.test(path) ? await terminalPicture(process, path) : null;
    if (url) return { path, url };
  }
  return null;
}

// Pictures the program names on screen, shown as thumbnails over the terminal once they are found on disk. Looked
// for on the screen (where broken lines are joined) a moment after output stops.
const collectMs = 300;
const collecting = new Map<number, ReturnType<typeof setTimeout>>();
function collectImages(place: string, key: number, process: number, data: string) {
  if (collecting.has(key) || !/[.]|\n/.test(data)) return;
  collecting.set(key, setTimeout(() => {
    collecting.delete(key);
    const term = live.get(key)?.term;
    if (!term) return;
    picturesOnScreen(term, process, (path) => !!terminalItem(place, key)?.shown?.includes(path), (path) => addShown(place, key, path));
  }, collectMs));
}

function picturesOnScreen(term: Terminal, process: number, known: (path: string) => boolean, found: (path: string) => void) {
  const buffer = term.buffer.active;
  const seen = new Set<string>();
  for (let y = buffer.viewportY + 1; y <= buffer.viewportY + term.rows; y++) {
    for (const { text, paths } of pathsIn(logicalLine(term, y).text)) {
      if (seen.has(text) || paths.some(known)) continue;
      seen.add(text);
      void firstPicture(process, paths).then((picture) => { if (picture && !known(picture.path)) found(picture.path); });
    }
  }
}

// The same for a terminal window's screen: call the result as output comes.
export function pictureCollector(term: Terminal, process: number, known: (path: string) => boolean, found: (path: string) => void): (data: string) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (data) => {
    if (timer || !/[.]|\n/.test(data)) return;
    timer = setTimeout(() => {
      timer = undefined;
      picturesOnScreen(term, process, known, found);
    }, collectMs);
  };
}

// A picture under the pointer while it rests on a path in the output, placed by its size once loaded: above the
// pointer, or below when there is no room.
let preview: HTMLImageElement | null = null;
const previewGap = 12;
type Anchor = { x: number; top: number; bottom: number };
function showPreview(at: Anchor, picture: Promise<string | null>) {
  void picture.then((url) => {
    if (!url) return;
    const img = preview ??= Object.assign(document.createElement("img"), { className: "code-terminal-preview mw-box" });
    img.onload = () => {
      const { width, height } = img.getBoundingClientRect();
      const above = at.top - previewGap - height;
      img.style.left = `${Math.max(8, Math.min(at.x - width / 2, window.innerWidth - width - 8))}px`;
      img.style.top = `${above >= 8 ? above : Math.min(at.bottom + previewGap, window.innerHeight - height - 8)}px`;
      img.style.visibility = "visible";
    };
    img.style.visibility = "hidden";
    img.src = url;
    document.body.append(img);
  });
}
const hidePreview = () => preview?.remove();

// Opens a file the terminal's program printed in the app's viewer.
export const showTerminalFile = (process: number, name: string) => showFirstFile(process, [name]);

async function readFirst(process: number, paths: string[]): Promise<{ name: string; bytes: Uint8Array }> {
  const [path, ...others] = paths;
  const reading = desktop!.code!.readTerminalFile(process, path);
  return others.length ? reading.catch(() => readFirst(process, others)) : reading;
}

async function showFirstFile(process: number, paths: string[]) {
  try {
    const file = await readFirst(process, paths);
    const mimeType = mimeOfName(file.name);
    const blob = new Blob([file.bytes as BlobPart], { type: mimeType });
    openFile({ name: file.name, mimeType, size: blob.size, read: async () => blob });
  } catch (e) {
    showToast(desktopError(e).message);
  }
}

function xtermTheme() {
  const c = themeColors();
  return { background: c.background, foreground: c.text, cursor: c.accent, selectionBackground: `${c.accent}55`, brightBlack: c.muted };
}

// Every screen of this page follows the theme.
const screens = new Set<Terminal>();
let watchingTheme = false;
function watchTheme() {
  if (watchingTheme) return;
  watchingTheme = true;
  new MutationObserver(() => {
    for (const term of screens) term.options.theme = xtermTheme();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-theme", "class"] });
}

type Cell = { x: number; y: number };
const pathChar = /[\w@.+\/~-]/;

// The text around buffer line `line` (1-based) that reads as one line: rows the terminal wrapped, and rows a program
// broke itself (agents' TUIs) where a path runs to the right edge and goes on at the start of the next row after its
// indent, or was broken at a space in it. `cells` gives each character's cell.
function logicalLine(term: Terminal, line: number): { text: string; cells: Cell[] } {
  const buffer = term.buffer.active;
  const row = (y: number) => buffer.getLine(y - 1)?.translateToString(false) ?? "";
  // What stands between row `y` and the next one: nothing or a space when it goes on there, null when it doesn't.
  const joint = (y: number): "" | " " | null => {
    const next = buffer.getLine(y);
    if (!next) return null;
    if (next.isWrapped) return "";
    const above = row(y).trimEnd();
    const below = row(y + 1).trimStart();
    if (above.length >= term.cols - 2 && pathChar.test(above.at(-1) ?? "") && pathChar.test(below[0] ?? "")) return "";
    return brokenAtSpace(above, below, term.cols) ? " " : null;
  };
  let first = line;
  while (first > 1 && joint(first - 1) !== null) first--;
  let last = line;
  while (last - line < 8 && joint(last) !== null) last++;
  let text = "";
  const cells: Cell[] = [];
  for (let y = first; y <= last; y++) {
    const wrapped = y > first && buffer.getLine(y - 1)?.isWrapped;
    let part = y === last ? row(y).trimEnd() : row(y);
    let from = 0;
    if (y > first && !wrapped) from = part.length - part.trimStart().length;
    if (y < last && !buffer.getLine(y)?.isWrapped) part = part.trimEnd();
    for (let i = from; i < part.length; i++) {
      text += part[i];
      cells.push({ x: i + 1, y });
    }
    if (y < last && joint(y) === " ") {
      text += " ";
      cells.push({ x: part.length, y });
    }
  }
  return { text, cells };
}

// Where a link is on the page: the middle of its first row's part, and its top and bottom.
function anchorOf(term: Terminal, range: { start: Cell; end: Cell }): Anchor {
  const screen = term.element?.querySelector(".xterm-screen")?.getBoundingClientRect();
  if (!screen) return { x: 0, top: 0, bottom: 0 };
  const width = screen.width / term.cols;
  const height = screen.height / term.rows;
  const top = screen.top + (range.start.y - 1 - term.buffer.active.viewportY) * height;
  const endX = range.end.y === range.start.y ? range.end.x : term.cols;
  return {
    x: screen.left + ((range.start.x - 1 + endX) / 2) * width,
    top,
    bottom: screen.top + (range.end.y - term.buffer.active.viewportY) * height,
  };
}

// A terminal screen: xterm in the theme's code font and colors, with copy and paste keys and a right-click menu.
// Typing and size changes go to whatever process `processOf` names at the time.
export async function createScreen(processOf: () => number | null): Promise<Screen> {
  watchTheme();
  const [{ Terminal }, { FitAddon }, { ImageAddon }] = await Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), import("@xterm/addon-image"), import("@xterm/xterm/css/xterm.css")]);
  const term = new Terminal({
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mw-font-code") || "monospace",
    fontSize: 13, cursorBlink: true, scrollback: 5000, theme: xtermTheme(), allowProposedApi: true,
  });
  screens.add(term);
  const fit = new FitAddon();
  term.loadAddon(fit);
  // Inline pictures that programs print (sixel, and the iTerm protocol used by imgcat and others).
  term.loadAddon(new ImageAddon({ sixelSupport: true, iipSupport: true }));
  term.registerLinkProvider({
    provideLinks(line, callback) {
      const { text, cells } = logicalLine(term, line);
      const links: import("@xterm/xterm").ILink[] = [];
      const add = (match: { index: number; text: string }, activate: () => void, picture: () => Promise<string | null> | null) => {
        const start = cells[match.index];
        const end = cells[match.index + match.text.length - 1];
        if (!start || !end || start.y > line || end.y < line) return;
        const range = { start, end };
        links.push({
          text: match.text, range,
          activate: () => { hidePreview(); activate(); },
          hover: () => { const shown = picture(); if (shown) showPreview(anchorOf(term, range), shown); },
          leave: hidePreview,
        });
      };
      for (const printed of pathsIn(text)) {
        add(printed, () => { const process = processOf(); if (process != null) void showFirstFile(process, printed.paths); },
          () => { const process = processOf(); return process != null && imageExtension.test(printed.text) ? firstPicture(process, printed.paths).then((p) => p?.url ?? null) : null; });
      }
      // "[Image #2]": the second picture pasted here, as agents show pasted pictures.
      for (const match of text.matchAll(pastedPattern)) {
        const url = pastedImages(term)[Number(match[1]) - 1];
        if (url) add({ index: match.index, text: match[0] }, () => void openPasted(url, match[0]), () => Promise.resolve(url));
      }
      callback(links.length ? links : undefined);
    },
  });
  const element = document.createElement("div");
  element.className = "code-terminal-screen";
  term.onData((data) => {
    const process = processOf();
    if (process != null) desktop!.code!.writeTerminal(process, data);
  });
  term.attachCustomKeyEventHandler((event) => clipboardKey(term, event, processOf));
  element.addEventListener("contextmenu", (event) => terminalMenu(term, event));
  term.onResize(({ cols, rows }) => {
    const process = processOf();
    if (process != null) desktop!.code!.resizeTerminal(process, cols, rows);
  });
  return { term, fit, element };
}

export function disposeScreen(term: Terminal) {
  for (const url of pastedImages(term)) URL.revokeObjectURL(url);
  pasted.delete(term);
  screens.delete(term);
  term.dispose();
}

// Shows a terminal's state as another page left it: its last output, and how it ended if it did.
export function fillScreen(term: Terminal, state: TerminalState) {
  term.reset();
  term.write(state.backlog);
  if (!state.running && state.exitCode !== null) term.write(exitLine(state.exitCode));
}

type Extra = Pick<CodeTerminal, "parent" | "role" | "agent" | "model" | "botId" | "sessionId">;

async function addTerminal(place: string, options: Live["options"], wantedTitle: string, command: string | null, extra: Extra = {}): Promise<number> {
  listen();
  const key = nextKey++;
  const screen = await createScreen(() => live.get(key)?.process ?? null);
  if (extra.parent !== undefined && !live.has(extra.parent)) {
    disposeScreen(screen.term);
    throw new Error("The parent terminal has ended.");
  }
  live.set(key, { ...screen, opened: false, process: null, options, program: null, windowTitle: "" });
  screen.term.onTitleChange((title) => {
    const entry = live.get(key);
    const at = placeOf(key);
    if (!entry || !at) return;
    entry.windowTitle = title;
    relabel(at, key);
  });
  // Shells are numbered; a Run's tab keeps its file's or configuration's name, a sub agent its role.
  const numbered = command === null && extra.parent === undefined;
  const title = numbered ? freeTitle(wantedTitle, tabTerminals(place).map((t) => t.title)) : wantedTitle;
  setTerminals(place, (list = []) => [...list, { key, title, command, running: false, exitCode: null, away: false, coderId: options.coderId, ...extra }]);
  saveTerminals(place);
  if (extra.parent === undefined) setActiveTerminal(place, key);
  showPanel(place, true);
  return key;
}

// Opens a terminal tab; with a command it runs that command (a Run), else an interactive shell.
export async function openTerminal(place: string, options: Live["options"], title: string, command: string | null, extra: Extra = {}): Promise<number> {
  const key = await addTerminal(place, options, title, command, extra);
  const entry = live.get(key)!;
  update(place, key, { starting: true });
  let process: number;
  try {
    process = await desktop!.code!.startTerminal({ ...options, title: terminalItem(place, key)!.title, command: command ?? undefined, cols: entry.term.cols, rows: entry.term.rows });
  } catch (e) {
    closeTerminal(place, key);
    throw e;
  }
  if (!live.has(key)) {
    desktop!.code!.closeTerminal(process);
    throw new Error("The terminal was closed before it started.");
  }
  update(place, key, { starting: false });
  if (command) entry.term.write(commandLine(command));
  entry.process = process;
  byProcess.set(process, { place, key });
  // The screen may have been fitted while the shell was starting; a shell wider or narrower than the screen
  // misplaces the cursor once a line wraps.
  desktop!.code!.resizeTerminal(process, entry.term.cols, entry.term.rows);
  update(place, key, { running: true, exitCode: null });
  return key;
}

// A popped-out terminal came back: its tab shows it again as it is now. One this page doesn't know (the page was
// reloaded while the terminal was away) gets a tab in its channel's panel.
async function returned(process: number, state: TerminalState) {
  let owner = byProcess.get(process);
  if (!owner) {
    const place = `${state.workspaceId}:${state.channelId}`;
    const key = await addTerminal(place, { workspaceId: state.workspaceId, channelId: state.channelId, project: state.project ?? undefined }, state.title, state.command);
    live.get(key)!.process = process;
    owner = { place, key };
    byProcess.set(process, owner);
  }
  const entry = live.get(owner.key);
  if (!entry) return;
  fillScreen(entry.term, state);
  entry.program = state.program ?? null;
  relabel(owner.place, owner.key);
  update(owner.place, owner.key, { away: false, running: state.running, exitCode: state.exitCode });
  setActiveTerminal(owner.place, owner.key);
  showPanel(owner.place, true);
  desktop!.code!.resizeTerminal(process, entry.term.cols, entry.term.rows);
}

// Pops the terminal out into its own window (at a screen point, else the cursor); one already out comes forward.
export async function popOut(place: string, key: number, at?: { x: number; y: number }) {
  const process = live.get(key)?.process;
  if (process == null) return;
  await desktop!.code!.popOutTerminal(process, at);
  update(place, key, { away: true });
}

// Brings a popped-out terminal back into the panel (its window closes).
export function moveBack(key: number) {
  const process = live.get(key)?.process;
  if (process != null) desktop!.code!.returnTerminal(process);
}

const copySelection = (term: Terminal) => {
  const text = term.getSelection();
  if (text) void copyToClipboard(text);
};
const pasteClipboard = (term: Terminal) => void navigator.clipboard.readText().then((text) => text && term.paste(text), () => {});

// Pictures pasted into each screen, as object URLs, in order. Agents read a pasted picture from the clipboard
// themselves (on Ctrl+V) and number them; a copy kept here lets "[Image #n]" be previewed.
const pasted = new WeakMap<Terminal, string[]>();
const pastedPattern = /\[Image #(\d+)\]/g;
const pastedImages = (term: Terminal) => pasted.get(term) ?? [];

// A console also keeps the picture in its workspace folder's temporary files, where agents and the member find it later.
async function keepPastedImage(term: Terminal, process: number | null) {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (!type) continue;
      const blob = await item.getType(type);
      pasted.set(term, [...pastedImages(term), URL.createObjectURL(blob)]);
      if (process != null) {
        const name = `pasted-${pastedImages(term).length}.${type.split("/")[1]?.replace("+xml", "") ?? "png"}`;
        await desktop!.code!.saveTempFile(process, name, new Uint8Array(await blob.arrayBuffer()));
      }
      return;
    }
  } catch {
    // No clipboard access, or nothing readable.
  }
}

async function openPasted(url: string, name: string) {
  const blob = await (await fetch(url)).blob();
  openFile({ name: `${name.slice(1, -1)}.${blob.type.split("/")[1] ?? "png"}`, mimeType: blob.type, size: blob.size, read: async () => blob });
}

function runsAgent(process: number | null) {
  const key = [...live].find(([, entry]) => entry.process === process)?.[0];
  const item = key === undefined ? undefined : terminalItem(placeOf(key) ?? "", key);
  return process != null && !!item?.agent && !!item.label;
}

// Ctrl+Shift+C and V (Cmd+C and V on macOS) copy and paste; Ctrl+C with a selection copies instead of interrupting.
function clipboardKey(term: Terminal, event: KeyboardEvent, processOf: () => number | null) {
  if (event.type !== "keydown") return true;
  const key = event.key.toLowerCase();
  // Terminals send Enter alike with and without Shift. Agents take Alt+Enter as a new line.
  if (key === "enter" && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && runsAgent(processOf())) {
    event.preventDefault();
    desktop!.code!.writeTerminal(processOf()!, "\x1b\r");
    return false;
  }
  if ((event.ctrlKey || event.metaKey) && key === "v") void keepPastedImage(term, processOf());
  const command = event.metaKey || (event.ctrlKey && event.shiftKey);
  if ((command || (event.ctrlKey && term.hasSelection())) && key === "c") {
    event.preventDefault();
    copySelection(term);
    term.clearSelection();
    return false;
  }
  if (command && key === "v") {
    event.preventDefault();
    pasteClipboard(term);
    return false;
  }
  return true;
}

function terminalMenu(term: Terminal, event: MouseEvent) {
  openContextMenu(event, [
    { label: "Copy", icon: "copy", disabled: !term.hasSelection(), action: () => copySelection(term) },
    { label: "Paste", action: () => pasteClipboard(term) },
    "separator",
    { label: "Select all", action: () => term.selectAll() },
    { label: "Clear", action: () => term.clear() },
  ]);
}

// Runs a Run tab's command again in the same tab.
export async function rerun(place: string, key: number) {
  const entry = live.get(key);
  const item = terminals[place]?.find((t) => t.key === key);
  if (entry?.process == null || !item?.command || item.starting) return;
  update(place, key, { starting: true });
  try {
    await desktop!.code!.restartTerminal(entry.process);
    entry.term.reset();
    entry.term.write(commandLine(item.command));
    update(place, key, { running: true, exitCode: null });
  } catch (e) {
    entry.term.write(`\x1b[31m${desktopError(e).message}\x1b[0m\r\n`);
    update(place, key, { running: false });
  } finally {
    update(place, key, { starting: false });
  }
}

// The terminal's text, its last `max` characters.
export function terminalOutput(key: number, max: number): string {
  const buffer = live.get(key)?.term.buffer.active;
  if (!buffer) return "";
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
  const text = lines.join("\n").trimEnd();
  return text.length > max ? text.slice(-max) : text;
}

export function stopTerminal(key: number) {
  const process = live.get(key)?.process;
  if (process != null) desktop!.code!.killTerminal(process);
}

export const terminalByProcess = (process: number) => byProcess.get(process) ?? null;
export const terminalItem = (place: string, key: number) => terminals[place]?.find((t) => t.key === key);
export const childTerminals = (place: string, key: number) => (terminals[place] ?? []).filter((t) => t.parent === key);
export const tabTerminals = (place: string) => (terminals[place] ?? []).filter((t) => t.parent === undefined);
export const processOfTerminal = (key: number) => live.get(key)?.process ?? null;

// Types into the terminal's program as if the member did; a shell still starting gets it once it reads input.
export function typeInto(key: number, text: string) {
  const process = processOfTerminal(key);
  if (process != null) desktop!.code!.writeTerminal(process, text);
}

// As a paste, which a program's menus don't take for keys. False when the program doesn't take pastes, or its screen
// is in another window.
export function pasteInto(key: number, text: string): boolean {
  const entry = live.get(key);
  if (entry?.process == null || !entry.term.modes.bracketedPasteMode) return false;
  typeInto(key, `\x1b[200~${text.replaceAll("\x1b", "")}\x1b[201~`);
  return true;
}

export function setSessionId(place: string, key: number, sessionId: string) {
  if (terminalItem(place, key)?.sessionId === sessionId) return;
  update(place, key, { sessionId });
  saveTerminals(place);
}

export function setCoder(place: string, key: number, coderId: number) {
  if (terminalItem(place, key)?.coderId === coderId) return;
  update(place, key, { coderId });
  saveTerminals(place);
}

export function setSummary(place: string, key: number, summary: string) {
  update(place, key, { summary });
}

export function addShown(place: string, key: number, path: string) {
  const shown = terminalItem(place, key)?.shown ?? [];
  update(place, key, { shown: [...shown.filter((p) => p !== path), path] });
}

const closeListeners = new Set<(place: string, item: CodeTerminal) => void>();
export function onTerminalClosed(listener: (place: string, item: CodeTerminal) => void) {
  closeListeners.add(listener);
  return () => closeListeners.delete(listener);
}

// Ends the terminal (and closes its window if it is out) and removes its tab, with its sub agents' terminals.
export function closeTerminal(place: string, key: number) {
  for (const child of childTerminals(place, key)) closeTerminal(place, child.key);
  const item = terminalItem(place, key);
  const entry = live.get(key);
  if (entry?.process != null) {
    desktop!.code!.closeTerminal(entry.process);
    byProcess.delete(entry.process);
  }
  if (entry) disposeScreen(entry.term);
  for (const [id, picture] of pictures) if (entry?.process != null && id.startsWith(`${entry.process}:`)) {
    pictures.delete(id);
    void picture.then((url) => url && URL.revokeObjectURL(url));
  }
  live.delete(key);
  const rest = (terminals[place] ?? []).filter((t) => t.key !== key);
  setTerminals(place, rest);
  saveTerminals(place);
  const tabs = rest.filter((t) => t.parent === undefined);
  if (activeTerminal(place) === key) setActiveTerminal(place, tabs.at(-1)?.key ?? null);
  if (!tabs.length) showPanel(place, false);
  if (item?.parent !== undefined && viewedAgent(item.parent) === key) viewAgent(item.parent, null);
  if (item) for (const listener of closeListeners) listener(place, item);
}

// Puts a terminal's screen into the panel's host (opened there the first time) and fits it to the host's size.
export function attach(key: number, host: HTMLElement, focus = true) {
  const entry = live.get(key);
  if (!entry) return;
  if (entry.element.parentElement !== host) host.replaceChildren(entry.element);
  if (!entry.opened) {
    entry.term.open(entry.element);
    entry.opened = true;
  }
  fitTerminal(key);
  if (focus) entry.term.focus();
}

// Programs that take over the screen (agents' TUIs) sometimes draw before their size settles and leave parts out
// until the next resize; a moment after one starts it gets one, one row smaller and back.
const nudgeMs = 400;
function nudgeSize(key: number) {
  setTimeout(() => {
    const entry = live.get(key);
    if (entry?.process == null || entry.term.rows < 2) return;
    desktop!.code!.resizeTerminal(entry.process, entry.term.cols, entry.term.rows - 1);
    setTimeout(() => entry.process != null && desktop!.code!.resizeTerminal(entry.process, entry.term.cols, entry.term.rows), 50);
  }, nudgeMs);
}

export function fitTerminal(key: number) {
  const entry = live.get(key);
  if (!entry?.opened || !entry.element.isConnected) return;
  try {
    entry.fit.fit();
  } catch {
    // Not laid out yet.
  }
}

export const terminalOptions = (key: number) => live.get(key)?.options ?? null;
