import type { ProgramAccess, ProgramAnswer, ProgramRequest } from "../src/core/desktopTypes";

export function createProgramModels(options: { file: string; port: number; ask(request: ProgramRequest): Promise<ProgramAnswer> }): {
  resume(): Promise<ProgramAccess | null>;
  allow(on: boolean): Promise<ProgramAccess | null>;
  close(): void;
};
