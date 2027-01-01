// Types for electron/libraryFinders.js, which the main process runs as plain JavaScript.
export interface FoundLibrary {
  // What the language's tools need of it, by kind (each finder says which).
  lists: Record<string, string[]>;
  // C and C++: how many header folders it has. Other languages: what code can use of it.
  folders?: number;
  names?: string[];
}
export interface LibraryFinder {
  root(file: string): Promise<string>;
  find(root: string): Promise<FoundLibrary | null>;
  lacks(root: string): string;
  places(root: string): string[];
  unseen(root: string, at: string): FoundLibrary;
}

export function namedFolders(name: string, text: string): string[];
export const finders: Record<"c" | "python" | "csharp" | "java", LibraryFinder>;
