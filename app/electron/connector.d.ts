// Types for electron/connector.js, which the main process runs as plain JavaScript.
export function createConnector<Target>(options: {
  tokensFile: string;
  port: number;
  version: string;
  call: (target: Target, workspaceId: string, kind: "list" | "call", payload: unknown) => Promise<unknown>;
  terminalOf?: (token: string) => { id: number; workspaceId: string; coderId?: number } | null;
}): {
  serve(target: Target, workspaceId: string, folder: string, instructions: string, coders?: { id: number; name: string; temporary?: boolean; instructions?: string; categories?: number[] }[]): Promise<void>;
  refresh(target: Target, workspaceId: string, instructions: string, byCoder?: Record<number, string>): Promise<void>;
  stop(target: Target, workspaceId: string, folder: string): Promise<void>;
  useCoder(target: Target, workspaceId: string, terminalId: number, coderId: number): void;
  dropTarget(target: Target): void;
  terminalEnv(workspaceId: string): Promise<Record<string, string>>;
  close(): void;
};
