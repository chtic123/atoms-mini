import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import worker from "../worker/index";
import type { WorkerEnv } from "../worker/providers/types";
import { GenerationEventSchema, type GenerationEvent } from "../shared/generation";
import { readSSE } from "../shared/sse";
import { buildPrompt } from "../worker/providers/prompt";
import { accountingSpec, brokenAccountingOutput, bytesStream, spec } from "./fixtures";

function env(output: unknown): WorkerEnv {
  return {
    ASSETS: { fetch: async () => new Response("asset") },
    AI_ENABLED: "true", AI_REMOTE_BINDINGS: "true", AI_PROVIDER: "workers-ai",
    TURNSTILE_SECRET_KEY: "test-secret",
    AI: { run: async () => output },
    GENERATE_LIMITER: { limit: async () => ({ success: true }) },
  };
}

function verify(t: TestContext, success = true) {
  t.mock.method(globalThis, "fetch", async () => Response.json({ success, action: "atoms_generate" }));
}

function request(body: unknown = { mode: "create", prompt: "创建一个任务名称清单", turnstileToken: "test-token" }) {
  return new Request("https://atoms.test/api/generate", {
    method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(body),
  });
}

async function events(response: Response): Promise<GenerationEvent[]> {
  assert.ok(response.headers.get("content-type")?.includes("text/event-stream"));
  const result: GenerationEvent[] = [];
  for await (const frame of readSSE(response.body!)) {
    const event = GenerationEventSchema.parse(JSON.parse(frame.data));
    assert.equal(frame.event, event.type);
    result.push(event);
  }
  return result;
}

test("Worker streams real deltas before completion and validates the final appSpec", async (t) => {
  verify(t);
  const raw = JSON.stringify({ summary: "已创建任务清单", appSpec: spec });
  let upstream: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { upstream = controller; } });
  const response = await worker.fetch(request(), env(body));
  assert.equal(response.status, 200);
  const iterator = readSSE(response.body!);
  assert.equal(JSON.parse((await iterator.next()).value!.data).type, "started");
  assert.equal(JSON.parse((await iterator.next()).value!.data).stage, "verified");
  assert.equal(JSON.parse((await iterator.next()).value!.data).stage, "generating");
  const half = Math.floor(raw.length / 2);
  upstream!.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ response: raw.slice(0, half) })}\n\n`));
  assert.equal(JSON.parse((await iterator.next()).value!.data).text, raw.slice(0, half));
  upstream!.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ response: raw.slice(half) })}\n\ndata: [DONE]\n\n`));
  upstream!.close();
  assert.equal(JSON.parse((await iterator.next()).value!.data).type, "delta");
  assert.equal(JSON.parse((await iterator.next()).value!.data).stage, "validating");
  const result = JSON.parse((await iterator.next()).value!.data);
  assert.equal(result.type, "result");
  assert.deepEqual(result.appSpec, spec);
  assert.equal((await iterator.next()).done, true);
});

test("Worker sends SSE errors for invalid JSON and invalid schemas without a result", async (t) => {
  verify(t);
  for (const [output, code] of [
    [{ response: "{not JSON" }, "AI_INVALID_JSON"],
    [{ response: { summary: "无效结构", appSpec: { schemaVersion: 1 } } }, "APP_SPEC_INVALID"],
  ] as const) {
    const result = await events(await worker.fetch(request(), env(output)));
    assert.equal(result.at(-1)?.type, "error");
    assert.equal((result.at(-1) as Extract<GenerationEvent, { type: "error" }>).code, code);
    assert.equal(result.some((event) => event.type === "result"), false);
  }
  const badStream = bytesStream(`data: ${JSON.stringify({ response: "{not JSON" })}\n\ndata: [DONE]\n\n`);
  const environment = env(null);
  environment.AI = { run: async (_model, input) => input.stream ? badStream : { response: "{not JSON" } };
  const result = await events(await worker.fetch(request(), environment));
  assert.equal((result.at(-1) as Extract<GenerationEvent, { type: "error" }>).code, "AI_INVALID_JSON");
});

test("Worker supports in-place modification and rejects a retained field type change", async (t) => {
  verify(t);
  const updated = { ...spec, fields: [...spec.fields, { id: "done", label: "完成", type: "boolean", required: false }] };
  const modify = { mode: "modify", prompt: "增加任务完成状态字段", turnstileToken: "token", currentSpec: spec };
  const result = await events(await worker.fetch(request(modify), env({ response: { summary: "已增加完成状态", appSpec: updated } })));
  assert.equal(result.at(-1)?.type, "result");
  const changed = { ...spec, fields: [{ ...spec.fields[0], type: "number" }] };
  const failure = await events(await worker.fetch(request(modify), env({ response: { summary: "更改类型", appSpec: changed } })));
  assert.equal((failure.at(-1) as Extract<GenerationEvent, { type: "error" }>).code, "APP_SPEC_INVALID");
});

