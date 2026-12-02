import assert from "node:assert/strict";
import { test } from "node:test";
import { createOpenAICompatibleProvider } from "../worker/providers/openai-compatible";
import { parseModelOutput } from "../worker/providers/parse";
import { buildPrompt } from "../worker/providers/prompt";
import { bytesStream, spec } from "./fixtures";

test("OpenAI-compatible adapter requests streaming JSON and forwards only answer deltas", async (t) => {
  const answer = JSON.stringify({ summary: "已更新任务清单", appSpec: spec });
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    assert.equal(String(url), "https://model.test/v1/chat/completions");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.stream, true);
    assert.equal(body.response_format.type, "json_object");
    assert.ok(body.messages[1].content.includes(JSON.stringify(spec)));
    return new Response(bytesStream([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "PRIVATE_DO_NOT_FORWARD" } }] })}\r\n\r\n`,
      ...[answer.slice(0, 30), answer.slice(30)].map((content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\r\n\r\n`),
      "data: [DONE]\r\n\r\n",
    ].join(""), 1), { headers: { "content-type": "text/event-stream" } });
  });
  const provider = createOpenAICompatibleProvider({
    ASSETS: { fetch: async () => new Response() },
    AI_BASE_URL: "https://model.test/v1", AI_MODEL: "model", AI_API_KEY: "test-only",
  });
  let output = "";
  for await (const delta of provider.streamAppSpec({ prompt: "增加任务完成状态", currentSpec: spec, signal: new AbortController().signal })) output += delta;
  assert.equal(output, answer);
  assert.equal(output.includes("PRIVATE_DO_NOT_FORWARD"), false);
});

test("OpenAI-compatible regeneration uses only original input with JSON Mode and cancellation signal", async (t) => {
  const controller = new AbortController();
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.stream, false);
    assert.equal(body.response_format.type, "json_object");
    assert.equal(body.temperature, 0);
    assert.equal(init?.signal, controller.signal);
    assert.equal(body.messages[1].content, buildPrompt("增加任务完成状态", spec));
    assert.equal(JSON.stringify(body.messages).includes('summary:broken'), false);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "已重新生成", appSpec: spec }) } }] });
  });
  const provider = createOpenAICompatibleProvider({
    ASSETS: { fetch: async () => new Response() },
    AI_BASE_URL: "https://model.test/v1", AI_MODEL: "model", AI_API_KEY: "test-only",
  });
  const output = await provider.regenerateAppSpec({
    prompt: "增加任务完成状态", currentSpec: spec, signal: controller.signal,
  });
  assert.deepEqual(parseModelOutput(output), { summary: "已重新生成", appSpec: spec });
});
