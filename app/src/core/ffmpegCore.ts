// Where ffmpeg.wasm's core is loaded from, null in builds without it: the hosted browser build (too big for static
// hosts) and plugin packages (vite.packages.ts swaps in plugins/packageFfmpegCore.ts).
export const wasmCore: (() => Promise<{ coreURL: string; wasmURL: string }>) | null = import.meta.env.MODE === "browser"
  ? null
  : async () => ({ coreURL: (await import("@ffmpeg/core?url")).default, wasmURL: (await import("@ffmpeg/core/wasm?url")).default });