test("Worker keeps pre-stream HTTP validation, Turnstile and rate-limit gates", async (t) => {
  verify(t);
  let calls = 0;
  const environment = env(null);
  environment.AI = { run: async () => { calls++; return null; } };
  assert.equal((await worker.fetch(request({ mode: "modify", prompt: "增加任务完成状态字段", turnstileToken: "token" }), environment)).status, 400);
  assert.equal((await worker.fetch(new Request("https://atoms.test/api/generate", { method: "POST", body: "invalid" }), environment)).status, 400);
  environment.GENERATE_LIMITER = { limit: async () => ({ success: false }) };
  assert.equal((await worker.fetch(request(), environment)).status, 429);
  assert.equal(calls, 0);
});

test("Worker sends a timeout event and cancels the upstream stream", async (t) => {
  verify(t);
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
  const environment = { ...env(body), AI_TIMEOUT_MS: "5000" };
  const result = await events(await worker.fetch(request(), environment));
  const last = result.at(-1) as Extract<GenerationEvent, { type: "error" }>;
  assert.equal(last.code, "AI_TIMEOUT");
  assert.equal(last.status, 504);
  assert.equal(cancelled, true);
});

test("Malformed accounting output triggers fresh generation from original requirements in the same SSE request", async (t) => {
  verify(t);
  assert.throws(() => JSON.parse(brokenAccountingOutput));
  const currentSpec = {
    ...accountingSpec,
    fields: accountingSpec.fields.filter((field) => field.id !== "consume_currency"),
    view: { listFields: ["consume_name", "consume_date", "consume_amount"], searchFields: ["consume_name"], filterFields: ["consumer"] },
  };
  let calls = 0;
  const environment = env(null);
  environment.AI = { run: async (_model, input) => {
    calls++;
    if (input.stream) {
      assert.equal(input.response_format, undefined);
      return bytesStream(`data: ${JSON.stringify({ response: brokenAccountingOutput })}\n\ndata: [DONE]\n\n`);
    }
    const format = input.response_format as { type: string; json_schema: { required: string[] } };
    assert.equal(format.type, "json_schema");
    assert.deepEqual(format.json_schema.required, ["summary", "appSpec"]);
    const messages = input.messages as { content: string }[];
    assert.equal(messages[1].content.includes(brokenAccountingOutput), false);
    assert.equal(messages[1].content, buildPrompt("记账工具增加消费金额的币种选择", currentSpec));
    return { response: { summary: "已增加币种选择", appSpec: accountingSpec } };
  } };
  const result = await events(await worker.fetch(request({
    mode: "modify", prompt: "记账工具增加消费金额的币种选择", turnstileToken: "token", currentSpec,
  }), environment));
  assert.equal(calls, 2);
  assert.equal(result.filter((event) => event.type === "progress" && event.stage === "retrying").length, 1);
  assert.equal(result.filter((event) => event.type === "retry").length, 1);
  assert.equal(result.some((event) => event.type === "error"), false);
  const final = result.at(-1) as Extract<GenerationEvent, { type: "result" }>;
  assert.equal(final.type, "result");
  assert.deepEqual(final.appSpec, accountingSpec);
});

test("Failed regeneration is bounded to one retry and never applies an invalid schema", async (t) => {
  verify(t);
  let calls = 0;
  const environment = env(null);
  environment.AI = { run: async () => { calls++; return { response: brokenAccountingOutput }; } };
  const result = await events(await worker.fetch(request(), environment));
  assert.equal(calls, 2);
  assert.equal(result.at(-1)?.type, "error");
  assert.equal(result.some((event) => event.type === "result"), false);
  assert.equal(result.filter((event) => event.type === "retry").length, 1);
  assert.match((result.at(-1) as Extract<GenerationEvent, { type: "error" }>).message, /重新生成一次/);
});

test("Regeneration shares the original request timeout rather than starting a second budget", async (t) => {
  verify(t);
  let calls = 0;
  const environment = { ...env(null), AI_TIMEOUT_MS: "5000" };
  environment.AI = { run: async (_model, input) => {
    calls++;
    return input.stream ? { response: brokenAccountingOutput } : new Promise<never>(() => {});
  } };
  const result = await events(await worker.fetch(request(), environment));
  const last = result.at(-1) as Extract<GenerationEvent, { type: "error" }>;
  assert.equal(calls, 2);
  assert.equal(last.code, "AI_TIMEOUT");
  assert.equal(last.status, 504);
  assert.equal(result.some((event) => event.type === "result"), false);
});
