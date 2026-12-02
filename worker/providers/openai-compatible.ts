import { buildPrompt } from "./prompt";
import type { ModelProvider, ProviderInput, WorkerEnv } from "./types";

export function createOpenAICompatibleProvider(env: WorkerEnv): ModelProvider {
  return {
    async generateAppSpec(input: ProviderInput): Promise<unknown> {
      if (!env.AI_API_KEY) throw new Error("AI_API_KEY_MISSING");
      if (!env.AI_BASE_URL || !env.AI_MODEL) throw new Error("AI_PROVIDER_CONFIG_MISSING");
      let base: URL;
      try {
        base = new URL(env.AI_BASE_URL);
      } catch {
        throw new Error("AI_BASE_URL_INVALID");
      }
      if (base.protocol !== "https:" && base.hostname !== "localhost" && base.hostname !== "127.0.0.1") {
        throw new Error("AI_BASE_URL_INVALID");
      }
      const baseUrl = base.href.endsWith("/") ? base.href : base.href + "/";
      const endpoint = new URL("chat/completions", baseUrl);
      const maxTokens = Math.min(4000, Math.max(300, Number(env.AI_MAX_OUTPUT_TOKENS) || 1800));
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + env.AI_API_KEY },
        body: JSON.stringify({
          model: env.AI_MODEL,
          temperature: 0.2,
          max_tokens: maxTokens,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: "You generate safe JSON application specifications. Return JSON only." },
            { role: "user", content: buildPrompt(input.prompt) },
          ],
        }),
        signal: input.signal,
      });
      if (!response.ok) throw new Error("AI_UPSTREAM_" + response.status);
      return response.json();
    },
  };
}
