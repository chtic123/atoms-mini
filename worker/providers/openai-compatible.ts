import { buildPrompt } from "./prompt";
import type { ModelProvider, ProviderInput, WorkerEnv } from "./types";
import { fallbackText, modelDeltas } from "./stream";

export function createOpenAICompatibleProvider(env: WorkerEnv): ModelProvider {
  if (!env.AI_API_KEY) throw new Error("AI_API_KEY_MISSING");
  if (!env.AI_BASE_URL || !env.AI_MODEL) throw new Error("AI_PROVIDER_CONFIG_MISSING");
  const apiKey = env.AI_API_KEY;
  const model = env.AI_MODEL;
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
  return {
    async *streamAppSpec(input: ProviderInput): AsyncGenerator<string> {
      const maxTokens = Math.min(4000, Math.max(300, Number(env.AI_MAX_OUTPUT_TOKENS) || 1800));
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + apiKey, accept: "text/event-stream" },
        body: JSON.stringify({
          model,
          stream: true,
          temperature: 0.2,
          max_tokens: maxTokens,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: "Return JSON with a brief public summary and a safe appSpec. No internal reasoning." },
            { role: "user", content: buildPrompt(input.prompt, input.currentSpec) },
          ],
        }),
        signal: input.signal,
      });
      if (!response.ok) throw new Error("AI_UPSTREAM_" + response.status);
      if (response.headers.get("content-type")?.includes("text/event-stream")) {
        if (!response.body) throw new Error("EMPTY_MODEL_OUTPUT");
        yield* modelDeltas(response.body, input.signal);
      } else {
        yield fallbackText(await response.json());
      }
    },
    async regenerateAppSpec(input): Promise<unknown> {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer " + apiKey },
        body: JSON.stringify({
          model, stream: false, temperature: 0,
          max_tokens: Math.min(4000, Math.max(300, Number(env.AI_MAX_OUTPUT_TOKENS) || 1800)),
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: "Return JSON with a brief public summary and a safe appSpec. No internal reasoning." },
            { role: "user", content: buildPrompt(input.prompt, input.currentSpec) },
          ],
        }),
        signal: input.signal,
      });
      if (!response.ok) throw new Error("AI_UPSTREAM_" + response.status);
      return response.json();
    },
  };
}
