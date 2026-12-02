import { z } from "zod";

export const FieldTypeSchema = z.enum(["text", "number", "date", "select", "boolean"]);

export const FieldSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/i, "字段 ID 格式无效"),
  label: z.string().trim().min(1).max(32),
  type: FieldTypeSchema,
  required: z.boolean(),
  options: z.array(z.string().trim().min(1).max(24)).min(1).max(8).optional(),
}).strict().superRefine((field, ctx) => {
  if (field.type === "select" && !field.options) {
    ctx.addIssue({ code: "custom", path: ["options"], message: "单选字段必须提供选项" });
  }
  if (field.type !== "select" && field.options) {
    ctx.addIssue({ code: "custom", path: ["options"], message: "只有单选字段可以包含选项" });
  }
  if (field.options && new Set(field.options).size !== field.options.length) {
    ctx.addIssue({ code: "custom", path: ["options"], message: "选项不能重复" });
  }
});

export const AppSpecSchema = z.object({
  schemaVersion: z.literal(1),
  title: z.string().trim().min(1).max(48),
  description: z.string().trim().max(120),
  fields: z.array(FieldSchema).min(1).max(12),
  view: z.object({
    listFields: z.array(z.string()).min(1).max(6),
    searchFields: z.array(z.string()).max(8),
    filterFields: z.array(z.string()).max(4),
  }).strict(),
}).strict().superRefine((spec, ctx) => {
  const ids = new Set(spec.fields.map((field) => field.id));
  if (ids.size !== spec.fields.length) {
    ctx.addIssue({ code: "custom", path: ["fields"], message: "字段 ID 必须唯一" });
  }
  for (const [group, fields] of Object.entries(spec.view)) {
    if (new Set(fields).size !== fields.length) {
      ctx.addIssue({ code: "custom", path: ["view", group], message: "展示字段不能重复" });
    }
    for (const id of fields) {
      if (!ids.has(id)) {
        ctx.addIssue({ code: "custom", path: ["view", group], message: "展示配置引用了不存在的字段" });
      }
    }
  }
  for (const id of spec.view.filterFields) {
    const field = spec.fields.find((candidate) => candidate.id === id);
    if (field && field.type !== "select" && field.type !== "boolean") {
      ctx.addIssue({ code: "custom", path: ["view", "filterFields"], message: "筛选字段只能是单选或布尔字段" });
    }
  }
});

export type AppSpec = z.infer<typeof AppSpecSchema>;
export type AppField = z.infer<typeof FieldSchema>;
export type FieldType = z.infer<typeof FieldTypeSchema>;

const requestFields = {
  prompt: z.string().trim().min(8).max(1600),
  turnstileToken: z.string().min(1).max(2048),
};

export const GenerateRequestSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("create"), ...requestFields }).strict(),
  z.object({ mode: z.literal("modify"), ...requestFields, currentSpec: AppSpecSchema }).strict(),
]);

export function keepsFieldTypes(current: AppSpec, next: AppSpec): boolean {
  return next.fields.every((field) => {
    const previous = current.fields.find((item) => item.id === field.id);
    return !previous || previous.type === field.type;
  });
}

export type GenerateRequest = z.infer<typeof GenerateRequestSchema>;
