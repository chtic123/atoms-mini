import { buildPrompt } from "./prompt";
import type { ModelProvider, ProviderInput, WorkerEnv } from "./types";
import { fallbackText, modelDeltas } from "./stream";
import { modelOutputSchema } from "./output-schema";

export function createWorkersAIProvider(env: WorkerEnv): ModelProvider {
  if (!env.AI) throw new Error("AI_BINDING_MISSING");
  const ai = env.AI;
  return {
    async *streamAppSpec(input: ProviderInput): AsyncGenerator<string> {
      const model = env.AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
      const maxTokens = Math.min(4000, Math.max(300, Number(env.AI_MAX_OUTPUT_TOKENS) || 1800));
      const output = await ai.run(model, {
        messages: [
          { role: "system", content: "Return JSON with a brief public summary and a safe appSpec. No internal reasoning." },
          { role: "user", content: buildPrompt(input.prompt, input.currentSpec) },
        ],
        stream: true,
        // Workers AI JSON Mode does not support streaming. Use it only for regeneration.
        max_tokens: maxTokens,
      });
      if (input.signal.aborted) {
        if (output instanceof ReadableStream) await output.cancel();
        throw new DOMException("Aborted", "AbortError");
      }
      if (output instanceof ReadableStream) {
        yield* modelDeltas(output, input.signal);
      } else if (output instanceof Response && output.body) {
        yield* modelDeltas(output.body, input.signal);
      } else {
        yield fallbackText(output);
      }
    },
    async regenerateAppSpec(input): Promise<unknown> {
      if (input.signal.aborted) throw new DOMException("Aborted", "AbortError");
      const output = await ai.run(env.AI_MODEL || "@cf/meta/llama-3.3-70b-instruct-fp8-fast", {
        messages: [
          { role: "system", content: "Return JSON with a brief public summary and a safe appSpec. No internal reasoning." },
          { role: "user", content: buildPrompt(input.prompt, input.currentSpec) },
        ],
        stream: false,
        response_format: { type: "json_schema", json_schema: modelOutputSchema },
        max_tokens: Math.min(4000, Math.max(300, Number(env.AI_MAX_OUTPUT_TOKENS) || 1800)),
      });
      if (input.signal.aborted) throw new DOMException("Aborted", "AbortError");
      return output;
    },
  };
}
