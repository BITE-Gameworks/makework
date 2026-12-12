// Builds the AI Node (src/ainode/main.ts, docs/ai.md) into dist-ainode/makework-ai.mjs for plain Node.js 22, with
// nothing to install beside it.
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  define: { __APP_VERSION__: JSON.stringify(JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")).version) },
  build: {
    ssr: "src/ainode/main.ts",
    outDir: "dist-ainode",
    emptyOutDir: true,
    target: "node22",
    rollupOptions: { output: { entryFileNames: "makework-ai.mjs", format: "es", codeSplitting: false } },
  },
  ssr: { noExternal: true, target: "node" },
});
