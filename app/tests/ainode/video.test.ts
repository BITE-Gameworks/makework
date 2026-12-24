import { describe, expect, it } from "vitest";
import { continueScript } from "../../src/ainode/continueScript";
import { familyOfRepo, repoVideoChoices, variantNamed } from "../../src/ainode/imageFamilies";
import { videoJobRequest } from "../../src/ainode/sdcpp";
import { videoRequestOf } from "../../src/ainode/server";
import { MediaJobs } from "../../src/ainode/mediaJobs";

describe("video models", () => {
  it("tells a repo's variants apart, and HyperFlow from MiniMax H3", () => {
    const files = ["fl2va_gguf/minimax_h3_fl2va_hyperflow_flash_14b-Q6_K.gguf", "ref2va_gguf/minimax_h3_ref2va_hyperflow_flash_14b-Q6_K.gguf",
      "minimax_h3_ref2va_pruned-Q6_K.gguf", "qwen3vl_32b_minimax_h3-Q4_K_M.gguf", "hyperflow-h3-flash-Q6_K.gguf"].map((path) => ({ path, size: 1e10 }));
    expect(repoVideoChoices(files).map((c) => c.id)).toEqual(["Q6_K fl2va", "Q6_K ref2va", "minimax_h3_ref2va_pruned-Q6_K", "Q6_K"]);
    const recipe = (repo: string, base: string, file: string) => {
      const found = familyOfRepo(repo, [base], []);
      return found && "several" in found ? variantNamed(found.several, `${repo}/${file}`).recipe : null;
    };
    expect(recipe("VideoRebirthAI/hyperflow-h3-flash", "MiniMaxAI/MiniMax-H3", files[0]!.path)).toBe("hyperflow-h3-flash-fl2va");
    expect(recipe("VideoRebirthAI/hyperflow-h3-flash", "MiniMaxAI/MiniMax-H3", files[1]!.path)).toBe("hyperflow-h3-flash-ref2va");
    expect(recipe("someone/hyperflow-h3-flash-ref2va-GGUF", "VideoRebirthAI/hyperflow-h3-flash", "hyperflow-h3-flash-ref2va-Q6_K.gguf")).toBe("hyperflow-h3-flash-ref2va");
    expect(recipe("unsloth/MiniMax-H3-GGUF", "MiniMaxAI/MiniMax-H3", "minimax_h3_fl2va_pruned-Q4_K.gguf")).toBe("minimax-h3-fl2va");
    expect(recipe("unsloth/MiniMax-H3-GGUF", "MiniMaxAI/MiniMax-H3", "minimax_h3_ref2va_pruned-Q4_K.gguf")).toBe("minimax-h3-ref2va");
  });

  it("reads a request, with one kind of start only", () => {
    const { request, loras } = videoRequestOf({ model: "h3", prompt: "a fox", size: "864x480", seconds: 4, first: "data:image/png;base64,AAAA", loras: [{ model: "turbo" }] });
    expect(request).toMatchObject({ width: 864, height: 480, seconds: 4, first: "AAAA" });
    expect(loras).toEqual([{ model: "turbo", weight: 1 }]);
    expect(() => videoRequestOf({ prompt: "a fox", first: "AAAA", video: "BBBB" })).toThrow(/one of them/);
    const job = videoJobRequest({ ...request, frames: 107 }, { recipe: "r", files: {} }, []);
    expect(job).toMatchObject({ video_frames: 107, init_image: "AAAA", output_format: "avi" });
    expect(job).not.toHaveProperty("sample_params");
  });

  it("writes model paths and prompts into the continuing script safely", () => {
    const script = continueScript({ model: "/a \"b\"/m.gguf", text: "/t", vae: "/v", audioVae: "/s", backend: "diffusion=Vulkan0&Vulkan1,vae=Vulkan0,te=Vulkan1", loras: [{ path: "/l", weight: 0.5 }], width: 864, height: 480, fps: 24, frames: 124, overlap: 22, seed: 1, sigmas: null, steps: 8 });
    expect(script).toContain("load_dit(\"/a \\\"b\\\"/m.gguf\"");
    expect(script).toContain("predictor(model_1,");
    expect(script).toContain("steps = 8");
    expect(script).toContain("load_text_encoder(\"/t\", family = \"minimax_h3\", backend = \"Vulkan1\")");
  });

  it("follows jobs, keeps finished ones a while and stops those nobody asks after", async () => {
    const jobs = new MediaJobs("video");
    const done = jobs.start(async (_, onProgress) => {
      onProgress({ stage: "sampling", share: 0.5 });
      return [{ type: "video/mp4", data: Buffer.from("x") }];
    }, 0);
    let stopped = false;
    const left = jobs.start((signal) => new Promise((_, reject) => signal.addEventListener("abort", () => {
      stopped = true;
      reject(new Error("Stopped."));
    })), 0);
    expect(jobs.get(done, 0)).toMatchObject({ status: "in_progress", progress: { share: 0.5 } });
    await new Promise((r) => setTimeout(r));
    expect(jobs.get(done, 5 * 60_000)?.status).toBe("completed");
    expect(jobs.files(done)[0]?.type).toBe("video/mp4");
    expect([stopped, jobs.get(left, 5 * 60_000)]).toEqual([true, null]);
  });
});
