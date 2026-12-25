// Types for electron/projectFolders.js, which the main process runs as plain JavaScript.
export function createProjectFolders(root: () => string): {
  folderOf(name: unknown): Promise<string | null>;
  nameOf(folder: unknown): Promise<string | null>;
  ofImported(file: unknown, levels: unknown): Promise<string | null>;
};
