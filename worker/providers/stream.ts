import { MAX_MODEL_TEXT } from "../../shared/generation";
import { readSSE } from "../../shared/sse";
import { extractModelText, parseModelOutput } from "./parse";

export function streamText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const payload = value as Record<string, unknown>;
  if (payload.error) throw new Error("AI_UPSTREAM_STREAM_ERROR");
  // Only public answer content is forwarded. Provider-internal reasoning is not exposed.
  if (typeof payload.response === "string") return payload.response;
  if (payload.response && typeof payload.response === "object") return JSON.stringify(payload.response);
  const choices = payload.choices;
  if (!Array.isArray(choices)) return "";
  const delta = choices[0]?.delta;
  return typeof delta?.content === "string" ? delta.content : "";
}

export async function* modelDeltas(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<string> {
  let received = 0;
  for await (const frame of readSSE(body, signal)) {
    if (frame.data === "[DONE]") return;
    const text = streamText(JSON.parse(frame.data));
    received += text.length;
    if (received > MAX_MODEL_TEXT) throw new Error("AI_OUTPUT_TOO_LARGE");
    if (text) yield text;
  }
}

export function fallbackText(value: unknown): string {
  const text = extractModelText(value) ?? JSON.stringify(parseModelOutput(value));
  if (text.length > MAX_MODEL_TEXT) throw new Error("AI_OUTPUT_TOO_LARGE");
  return text;
}
