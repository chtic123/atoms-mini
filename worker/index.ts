import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { AppSpecSchema, GenerateRequestSchema, keepsFieldTypes } from "../shared/app-spec";
import { MAX_MODEL_TEXT, ModelResultSchema, type GenerationEvent } from "../shared/generation";
import { parseModelOutput } from "./providers/parse";
import { fallbackText } from "./providers/stream";
import { selectProvider } from "./providers";
import type { WorkerEnv } from "./providers/types";

type Variables = { requestId: string };
type AppContext = { Bindings: WorkerEnv; Variables: Variables };

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, readonly publicMessage: string, readonly detail?: string) {
    super(code);
  }
}

function publicError(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  const message = error instanceof Error ? error.message : "";
  if (message === "AI_PROVIDER_UNSUPPORTED") return new HttpError(503, message, "当前模型服务配置不可用。");
  if (["AI_API_KEY_MISSING", "AI_BINDING_MISSING", "AI_PROVIDER_CONFIG_MISSING", "AI_BASE_URL_INVALID"].includes(message)) {
    return new HttpError(503, "AI_PROVIDER_NOT_CONFIGURED", "模型服务尚未配置完整，请联系项目维护者。");
  }
  return new HttpError(502, "AI_PROVIDER_ERROR", "生成服务暂时不可用，请稍后重试。");
}

function debugModelOutput(value: unknown): string {
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? String(value);
  } catch {
    serialized = "[unserializable model output]";
  }
  const maxLength = 16_000;
  return serialized.length > maxLength ? serialized.slice(0, maxLength) + "… [truncated]" : serialized;
}

const app = new Hono<AppContext>();

app.use("/api/*", async (c, next) => {
  c.set("requestId", crypto.randomUUID());
  await next();
});

app.get("/api/health", (c) => {
  const provider = c.env.AI_PROVIDER || "workers-ai";
  const providerReady = provider === "workers-ai"
    ? c.env.AI_REMOTE_BINDINGS === "true" && Boolean(c.env.AI)
    : Boolean(c.env.AI_BASE_URL && c.env.AI_MODEL && c.env.AI_API_KEY);
  return c.json({
    ok: true,
    aiEnabled: c.env.AI_ENABLED === "true",
    provider,
    providerReady,
    turnstileConfigured: Boolean(c.env.TURNSTILE_SECRET_KEY),
    rateLimitConfigured: Boolean(c.env.GENERATE_LIMITER),
    streaming: true,
  });
});

async function verifyTurnstile(token: string, secret: string, remoteIp?: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret, response: token, remoteip: remoteIp, idempotency_key: crypto.randomUUID() }),
      signal: controller.signal,
    });
    if (!response.ok) throw new HttpError(503, "TURNSTILE_UNAVAILABLE", "人机验证服务暂不可用，请稍后重试。");
    const result = await response.json() as { success?: boolean; action?: string };
    return result.success === true && (!result.action || result.action === "atoms_generate");
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, "TURNSTILE_UNAVAILABLE", "人机验证服务暂不可用，请稍后重试。");
  } finally {
    clearTimeout(timer);
  }
}

