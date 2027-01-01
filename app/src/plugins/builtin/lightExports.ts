// What other channels' pictures need in lightweight mode: the exports of types it leaves out, so chat still shows a picture
// embedded from an image or design channel. The code comes when the first one is shown.
import { registerStandInExports } from "../registry";
import type { ExportProvider } from "../types";

export function lazyExports(load: () => Promise<ExportProvider>): ExportProvider {
  let loading: Promise<ExportProvider> | undefined;
  let loaded: ExportProvider | undefined;
  const provider = () => loading ??= load().then((found) => (loaded = found), (e) => {
    loading = undefined;
    throw e;
  });
  return {
    // What an export is made from is only asked for once it shows.
    link: (id) => loaded?.link?.(id) ?? null,
    list: async (context) => (await provider()).list(context),
    render: async (...args) => (await provider()).render(...args),
    async file(id, format, context) {
      const { file } = await provider();
      if (!file) throw new Error("This export can't be saved as a file.");
      return file(id, format, context);
    },
  };
}

export function registerLightExports(): void {
  registerStandInExports("paint", lazyExports(async () => (await import("./paint/exports")).paintExports));
  registerStandInExports("design", lazyExports(async () => (await import("./design/exportProvider")).designExports));
  registerStandInExports("diagram", lazyExports(async () => (await import("./diagram/exportProvider")).diagramExports));
  registerStandInExports("sheets", lazyExports(async () => (await import("./sheets/exportProvider")).sheetsExports));
  registerStandInExports("objects", lazyExports(async () => (await import("./objects/exports")).objectsExports));
}
