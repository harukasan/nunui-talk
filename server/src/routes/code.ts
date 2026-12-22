import { error } from "../http";
import { CodeId } from "../schema";
import type { RouteContext } from "./context";

// GET /v1/code?id=: the compiled code (mrb) of one of the nui's skills, by the
// id that a reply gives. The "code.get" call of ぬいRPC gives the same.
export async function code(c: RouteContext): Promise<Response> {
  const id = CodeId.safeParse(new URL(c.request.url).searchParams.get("id"));
  if (!id.success) return error(400, "id must be the id of a code");
  const found = await c.deps.skills.code(c.deviceId, id.data);
  if (!found) return error(404, "no such code");
  return new Response(found.bytes, {
    headers: { "content-type": "application/octet-stream", "x-nui-picoruby": found.picoruby },
  });
}
