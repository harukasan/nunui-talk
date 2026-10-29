import { parseJson } from "../http";
import { SaidRequest } from "../schema";
import { recordSaid, type RouteContext } from "./context";

// POST /v1/said: what the code said with say after its last listen, sent when
// the code has ended, for the dashboard.
export async function said(c: RouteContext): Promise<Response> {
  const body = await parseJson(c.request, SaidRequest);
  if (body instanceof Response) return body;
  recordSaid(c, body.said);
  return new Response(null, { status: 204 });
}
