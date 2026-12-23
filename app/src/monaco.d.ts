// Monaco's full editor ships without types of its own; it exports the same API as editor.api.
declare module "monaco-editor/editor/editor.main" {
  export * from "monaco-editor/editor/editor.api";
}

// The start of Monaco's workers, which a worker of the app's own uses in place of Monaco's (code/typescript/worker.ts).
declare module "monaco-editor/internal/common/initialize" {
  export function initialize(create: (ctx: any, createData: any) => unknown): void;
}
