import type { GenerateRequest } from "../shared/app-spec";
import { GenerationEventSchema, type GenerationEvent } from "../shared/generation";
import { readSSE } from "../shared/sse";

export class GenerationError extends Error {
  constructor(message: string, readonly code = "STREAM_ERROR") {
    super(message);
  }
}

export async function generateStream(
  request: GenerateRequest,
  onEvent: (event: GenerationEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    // EventSource cannot POST a JSON body or Turnstile token. Read the POST SSE body incrementally.
    response = await fetch("/api/generate", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify(request),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new GenerationError("无法连接生成服务，请检查网络后重试。");
  }
  if (!response.ok) {
    let failure: { error?: { code?: string; message?: string } } = {};
    try { failure = await response.json(); } catch { /* Use the status fallback. */ }
    throw new GenerationError(failure.error?.message || `生成服务返回错误（${response.status}），请稍后重试。`, failure.error?.code);
  }
  if (!response.headers.get("content-type")?.includes("text/event-stream") || !response.body) {
    throw new GenerationError("生成服务未返回有效的实时处理流，请稍后重试。");
  }
  let started = false;
  let progressCount = 0;
  let retryCount = 0;
  try {
    for await (const frame of readSSE(response.body, signal)) {
      let value: unknown;
      try { value = JSON.parse(frame.data); } catch {
        throw new GenerationError("实时处理流格式异常，未应用生成结果。");
      }
      const parsed = GenerationEventSchema.safeParse(value);
      if (!parsed.success || frame.event !== parsed.data.type) {
        throw new GenerationError("实时处理事件校验失败，未应用生成结果。");
      }
      const event = parsed.data;
      if (event.type === "error") throw new GenerationError(event.message, event.code);
      if (event.type === "started") {
        if (started) throw new GenerationError("实时处理流重复开始，未应用结果。");
        started = true;
      } else if (!started) {
        throw new GenerationError("实时处理流缺少开始事件，未应用结果。");
      }
      if (event.type === "progress" && ++progressCount > 24) {
        throw new GenerationError("实时处理步骤过多，未应用结果。");
      }
      if (event.type === "retry" && ++retryCount > 1) {
        throw new GenerationError("实时处理流重试次数超限，未应用结果。");
      }
      onEvent(event);
      if (event.type === "result") return;
    }
  } catch (error) {
    if (error instanceof GenerationError || signal.aborted) throw error;
    throw new GenerationError("处理连接中断，已保留收到的内容，请重试。", "STREAM_INTERRUPTED");
  }
  throw new GenerationError("连接在生成完成前中断，已保留收到的内容，请重试。", "STREAM_INTERRUPTED");
}
