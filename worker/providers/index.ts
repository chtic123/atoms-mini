import { createOpenAICompatibleProvider } from "./openai-compatible";
import { createWorkersAIProvider } from "./workers-ai";
import type { ModelProvider, WorkerEnv } from "./types";

export function selectProvider(env: WorkerEnv): ModelProvider {
  switch (env.AI_PROVIDER || "workers-ai") {
    case "workers-ai": return createWorkersAIProvider(env);
    case "openai-compatible": return createOpenAICompatibleProvider(env);
    default: throw new Error("AI_PROVIDER_UNSUPPORTED");
  }
}
