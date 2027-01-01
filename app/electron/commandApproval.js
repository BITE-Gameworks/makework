// Commands the page asks this computer to run. The user answers in a dialog of the main process, which script in the
// page can't answer for, and the answer is kept here, out of the page's reach. No Electron imports, so tests can load this.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";

const shownChars = 2000;
const shownLines = 12;

// As the dialog shows it. Lines stay lines, since a shell runs each on its own; blank lines and long runs of spaces go,
// and what doesn't fit is said, so nothing can be pushed out of sight.
export function commandText(command) {
  const lines = String(command).split(/\r\n|[\n\r\v\f\u2028\u2029]/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const text = lines.slice(0, shownLines).join("\n");
  const shown = text.length > shownChars ? text.slice(0, shownChars) : text;
  const hiddenLines = Math.max(0, lines.length - shownLines);
  const hiddenChars = text.length - shown.length;
  if (!hiddenLines && !hiddenChars) return shown;
  return `${shown}\n... (and ${[hiddenLines && `${hiddenLines} more lines`, hiddenChars && `${hiddenChars} more characters`].filter(Boolean).join(", ")})`;
}

// What starting a terminal asks. `what` identifies it for a persistent approval, so each project has its own; the
// rest is the dialog's. `shown`: the folder of the project it starts in, as people know it.
export function terminalApproval({ workspaceId, channelId, command, shell, project }, { inWorkspace = false, shown = "" } = {}) {
  const run = typeof command === "string" && command.trim() ? command : null;
  const what = ["terminal-v2", workspaceId, inWorkspace ? "console" : channelId, shell ?? null, run, ...(project ? [project] : [])];
  const remember = `Always allow in this ${inWorkspace ? "workspace" : "channel"}`;
  if (run) {
    const details = [commandText(command), project && `In ${commandText(shown)}`, shell && `With ${commandText(shell)}`,
      "Always allow applies even if another member changes the files this command runs."];
    return { what, question: { message: "Run this command on your computer?", detail: details.filter(Boolean).join("\n\n"), confirm: "Run", remember } };
  }
  const [message, detail] = inWorkspace ? ["Open a console in this workspace's folder?", shell || "Your default shell, in the workspace's folder."]
    : project ? ["Open a terminal in this project's folder?", `${shell || "Your default shell"}, in ${shown}`]
      : ["Open a terminal for this channel?", shell || "Your default shell, in the channel's run folder."];
  return { what, question: { message, detail: commandText(detail), confirm: "Open", remember } };
}

async function readApproved(file) {
  try {
    const list = JSON.parse(await fs.readFile(file, "utf8"));
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

const trustLevels = ["ask", "session", "always"];

// Workspaces whose terminals start, and whose agents link folders, without asking: until the app closes ("session", kept in memory) or from then on
// ("always", kept in the file). Turning it on asks the person in a dialog, so script in the page can't.
export function createTerminalTrust({ file, ask }) {
  let loading = null;
  const always = () => (loading ??= readApproved(file));
  const session = new Set();
  let writing = Promise.resolve();
  const save = () => (writing = writing.catch(() => {}).then(async () => writeWhole(file, [...(await always())])));
  const level = async (workspaceId) => ((await always()).has(workspaceId) ? "always" : session.has(workspaceId) ? "session" : "ask");
  return {
    level,
    // Resolves with the level it has now: as it was when the person cancelled.
    async set(workspaceId, wanted, details = {}) {
      if (!trustLevels.includes(wanted)) throw new Error("Unknown choice.");
      const before = await level(workspaceId);
      if (trustLevels.indexOf(wanted) > trustLevels.indexOf(before)) {
        const answer = await ask({
          ...details, message: "Let terminals and agents in this workspace go on without asking?", confirm: "Allow",
          detail: `${wanted === "always" ? "From now on" : "Until MakeWork closes"}, every terminal, command and sub agent of this workspace's `
            + "console and channels starts on your computer without this question, even if another member changed the files it runs. "
            + "Agents can also link any repository folder of this computer to a version control channel, which can share its whole history with the workspace. "
            + "You can turn this off in the workspace's console.",
        });
        if (answer !== true) return before;
      }
      const kept = await always();
      if (wanted === "session") session.add(workspaceId);
      else session.delete(workspaceId);
      if (wanted === "always") kept.add(workspaceId);
      else kept.delete(workspaceId);
      if (wanted === "always" || before === "always") await save();
      return wanted;
    },
  };
}

// Whole or not at all: a crash while writing leaves the last good file.
async function writeWhole(file, value) {
  const part = `${file}.part`;
  await fs.writeFile(part, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(part, file);
}

// Only an explicit persistent approval is saved.
export function createCommandApproval({ file, ask }) {
  let loading = null;
  const approved = () => (loading ??= readApproved(file));
  let writing = Promise.resolve();
  const save = () => (writing = writing.catch(() => {}).then(async () => writeWhole(file, [...(await approved())])));
  return {
    // `what` identifies exactly what would run, and where: any change to it asks again.
    async require(what, question) {
      const key = createHash("sha256").update(JSON.stringify(what)).digest("hex");
      if ((await approved()).has(key)) return;
      const answer = await ask(question);
      if (answer === "once") return;
      if (answer !== true) throw new Error("Not run: you cancelled it.");
      (await approved()).add(key);
      await save();
    },
  };
}
