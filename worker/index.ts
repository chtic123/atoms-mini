import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { AppSpecSchema, GenerateRequestSchema } from "../shared/app-spec";
import { parseModelOutput } from "./providers/parse";
import { selectProvider } from "./providers";
import type { WorkerEnv } from "./providers/types";

type Variables = { requestId: string };
type AppContext = { Bindings: WorkerEnv; Variables: Variables };

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, readonly publicMessage: string) {
    super(code);
  }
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
    const controller = new AbortController();
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let rawOutput: unknown;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          controller.abort();
          reject(new HttpError(504, "AI_TIMEOUT", "生成超时，请保留需求并重试。"));
        }, timeoutMs);
      });
      rawOutput = await Promise.race([
        provider.generateAppSpec({ prompt: parsed.data.prompt, signal: controller.signal }),
        timeout,
      ]);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (controller.signal.aborted) throw new HttpError(504, "AI_TIMEOUT", "生成超时，请保留需求并重试。");
      throw new HttpError(502, "AI_PROVIDER_ERROR", "模型暂时无法完成生成，请稍后重试。");
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }

    let output: unknown;
    try {
      output = parseModelOutput(rawOutput);
    } catch (error) {
      if (c.env.AI_DEBUG === "true") {
        console.error("AI output parse failed", {
          requestId,
          parseError: error instanceof Error ? error.message : String(error),
          rawOutput: debugModelOutput(rawOutput),
        });
      }
      throw new HttpError(502, "AI_INVALID_JSON", "模型返回格式异常，请重试。");
    }
    const spec = AppSpecSchema.safeParse(output);
    if (!spec.success) {
      console.warn("AppSpec validation failed", { requestId, issueCount: spec.error.issues.length });
      throw new HttpError(502, "APP_SPEC_INVALID", "模型生成的应用结构不符合要求，请重试。");
    }
    return c.json({ requestId, appSpec: spec.data });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const known = error instanceof HttpError
      ? error
      : message === "AI_PROVIDER_UNSUPPORTED"
        ? new HttpError(503, "AI_PROVIDER_UNSUPPORTED", "当前模型服务配置不可用。")
        : message === "AI_API_KEY_MISSING" || message === "AI_BINDING_MISSING" || message === "AI_PROVIDER_CONFIG_MISSING"
          ? new HttpError(503, "AI_PROVIDER_NOT_CONFIGURED", "模型服务尚未配置完整，请联系项目维护者。")
          : new HttpError(502, "AI_PROVIDER_ERROR", "生成服务暂时不可用，请稍后重试。");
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
