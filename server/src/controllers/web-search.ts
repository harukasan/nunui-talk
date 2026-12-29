import { dashboardStore } from "../models/conversation/store";
import type { Found } from "../clients/openai/web-search";
import type { WebSearchRequest, WebSearchResponse } from "../schema";
import { record, type RouteContext } from "./context";

// What the code on the device looks up on the web while it runs, such as a
// new quiz each time: the "web_search" call of ぬいRPC. A search that fails is
// recorded and finds nothing, so that the code can say so.
export async function webSearchReply(c: RouteContext, body: WebSearchRequest): Promise<WebSearchResponse> {
  const { question } = body;
  if (c.env.WEB_SEARCH !== "true") return { items: null };
  const seen = body.no_repeat ? await foundBefore(c, question) : [];
  let items: Found[] | null = null;
  let error: string | undefined;
  try {
    items = await c.deps.webSearch(body, seen);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  console.log({ route: c.route, rpc: c.rpc, deviceId: c.deviceId, question, seen: seen.length, items, error });
  record(c, { transcript: question, ...(items ? { found: items } : {}), ...(error ? { error } : {}) });
  return { items };
}

// What the same question found before on this nui. Without the record, the
// code still gets what is found now.
async function foundBefore(c: RouteContext, question: string): Promise<Found[]> {
  try {
    return await dashboardStore(c.env).foundBefore(c.deviceId, question);
  } catch (e) {
    console.warn({ route: c.route, foundBefore: e instanceof Error ? e.message : String(e) });
    return [];
  }
}
