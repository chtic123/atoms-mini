import { z } from "zod";
import { AppSpecSchema } from "./app-spec";

export const RecordSchema = z.object({
  id: z.string().min(1).max(80),
  values: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict();

export const ProjectSchema = z.object({
  id: z.string().min(1).max(80),
  spec: AppSpecSchema,
  originalPrompt: z.string().max(1600),
  records: z.array(RecordSchema).max(5000),
  createdAt: z.string(),
  updatedAt: z.string(),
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
    return { workspace: result.data, issue: null, rawValue: null };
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
