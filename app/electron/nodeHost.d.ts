// Types for electron/nodeHost.js, which the main process runs as plain JavaScript.
export interface NodeHostStatus {
  running: boolean;
  starting: boolean;
  error: string | null;
  external: boolean;
  // Its data is on a drive that isn't connected: it starts when the drive is back.
  unreachable: boolean;
  // What the node says about itself (a workspace node: its code and the workspaces it hosts).
  info: Record<string, unknown> | null;
  log: string[];
}
export interface NodeHost {
  start(): Promise<NodeHostStatus>;
  stop(): Promise<NodeHostStatus>;
  status(): NodeHostStatus;
  tell(message: Record<string, unknown>): void;
  wanted(): boolean;
}
export function createNodeHost(options: {
  script: string; command?: string; ready: RegExp; missing: string;
  elsewhere?: () => Promise<boolean>;
  folder: () => Promise<{ dir: string; here: boolean }>;
  args?: (dir: string) => Promise<string[]>;
  env?: () => Promise<Record<string, string>>;
  onChange?: (status: NodeHostStatus) => void;
}): NodeHost;
export function createAiNodeHost(options: Omit<Parameters<typeof createNodeHost>[0], "args">): NodeHost & {
  setHosting(on: boolean, network?: boolean): Promise<NodeHostStatus>;
};
export function nodeScript(appPath: string, ...file: string[]): string;
