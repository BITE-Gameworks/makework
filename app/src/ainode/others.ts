// Other model servers on this computer that the AI Node offers too (docs/ai.md, Other servers): Ollama and LM Studio,
// when they run. Their models are listed as "<server>/<model>", and requests for them are passed on with the model's
// own name, so paired devices and nodes reach them without pairing anything else.

export interface OtherServer { id: string; label: string; host: string; port: number }
export interface OtherModels { id: string; label: string; url: string; models: string[] }

const lookMs = 1500;
const freshMs = 15_000;

// OLLAMA_HOST may be "0.0.0.0", "host:port" or a full address; it is reached on this computer either way.
export function ollamaPort(setting: string | undefined): number {
  const port = /:(\d+)\/?$/.exec(setting?.trim() ?? "")?.[1];
  return port ? Number(port) : 11434;
}

export const otherServers = (): OtherServer[] => [
  { id: "ollama", label: "Ollama", host: "127.0.0.1", port: ollamaPort(process.env.OLLAMA_HOST) },
  { id: "lmstudio", label: "LM Studio", host: "127.0.0.1", port: 1234 },
];

const base = (server: OtherServer) => `http://${server.host}:${server.port}`;

async function modelsOf(server: OtherServer): Promise<string[] | null> {
  try {
    const response = await fetch(`${base(server)}/v1/models`, { signal: AbortSignal.timeout(lookMs) });
    if (!response.ok) return null;
    const data = (await response.json()) as { data?: { id?: unknown }[] };
    return (data.data ?? []).map((m) => String(m.id ?? "")).filter(Boolean);
  } catch {
    return null;
  }
}

let found: { at: number; list: Promise<OtherModels[]> } | null = null;

// The servers that answer now, with their models (looked at again after a few seconds).
export function otherModels(): Promise<OtherModels[]> {
  if (!found || Date.now() - found.at > freshMs) {
    const list = Promise.all(otherServers().map(async (server) => {
      const models = await modelsOf(server);
      return models ? [{ id: server.id, label: server.label, url: base(server), models }] : [];
    })).then((lists) => lists.flat());
    found = { at: Date.now(), list };
  }
  return found.list;
}

// The server a model name asks for and the model's name there, or null for the AI Node's own models.
export function otherTarget(model: string): { server: OtherServer; model: string } | null {
  const at = model.indexOf("/");
  if (at < 0) return null;
  const server = otherServers().find((s) => s.id === model.slice(0, at));
  return server ? { server, model: model.slice(at + 1) } : null;
}
