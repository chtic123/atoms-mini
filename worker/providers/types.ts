import type { AppSpec } from "../../shared/app-spec";

export type ProviderInput = {
  prompt: string;
  currentSpec?: AppSpec;
  signal: AbortSignal;
};

export interface ModelProvider {
  streamAppSpec(input: ProviderInput): AsyncIterable<string>;
  regenerateAppSpec(input: ProviderInput): Promise<unknown>;
}

export interface WorkerEnv {
  ASSETS: { fetch(request: Request): Promise<Response> };
  AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  GENERATE_LIMITER?: { limit(input: { key: string }): Promise<{ success: boolean }> };
  AI_ENABLED?: string;
  AI_REMOTE_BINDINGS?: string;
  AI_DEBUG?: string;
  AI_PROVIDER?: string;
  AI_MODEL?: string;
  AI_BASE_URL?: string;
  AI_API_KEY?: string;
  AI_TIMEOUT_MS?: string;
  AI_MAX_OUTPUT_TOKENS?: string;
  TURNSTILE_SECRET_KEY?: string;
}