app.post("/api/generate", async (c) => {
  const requestId = c.get("requestId");
  try {
    if (c.env.AI_ENABLED !== "true") throw new HttpError(503, "AI_DISABLED", "应用生成服务暂时关闭，请稍后再试。");
    if ((c.env.AI_PROVIDER || "workers-ai") === "workers-ai" && c.env.AI_REMOTE_BINDINGS !== "true") {
      throw new HttpError(503, "AI_REMOTE_REQUIRED", "当前本地模式不会调用 Workers AI。开通 workers.dev 后运行 npm run dev:remote，或切换到 OpenAI 兼容模型。");
    }
    if ((c.env.AI_PROVIDER || "workers-ai") === "workers-ai" && !c.env.AI) {
      throw new HttpError(503, "AI_REMOTE_REQUIRED", "Workers AI binding 不可用。检查 Cloudflare 登录和 workers.dev 配置后重试。");
    }
    const contentType = c.req.header("content-type") || "";
    if (!contentType.toLowerCase().includes("application/json")) {
      throw new HttpError(400, "INVALID_CONTENT_TYPE", "请求格式无效，请刷新页面后重试。");
    }
    if (Number(c.req.header("content-length") || "0") > 20_000) {
      throw new HttpError(413, "BODY_TOO_LARGE", "请求内容过长，请缩短需求后重试。");
    }
    const rawBody = await c.req.raw.text();
    if (new TextEncoder().encode(rawBody).byteLength > 20_000) {
      throw new HttpError(413, "BODY_TOO_LARGE", "请求内容过长，请缩短需求后重试。");
    }
    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      throw new HttpError(400, "INVALID_JSON", "请求格式无效，请检查输入后重试。");
    }
    const parsed = GenerateRequestSchema.safeParse(json);
    if (!parsed.success) throw new HttpError(400, "INVALID_REQUEST", "请填写至少 8 个字的需求，最多 1600 字。");
    if (!c.env.TURNSTILE_SECRET_KEY) {
      throw new HttpError(503, "TURNSTILE_NOT_CONFIGURED", "服务端尚未配置人机验证，请联系项目维护者。");
    }

    const remoteIp = c.req.header("CF-Connecting-IP");
    const verified = await verifyTurnstile(parsed.data.turnstileToken, c.env.TURNSTILE_SECRET_KEY, remoteIp);
    if (!verified) throw new HttpError(400, "TURNSTILE_REJECTED", "人机验证已失效，请重新验证后再试。");

    if (c.env.GENERATE_LIMITER) {
      const limit = await c.env.GENERATE_LIMITER.limit({ key: remoteIp || "unknown" });
      if (!limit.success) throw new HttpError(429, "RATE_LIMITED", "请求太频繁，请稍等一分钟后再试。");
    }

    const provider = selectProvider(c.env);
    const timeoutMs = Math.min(90_000, Math.max(5000, Number(c.env.AI_TIMEOUT_MS) || 45_000));
    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");
    const response = streamSSE(c, async (stream) => {
      const controller = new AbortController();
      const disconnect = () => controller.abort();
      stream.onAbort(disconnect);
      c.req.raw.signal.addEventListener("abort", disconnect, { once: true });
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      let abortListener: (() => void) | undefined;
      const send = async (event: GenerationEvent) => {
        if (!stream.aborted) await stream.writeSSE({ event: event.type, data: JSON.stringify(event) });
      };
      const heartbeat = setInterval(() => {
        if (!stream.aborted) void stream.write(": keep-alive\n\n").catch(disconnect);
      }, 10_000);
      try {
        await send({ type: "started", requestId });
        await send({ type: "progress", stage: "verified", message: "需求格式、人机验证和请求频率检查已通过。" });
        await send({
          type: "progress", stage: "generating",
          message: parsed.data.mode === "modify" ? "正在根据已有应用结构和新需求生成更新，保留原有字段标识与类型。" : "正在根据你的需求生成应用说明、字段和视图。",
        });
        const timeout = new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            timedOut = true;
            controller.abort();
            reject(new HttpError(504, "AI_TIMEOUT", "生成超时，请保留需求并重试。"));
          }, timeoutMs);
        });
        const aborted = new Promise<never>((_, reject) => {
          abortListener = () => reject(new DOMException("Aborted", "AbortError"));
          controller.signal.addEventListener("abort", abortListener, { once: true });
          if (controller.signal.aborted) abortListener();
        });
        const generate = async () => {
          let text = "";
          for await (const delta of provider.streamAppSpec({
            prompt: parsed.data.prompt,
            currentSpec: parsed.data.mode === "modify" ? parsed.data.currentSpec : undefined,
            signal: controller.signal,
          })) {
            if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
            text += delta;
            if (text.length > MAX_MODEL_TEXT) throw new HttpError(502, "AI_INVALID_JSON", "模型输出过长，请缩短需求后重试。");
            await send({ type: "delta", text: delta });
          }
          if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
          await send({ type: "progress", stage: "validating", message: "模型正文已接收，正在校验字段、视图引用和最终应用结构。" });
          const validate = (candidate: string) => {
            let output: unknown;
            try {
              output = parseModelOutput(candidate);
            } catch (error) {
              if (c.env.AI_DEBUG === "true") {
                console.error("AI output parse failed", { requestId, parseError: String(error), rawOutput: debugModelOutput(candidate) });
              }
              throw new HttpError(502, "AI_INVALID_JSON", "模型返回格式异常，请重试。", String(error).slice(0, 1200));
            }
            // Accept legacy direct AppSpec output as well as the public-summary envelope.
            const direct = AppSpecSchema.safeParse(output);
            const result = ModelResultSchema.safeParse(direct.success
              ? { summary: `已${parsed.data.mode === "modify" ? "更新" : "生成"}“${direct.data.title}”，包含 ${direct.data.fields.length} 个字段。`, appSpec: direct.data }
              : output);
            if (!result.success) {
              const detail = result.error.issues.slice(0, 12).map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n");
              throw new HttpError(502, "APP_SPEC_INVALID", "模型生成的应用结构不符合要求，请重试。", detail.slice(0, 2400));
            }
            if (parsed.data.mode === "modify" && !keepsFieldTypes(parsed.data.currentSpec, result.data.appSpec)) {
              throw new HttpError(502, "APP_SPEC_INVALID", "更新改变了已有字段的类型，未应用修改。请保留字段类型后重试。");
            }
            return result.data;
          };
          try {
            return validate(text);
          } catch (error) {
            if (!(error instanceof HttpError) || !["AI_INVALID_JSON", "APP_SPEC_INVALID"].includes(error.code)) throw error;
            if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
            await send({
              type: "progress", stage: "retrying",
              message: "模型输出未通过 JSON 或应用结构校验，正在按原始需求重新生成一次。",
            });
            const regenerated = await provider.regenerateAppSpec({
              prompt: parsed.data.prompt,
              currentSpec: parsed.data.mode === "modify" ? parsed.data.currentSpec : undefined,
              signal: controller.signal,
            });
            if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
            const retryText = fallbackText(regenerated);
            if (retryText.length > MAX_MODEL_TEXT) {
              throw new HttpError(502, "AI_INVALID_JSON", "重新生成的模型输出过长，未应用结果。请重试。");
            }
            await send({ type: "retry", text: retryText });
            await send({ type: "progress", stage: "validating", message: "重新生成的正文已接收，正在校验 JSON 和最终应用结构。" });
            try {
              return validate(retryText);
            } catch (finalError) {
              if (finalError instanceof HttpError) {
                throw new HttpError(finalError.status, finalError.code, "模型重新生成一次后仍未通过 JSON 或应用结构校验，未应用结果。请重试。");
              }
              throw finalError;
            }
          }
        };
        const result = await Promise.race([generate(), timeout, aborted]);
        if (!controller.signal.aborted) await send({ type: "result", ...result });
      } catch (error) {
        if (stream.aborted || (controller.signal.aborted && !timedOut)) return;
        const known = timedOut ? new HttpError(504, "AI_TIMEOUT", "生成超时，请保留需求并重试。") : publicError(error);
        console.error("Generate stream failed", { requestId, code: known.code });
        await send({ type: "error", code: known.code, message: known.publicMessage, status: known.status });
      } finally {
        clearInterval(heartbeat);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        controller.abort();
        if (abortListener) controller.signal.removeEventListener("abort", abortListener);
        c.req.raw.signal.removeEventListener("abort", disconnect);
      }
    });
    response.headers.set("Cache-Control", "no-cache, no-transform");
    return response;
  } catch (error) {
    const known = publicError(error);
    console.error("Generate request failed", { requestId, code: known.code });
    return c.json(
      { error: { code: known.code, message: known.publicMessage }, requestId },
      known.status as ContentfulStatusCode,
    );
  }
});

app.all("/api/*", (c) => c.json(
  { error: { code: "NOT_FOUND", message: "接口不存在。" }, requestId: c.get("requestId") },
  404,
));

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (new URL(request.url).pathname.startsWith("/api/")) return await app.fetch(request, env);
    return env.ASSETS.fetch(request);
  },
};
