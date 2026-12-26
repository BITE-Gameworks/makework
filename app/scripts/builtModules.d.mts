export interface ModuleChange { name: string; diff: string; added: number; removed: number }
export function moduleName(root: string, id: string): string;
export function changedModules(before: Record<string, string>, now: Record<string, string>): ModuleChange[];
export function isOwn(name: string, own: string[]): boolean;
