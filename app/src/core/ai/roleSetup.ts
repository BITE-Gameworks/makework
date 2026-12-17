// Roles that come with a model this app can set up on an AI Node of this device: downloaded, given its context and
// picked for the role (docs/ai.md, Roles).
import { aiNodeApi } from "./aiNode";
import { ownSources, setOwnRole, type AiRole } from "./settings";

export interface RoleModel { repo: string; quant: string; context: number; label: string; bytes: number }

// Picked by trying the bookmark tagging prompts on small models: smaller ones tagged nearly everything or nothing.
const roleModels: Partial<Record<AiRole, RoleModel>> = {
  small: { repo: "Qwen/Qwen2.5-1.5B-Instruct-GGUF", quant: "Q4_K_M", context: 2048, label: "Qwen2.5 1.5B Instruct", bytes: 1_117_320_736 },
};

const pollMs = 1000;

export const setupModelOf = (role: AiRole): RoleModel | null => roleModels[role] ?? null;

// The AI Node this device set up, which can take a download; null without one.
function ownAiNode() {
  const source = ownSources().find((s) => s.aiNode);
  return source ? aiNodeApi(source) : null;
}

export const canSetUpRole = (role: AiRole): boolean => !!setupModelOf(role) && !!ownAiNode();

// Downloads the role's model on this device's AI Node when it hasn't it yet, gives it the role's context and picks it
// for the role on this device. `onProgress` hears the share downloaded, 0 to 1.
export async function setUpRole(role: AiRole, onProgress: (share: number) => void, signal?: AbortSignal): Promise<void> {
  const wanted = setupModelOf(role);
  const node = ownAiNode();
  if (!wanted || !node) throw new Error("There is no AI Node on this device to set the model up on. Add one in Settings > AI.");
  const installed = (await node.status()).models.find((m) => m.repo === wanted.repo && m.quant === wanted.quant);
  const id = installed?.id ?? (await node.download(wanted.repo, wanted.quant)).id;
  if (!installed) await waitForDownload(node, id, onProgress, signal);
  onProgress(1);
  await node.update(id, { context: wanted.context });
  setOwnRole(role, id);
}

async function waitForDownload(node: NonNullable<ReturnType<typeof ownAiNode>>, id: string, onProgress: (share: number) => void, signal?: AbortSignal) {
  for (;;) {
    if (signal?.aborted) {
      await node.dropDownload(id).catch(() => {});
      throw new DOMException("Stopped.", "AbortError");
    }
    const status = await node.status();
    const job = status.downloads.find((d) => d.id === id);
    if (!job) {
      if (status.models.some((m) => m.id === id)) return;
      throw new Error("The download stopped.");
    }
    if (job.error) throw new Error(job.error);
    if (job.total) onProgress(job.done / job.total);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
