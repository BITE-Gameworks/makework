// AI suggestions in the code editor: the text to insert at the caret, from the model picked in the code plugin's
// settings, else the Code role's (core/ai).
import { aiComplete } from "../../../core/ai";
import { codeSetting } from "./settings";

const instructions = "You complete code. You get a file with the marker <CURSOR> where the caret is. Reply with only the text to " +
  "insert at the marker: no explanation, no markdown fences, nothing that is already before or after it. Keep it short " +
  "(at most a few lines). Reply with nothing when no completion makes sense.";

const prompt = (file: string, language: string, before: string, after: string) =>
  `File: ${file} (${language})\n\n${before}<CURSOR>${after}`;

// Fences and a repeated start sometimes come back anyway.
function clean(text: string, before: string): string {
  let result = text.replace(/^```[\w-]*\n?/, "").replace(/\n?```\s*$/, "");
  const lastLine = before.slice(before.lastIndexOf("\n") + 1);
  if (lastLine.trim() && result.startsWith(lastLine)) result = result.slice(lastLine.length);
  return result.trimEnd();
}

export async function suggest(workspaceId: string, file: string, language: string, before: string, after: string, signal: AbortSignal): Promise<string> {
  const head = before.slice(-6000), tail = after.slice(0, 2000);
  const reply = await aiComplete(
    { workspaceId, model: String(codeSetting("ai.model") ?? ""), role: "code" },
    [{ role: "system", content: instructions }, { role: "user", content: prompt(file, language, head, tail) }],
    { maxTokens: 128, temperature: 0.2, signal },
  );
  return clean(reply.text, head);
}
