export interface CommandQuestion {
  message: string;
  detail: string;
  confirm: string;
  event?: unknown;
}

export function commandText(command: string): string;
export function terminalApproval(
  options: { workspaceId: string; channelId: number; command?: string | null; shell?: string; project?: string },
  where?: { inWorkspace?: boolean; shown?: string },
): { what: unknown[]; question: CommandQuestion & { remember: string } };
export function createCommandApproval(options: { file: string; ask: (question: CommandQuestion) => Promise<boolean | "once"> }): {
  require(what: unknown, question: CommandQuestion): Promise<void>;
};
