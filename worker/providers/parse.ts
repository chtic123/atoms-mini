function parseJsonText(text: string): unknown {
  let cleaned = text.trim();
  const fence = String.fromCharCode(96).repeat(3);
  if (cleaned.startsWith(fence)) {
    const firstLine = cleaned.indexOf("\n");
    cleaned = firstLine >= 0 ? cleaned.slice(firstLine + 1) : cleaned.slice(fence.length);
    if (cleaned.trimEnd().endsWith(fence)) cleaned = cleaned.trimEnd().slice(0, -fence.length);
  }
  return JSON.parse(cleaned);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function extractModelText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return null;
  if (typeof value.response === "string") return value.response;
  if (typeof value.output_text === "string") return value.output_text;
  const choices = value.choices;
  if (Array.isArray(choices) && choices.length > 0 && isRecord(choices[0])) {
    const first = choices[0];
    const message = first.message;
    if (isRecord(message) && typeof message.content === "string") return message.content;
    if (typeof first.text === "string") return first.text;
  }
  return null;
}

export function parseModelOutput(value: unknown): unknown {
  if (isRecord(value)) {
    if ("schemaVersion" in value) return value;
    if ("appSpec" in value) return value;
    // Workers AI JSON Mode returns structured JSON inside `response`.
    if (isRecord(value.response)) return value.response;
  }
  const text = extractModelText(value);
  if (text === null) throw new Error("EMPTY_MODEL_OUTPUT");
  return parseJsonText(text);
}
