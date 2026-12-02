import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { GenerateRequestSchema, keepsFieldTypes } from "../shared/app-spec";
import { GenerationSchema } from "../shared/generation";
import { loadWorkspace, saveWorkspace, WorkspaceSchema } from "../shared/workspace";
import { spec } from "./fixtures";

const stamp = "2026-12-02T12:00:00.000Z";
const legacy = {
  schemaVersion: 1, currentProjectId: "project-1", updatedAt: stamp,
  projects: [{ id: "project-1", spec, originalPrompt: "创建一个任务名称清单", records: [{ id: "record-1", values: { name: "保留这条记录" }, createdAt: stamp, updatedAt: stamp }], createdAt: stamp, updatedAt: stamp }],
};

function storage(t: TestContext, original: string) {
  let raw = original;
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    localStorage: { getItem: () => raw, setItem: (_: string, value: string) => { raw = value; } },
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });
  return () => raw;
}

test("Old workspaces acquire empty AI history without losing applications or records", (t) => {
  storage(t, JSON.stringify(legacy));
  const loaded = loadWorkspace();
  assert.equal(loaded.issue, null);
  assert.deepEqual(loaded.workspace.projects[0].generations, []);
  assert.deepEqual(loaded.workspace.projects[0].records, legacy.projects[0].records);
});

test("Drafts and partial output persist; reload marks a running request interrupted", (t) => {
  const parsed = WorkspaceSchema.parse(legacy);
  parsed.projects[0].spec = null;
  parsed.projects[0].generations.push(GenerationSchema.parse({
    id: "turn-1", mode: "create", prompt: "创建一个任务名称清单", status: "running", content: "部分中文正文",
    steps: [{ stage: "generating", message: "正在生成", at: stamp }], startedAt: stamp,
  }));
  const raw = storage(t, JSON.stringify(parsed));
  const loaded = loadWorkspace();
  const run = loaded.workspace.projects[0].generations[0];
  assert.equal(run.status, "interrupted");
  assert.equal(run.content, "部分中文正文");
  assert.equal(run.steps.at(-1)?.stage, "interrupted");
  assert.equal(saveWorkspace(loaded.workspace).ok, true);
  assert.equal(JSON.parse(raw()).projects[0].generations[0].status, "interrupted");
});

test("Invalid stored data remains untouched and is available as a backup", (t) => {
  const raw = storage(t, "{broken");
  const loaded = loadWorkspace();
  assert.equal(loaded.rawValue, "{broken");
  assert.equal(raw(), "{broken");
});

test("Modify requests require a validated currentSpec; retained field types stay stable", () => {
  assert.equal(GenerateRequestSchema.safeParse({ mode: "modify", prompt: "增加任务优先级字段", turnstileToken: "token" }).success, false);
  assert.equal(GenerateRequestSchema.safeParse({ mode: "modify", prompt: "增加任务优先级字段", turnstileToken: "token", currentSpec: spec }).success, true);
  assert.equal(keepsFieldTypes(spec, { ...spec, fields: [{ ...spec.fields[0], type: "number" }] }), false);
  assert.equal(keepsFieldTypes(spec, { ...spec, fields: [...spec.fields, { id: "done", label: "完成", type: "boolean", required: false }] }), true);
});

test("Original and correction output round-trip with the final schema", (t) => {
  const workspace = WorkspaceSchema.parse(legacy);
  workspace.projects[0].generations.push(GenerationSchema.parse({
    id: "repair-1", mode: "modify", prompt: "增加任务完成状态字段",
    status: "succeeded", content: '{"summary:invalid"}',
    corrections: [JSON.stringify({ summary: "已修正", appSpec: spec })],
    appSpec: spec, summary: "已修正", startedAt: stamp, finishedAt: stamp, steps: [],
  }));
  storage(t, JSON.stringify(workspace));
  assert.equal(saveWorkspace(workspace).ok, true);
  const restored = loadWorkspace().workspace.projects[0].generations[0];
  assert.equal(restored.content, '{"summary:invalid"}');
  assert.equal(restored.corrections.length, 1);
  assert.deepEqual(restored.retries, []);
  assert.deepEqual(restored.appSpec, spec);
});

test("Original and regenerated output persist separately with the final schema", (t) => {
  const workspace = WorkspaceSchema.parse(legacy);
  const retryText = JSON.stringify({ summary: "已重新生成", appSpec: spec });
  workspace.projects[0].generations.push(GenerationSchema.parse({
    id: "retry-1", mode: "modify", prompt: "增加任务完成状态字段",
    status: "succeeded", content: '{"summary:invalid"}', retries: [retryText],
    appSpec: spec, summary: "已重新生成", startedAt: stamp, finishedAt: stamp,
    steps: [{ stage: "retrying", message: "正在重新生成", at: stamp }],
  }));
  storage(t, JSON.stringify(workspace));
  assert.equal(saveWorkspace(workspace).ok, true);
  const restored = loadWorkspace().workspace.projects[0].generations[0];
  assert.equal(restored.content, '{"summary:invalid"}');
  assert.deepEqual(restored.retries, [retryText]);
  assert.deepEqual(restored.corrections, []);
  assert.deepEqual(restored.appSpec, spec);
});
