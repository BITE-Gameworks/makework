// Other programs on this computer using every language model MakeWork reaches (docs/ai.md, Other programs): the page's
// side of electron/programModels.js, which listens for them.
import { createSignal } from "solid-js";
import { desktop, type ProgramAccess, type ProgramAnswer, type ProgramRequest } from "../desktop";
import { detailedMessage } from "../../api/client";
import { AiUnavailable, aiProgramChat, aiProgramModels } from ".";

const running = new Map<string, AbortController>();

export async function answerProgram(request: ProgramRequest): Promise<ProgramAnswer> {
  if (request.do === "stop") {
    running.get(request.id)?.abort();
    return {};
  }
  try {
    if (request.do === "models") return { models: (await aiProgramModels()).map((m) => m.id) };
    const stop = new AbortController();
    running.set(request.id, stop);
    try {
      return await aiProgramChat(request.model, request.body, stop.signal);
    } finally {
      running.delete(request.id);
    }
  } catch (e) {
    return { error: { status: e instanceof AiUnavailable ? 503 : 400, message: detailedMessage(e) } };
  }
}

const [access, setAccess] = createSignal<ProgramAccess | null>(null);
// The address and token programs use; null while they may not.
export { access as programAccess };

let serving = false;

// Main window only: a view window would answer a second time.
export function servePrograms(): void {
  const bridge = desktop?.programs;
  if (serving || !bridge) return;
  serving = true;
  bridge.serve(answerProgram).then(setAccess, (e) => console.warn("Other programs can't use the models:", e));
}

export async function allowPrograms(on: boolean): Promise<void> {
  setAccess(await desktop!.programs!.allow(on));
}
