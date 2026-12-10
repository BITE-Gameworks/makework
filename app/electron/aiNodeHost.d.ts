// Types for electron/aiNodeHost.js, which the main process runs as plain JavaScript.
export interface AiNodeHostStatus { running: boolean; starting: boolean; error: string | null; external: boolean; log: string[] }
export function createAiNodeHost(options: { script: string; onChange?: (status: AiNodeHostStatus) => void }): {
  start(): Promise<AiNodeHostStatus>;
  stop(): Promise<AiNodeHostStatus>;
  status(): AiNodeHostStatus;
};
export function aiNodeScript(appPath: string): string;
