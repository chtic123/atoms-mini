import { z } from "zod";
import { ModelResultSchema } from "../../shared/generation";

// Derive JSON Schema from the same Zod contract used to validate the final result.
// Cross-field refinements are still enforced by Zod after the provider returns.
export const modelOutputSchema = z.toJSONSchema(ModelResultSchema, { target: "draft-7" });
