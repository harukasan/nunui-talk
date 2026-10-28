import type { ZodType } from "zod";

export const json = (body: unknown, status = 200) => Response.json(body, { status });
export const error = (status: number, message: string) => json({ error: message }, status);

function mediaType(request: Request): string {
  return (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
}

export async function parseJson<T>(request: Request, schema: ZodType<T>): Promise<T | Response> {
  if (mediaType(request) !== "application/json") {
    return error(415, "content-type must be application/json");
  }
  const parsed = parseJsonText(await request.text(), schema);
  return "error" in parsed ? error(400, parsed.error) : parsed.data;
}

// The JSON in `text` if the schema takes it, or why not.
export function parseJsonText<T>(text: string, schema: ZodType<T>): { data: T } | { error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The schema says what it expected.
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? { data: parsed.data } : { error: parsed.error.message };
}
