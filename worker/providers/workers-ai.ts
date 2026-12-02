import { buildPrompt } from "./prompt";
import type { ModelProvider, ProviderInput, WorkerEnv } from "./types";

export function createWorkersAIProvider(env: WorkerEnv): ModelProvider {
  return {
    async generateAppSpec(input: ProviderInput): Promise<unknown> {
      if (!env.AI) throw new Error("AI_BINDING_MISSING");
      const model = env.AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
      const maxTokens = Math.min(4000, Math.max(300, Number(env.AI_MAX_OUTPUT_TOKENS) || 1800));
      return env.AI.run(model, {
        messages: [
          { role: "system", content: "You generate safe JSON application specifications. Return JSON only." },
          { role: "user", content: buildPrompt(input.prompt) },
        ],
        response_format: { type: "json_object" },
        max_tokens: maxTokens,
      });
    },
  };
}
