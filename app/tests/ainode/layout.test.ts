import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { moveToModelFolders } from "../../src/ainode/layout";

let dir = "";
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("model folders", () => {
  it("moves models from the folders of earlier versions, once", async () => {
    dir = await mkdtemp(join(tmpdir(), "mw-layout-"));
    await mkdir(join(dir, "models", "unsloth", "Qwen3-GGUF"), { recursive: true });
    await writeFile(join(dir, "models", "unsloth", "Qwen3-GGUF", "q.gguf"), "x");
    await mkdir(join(dir, "images", "loras"), { recursive: true });
    await writeFile(join(dir, "images", "loras", "l.safetensors"), "x");
    await mkdir(join(dir, "segment"));
    await writeFile(join(dir, "segment", "encoder.onnx"), "x");
    await moveToModelFolders(dir);
    await moveToModelFolders(dir);
    expect((await readdir(dir)).sort()).toEqual(["models"]);
    expect((await readdir(join(dir, "models"))).sort()).toEqual(["image", "segment", "text"]);
    expect(await readdir(join(dir, "models", "text", "unsloth", "Qwen3-GGUF"))).toEqual(["q.gguf"]);
    expect(await readdir(join(dir, "models", "image", "loras"))).toEqual(["l.safetensors"]);
    expect(await readdir(join(dir, "models", "segment"))).toEqual(["encoder.onnx"]);
  });
});
