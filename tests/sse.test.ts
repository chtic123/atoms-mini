import assert from "node:assert/strict";
import { test } from "node:test";
import { readSSE } from "../shared/sse";
import { generateStream, GenerationError } from "../src/generate-stream";
import { streamText } from "../worker/providers/stream";
import { bytesStream, eventStream, spec } from "./fixtures";

test("SSE handles split UTF-8, CRLF, comments and multiline data", async () => {
  const frames = [];
  for await (const frame of readSSE(bytesStream(": heartbeat\r\nevent: delta\r\ndata: 中文🙂\r\ndata: 第二行\r\n\r\nevent: ignored\r\ndata: unfinished", 1))) frames.push(frame);
  assert.deepEqual(frames, [{ event: "delta", data: "中文🙂\n第二行" }]);
});

test("SSE cancellation cancels its pending upstream read", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  const controller = new AbortController();
  const iterator = readSSE(body, controller.signal);
  const pending = iterator.next();
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(cancelled, true);
});

test("SSE rejects unbounded frames", async () => {
  const consume = async () => { for await (const _ of readSSE(bytesStream("data: " + "x".repeat(130_000), 140_000))) { void _; } };
  await assert.rejects(consume(), /SSE_FRAME_TOO_LARGE/);
});

test("Provider adapter forwards public content and excludes private reasoning", () => {
  assert.equal(streamText({ choices: [{ delta: { reasoning_content: "private reasoning", content: "正文" } }] }), "正文");
  assert.equal(streamText({ choices: [{ delta: { reasoning_content: "private reasoning" } }] }), "");
  assert.equal(streamText({ response: "Workers AI 正文" }), "Workers AI 正文");
});

const request = { mode: "create" as const, prompt: "创建一个任务名称清单", turnstileToken: "test" };

test("POST SSE client validates events and applies only the terminal schema", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(init?.method, "POST");
    assert.equal((init?.headers as Record<string, string>).accept, "text/event-stream");
    return new Response(eventStream([
      { type: "started", requestId: "request-1" },
      { type: "delta", text: '{"summary":"任务清单"}' },
      { type: "result", summary: "已生成任务清单", appSpec: spec },
    ]), { headers: { "content-type": "text/event-stream" } });
  });
  const events: string[] = [];
  await generateStream(request, (event) => events.push(event.type), new AbortController().signal);
  assert.deepEqual(events, ["started", "delta", "result"]);
});

test("POST SSE client preserves partial events but rejects a truncated response", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(eventStream([
    { type: "started", requestId: "request-1" }, { type: "delta", text: "部分正文" },
  ]), { headers: { "content-type": "text/event-stream" } }));
  const events: string[] = [];
  await assert.rejects(generateStream(request, (event) => events.push(event.type), new AbortController().signal), /连接在生成完成前中断/);
  assert.deepEqual(events, ["started", "delta"]);
});

test("POST SSE client rejects invalid schema and out-of-order result", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(bytesStream(
    'event: result\ndata: {"type":"result","summary":"无效","appSpec":{"schemaVersion":1}}\n\n',
  ), { headers: { "content-type": "text/event-stream" } }));
  let applied = false;
  await assert.rejects(generateStream(request, () => { applied = true; }, new AbortController().signal), /校验失败/);
  assert.equal(applied, false);
});

test("POST SSE client keeps the preflight status and stream error message", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: { code: "RATE_LIMITED", message: "请求太频繁" } }, { status: 429 }));
  await assert.rejects(generateStream(request, () => {}, new AbortController().signal), (error: unknown) => error instanceof GenerationError && error.code === "RATE_LIMITED");
});

test("POST SSE client rejects a valid result that arrives before started", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(eventStream([
    { type: "result", summary: "任务清单", appSpec: spec },
  ]), { headers: { "content-type": "text/event-stream" } }));
  let applied = false;
  await assert.rejects(generateStream(request, () => { applied = true; }, new AbortController().signal), /缺少开始事件/);
  assert.equal(applied, false);
});

test("POST SSE client classifies a broken transport as interrupted", async (t) => {
  const body = new ReadableStream<Uint8Array>({ pull(controller) { controller.error(new TypeError("Network error")); } });
  t.mock.method(globalThis, "fetch", async () => new Response(body, { headers: { "content-type": "text/event-stream" } }));
  await assert.rejects(generateStream(request, () => {}, new AbortController().signal), (error: unknown) => error instanceof GenerationError && error.code === "STREAM_INTERRUPTED");
});

test("POST SSE client retains regeneration content and accepts only a validated final result", async (t) => {
  const regenerated = JSON.stringify({ summary: "已重新生成", appSpec: spec });
  t.mock.method(globalThis, "fetch", async () => new Response(eventStream([
    { type: "started", requestId: "request-retry" },
    { type: "delta", text: '{"summary:invalid"}' },
    { type: "progress", stage: "retrying", message: "正在重新生成" },
    { type: "retry", text: regenerated },
    { type: "result", summary: "已重新生成", appSpec: spec },
  ]), { headers: { "content-type": "text/event-stream" } }));
  const received: string[] = [];
  await generateStream(request, (event) => received.push(event.type), new AbortController().signal);
  assert.deepEqual(received, ["started", "delta", "progress", "retry", "result"]);
});

test("POST SSE client rejects retries beyond the one-retry limit", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(eventStream([
    { type: "started", requestId: "request-retry" },
    { type: "retry", text: "{}" },
    { type: "retry", text: "{}" },
    { type: "result", summary: "不应应用", appSpec: spec },
  ]), { headers: { "content-type": "text/event-stream" } }));
  let applied = false;
  await assert.rejects(generateStream(request, (event) => { if (event.type === "result") applied = true; }, new AbortController().signal), /重试次数超限/);
  assert.equal(applied, false);
});
