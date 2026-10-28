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
  const parsed = schema.safeParse(await request.json().catch(() => undefined));
  return parsed.success ? parsed.data : error(400, parsed.error.message);
}
