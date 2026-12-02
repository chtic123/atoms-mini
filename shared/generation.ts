import { z } from "zod";
import { AppSpecSchema } from "./app-spec";

export const MAX_MODEL_TEXT = 64_000;
export const MAX_GENERATIONS = 100;

export const GenerationStepSchema = z.object({
  stage: z.enum(["queued", "verified", "generating", "validating", "retrying", "repairing", "completed", "failed", "interrupted"]),
  message: z.string().max(1200),
  at: z.string(),
}).strict();

export const GenerationSchema = z.object({
  id: z.string().min(1).max(80),
  mode: z.enum(["create", "modify"]),
  prompt: z.string().min(8).max(1600),
  status: z.enum(["running", "succeeded", "failed", "interrupted"]),
  requestId: z.string().max(80).optional(),
  steps: z.array(GenerationStepSchema).max(32),
  content: z.string().max(MAX_MODEL_TEXT),
  corrections: z.array(z.string().max(MAX_MODEL_TEXT)).max(1).default([]),
  retries: z.array(z.string().max(MAX_MODEL_TEXT)).max(1).default([]),
  summary: z.string().max(2400).optional(),
  appSpec: AppSpecSchema.optional(),
  error: z.string().max(1200).optional(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
}).strict();

export const ModelResultSchema = z.object({
  summary: z.string().trim().min(1).max(2400),
  appSpec: AppSpecSchema,
}).strict();

export const GenerationEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("started"), requestId: z.string().max(80) }).strict(),
  z.object({
    type: z.literal("progress"),
    stage: z.enum(["verified", "generating", "validating", "retrying"]),
    message: z.string().max(1200),
  }).strict(),
  z.object({ type: z.literal("delta"), text: z.string().max(MAX_MODEL_TEXT) }).strict(),
  z.object({ type: z.literal("retry"), text: z.string().max(MAX_MODEL_TEXT) }).strict(),
  z.object({ type: z.literal("result"), ...ModelResultSchema.shape }).strict(),
  z.object({
    type: z.literal("error"), code: z.string().max(80),
    message: z.string().max(1200), status: z.number().int().min(400).max(599),
  }).strict(),
]);

export type Generation = z.infer<typeof GenerationSchema>;
export type GenerationEvent = z.infer<typeof GenerationEventSchema>;
export type GenerationStep = z.infer<typeof GenerationStepSchema>;
