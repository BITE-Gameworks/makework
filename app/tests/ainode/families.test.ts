import { describe, expect, it } from "vitest";
import { familyOf, samplingFor } from "../../src/ainode/families";
import { ollamaPort, otherTarget } from "../../src/ainode/others";

describe("model families", () => {
  it("finds the most specific family by repository or GGUF name", () => {
    expect(familyOf("unsloth/Qwen3-30B-A3B-Instruct-2507-GGUF")?.name).toBe("Qwen3 Instruct 2507");
    expect(familyOf("ggml-org/Qwen3-8B-GGUF")?.name).toBe("Qwen3");
    expect(familyOf("unsloth/Qwen3.6-27B-GGUF")?.name).toBe("Qwen3.5 and later");
    expect(familyOf("Qwen/Qwen4-35B-A3B")?.name).toBe("Qwen4");
    expect(familyOf("unsloth/Qwen3-Coder-Next-GGUF")).toMatchObject({ name: "Qwen3 Coder", sampling: {} });
    expect(familyOf("x/whatever", "Gemma 4 31b It")?.name).toBe("Gemma 4");
    expect(familyOf("someone/tiny-model")).toBeNull();
  });

  it("takes each setting from the model first, then its GGUF header, then its family", () => {
    expect(samplingFor([{ temperature: 0.3, topK: undefined }, { topK: 40 }], "ggml-org/gemma-3-4b-it-GGUF"))
      .toEqual({ temperature: 0.3, topK: 40, topP: 0.95, minP: 0 });
    expect(samplingFor([{ topP: 0.5 }, undefined], "someone/tiny-model")).toEqual({ topP: 0.5 });
  });
});

describe("other model servers", () => {
  it("reads Ollama's port from OLLAMA_HOST", () => {
    expect(ollamaPort(undefined)).toBe(11434);
    expect(ollamaPort("0.0.0.0:11500")).toBe(11500);
    expect(ollamaPort("http://localhost:9000/")).toBe(9000);
    expect(ollamaPort("0.0.0.0")).toBe(11434);
  });

  it("sends a prefixed model name to its server under its own name", () => {
    expect(otherTarget("ollama/hf.co/user/model:Q4_K_M")).toMatchObject({ server: { id: "ollama" }, model: "hf.co/user/model:Q4_K_M" });
    expect(otherTarget("lmstudio/qwen3-8b")?.model).toBe("qwen3-8b");
    expect(otherTarget("qwen3-8b-q4_k_m")).toBeNull();
  });
});
