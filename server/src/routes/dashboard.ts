import page from "../dashboard/page.html";
import { dashboardStore as store } from "../dashboard/store";
import { error, json } from "../http";

// The pages and data of the dashboard, behind Cloudflare Access.
export type DashboardRoute = (request: Request, env: Env) => Promise<Response> | Response;

const PAGE_EVENTS = 30;

export const DASHBOARD_ROUTES: Record<string, DashboardRoute> = {
  "GET /": () => new Response(null, { status: 302, headers: { location: "/dashboard" } }),
  "GET /dashboard": () => new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }),
  // Each new event, after the recent ones.
  "GET /dashboard/ws": (request, env) => store(env).fetch(request),
  // Older events, before the id in ?before=.
  "GET /dashboard/events": async (request, env) => {
    const before = new URL(request.url).searchParams.get("before");
    if (before !== null && !/^\d+$/.test(before)) return error(400, "before must be an event id");
    return json({ events: await store(env).list(before === null ? null : Number(before), PAGE_EVENTS) });
  },
  // Empties the pages, and keeps the events. Only the page sends the header,
  // which a form or a link on another site cannot.
  "POST /dashboard/clear": async (request, env) => {
    if (request.headers.get("x-nui-dashboard") !== "clear") return error(400, "x-nui-dashboard: clear is required");
    await store(env).clear();
    return new Response(null, { status: 204 });
  },
};
