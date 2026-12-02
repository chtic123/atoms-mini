import { z } from "zod";
import { AppSpecSchema } from "./app-spec";
import { GenerationSchema, MAX_GENERATIONS } from "./generation";

export const RecordSchema = z.object({
  id: z.string().min(1).max(80),
  values: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict();

export const ProjectSchema = z.object({
  id: z.string().min(1).max(80),
  spec: AppSpecSchema.nullable(),
  originalPrompt: z.string().max(1600),
  records: z.array(RecordSchema).max(5000),
  createdAt: z.string(),
  updatedAt: z.string(),
  generations: z.array(GenerationSchema).max(MAX_GENERATIONS).default([]),
}).strict();

export const WorkspaceSchema = z.object({
  schemaVersion: z.literal(1),
  currentProjectId: z.string().nullable(),
  projects: z.array(ProjectSchema).max(30),
  updatedAt: z.string(),
}).strict();

export type AppRecord = z.infer<typeof RecordSchema>;
export type Project = z.infer<typeof ProjectSchema>;
export type Workspace = z.infer<typeof WorkspaceSchema>;

export const STORAGE_KEY = "atoms-mini:v1:workspace";

export function emptyWorkspace(): Workspace {
  return { schemaVersion: 1, currentProjectId: null, projects: [], updatedAt: new Date().toISOString() };
}

export function loadWorkspace(): { workspace: Workspace; issue: string | null; rawValue: string | null } {
  try {
    const rawValue = window.localStorage.getItem(STORAGE_KEY);
    if (!rawValue) return { workspace: emptyWorkspace(), issue: null, rawValue: null };
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawValue);
    } catch {
      return { workspace: emptyWorkspace(), issue: "本地工作区数据无法解析。原始数据仍保留在浏览器中；导出备份后可创建新工作区。", rawValue };
    }
    const result = WorkspaceSchema.safeParse(parsed);
    if (!result.success) {
      return { workspace: emptyWorkspace(), issue: "本地工作区数据版本不兼容。原始数据仍保留在浏览器中；导出备份后可创建新工作区。", rawValue };
    }
    const stamp = new Date().toISOString();
    const workspace = {
      ...result.data,
      projects: result.data.projects.map((project) => ({
        ...project,
        generations: project.generations.map((generation) => generation.status === "running" ? {
          ...generation,
          status: "interrupted" as const,
          finishedAt: stamp,
          error: "页面已关闭或刷新，本次处理已中断。可以继续输入需求重试。",
          steps: [...generation.steps.slice(0, 31), {
            stage: "interrupted" as const,
            message: "页面已关闭或刷新，保留已收到的处理记录。",
            at: stamp,
          }],
        } : generation),
      })),
    };
    return { workspace, issue: null, rawValue: null };
  } catch {
    return { workspace: emptyWorkspace(), issue: "浏览器未允许本地存储，数据无法持久保存。", rawValue: null };
  }
}

export function saveWorkspace(workspace: Workspace): { ok: true } | { ok: false; message: string } {
  const result = WorkspaceSchema.safeParse(workspace);
  if (!result.success) return { ok: false, message: "工作区数据校验失败，未能保存。" };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(result.data));
    return { ok: true };
  } catch {
    return { ok: false, message: "浏览器存储空间不足或不可用，当前修改尚未持久保存。" };
  }
}
