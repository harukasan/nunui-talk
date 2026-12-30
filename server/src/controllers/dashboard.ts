import admin from "../views/admin.html";
import page from "../views/page.html";
import { dashboardStore as store } from "../models/conversation/store";
import { error, json } from "../http";
import { SKILL_ROUTES } from "./skills";
import { SPEAKER_IDENTIFICATION_ROUTES } from "./speaker-identification";
import { skillCodingSummary } from "../models/skill-coding-job/summary";
import { costOf } from "../usage";

// The pages and data of the dashboard, behind Cloudflare Access.
export type DashboardRoute = (request: Request, env: Env) => Promise<Response> | Response;

const PAGE_EVENTS = 30;
const ADMIN_EVENTS = 100;

const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });

export const DASHBOARD_ROUTES: Record<string, DashboardRoute> = {
  "GET /": () => new Response(null, { status: 302, headers: { location: "/dashboard" } }),
  "GET /dashboard": () => html(page),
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
  // Every event, also the cleared ones, and how long each kind took.
  "GET /dashboard/admin": () => html(admin),
  // ?before= an id, ?route= such as "GET /v1/live", and ?q= a text in the event.
  "GET /dashboard/admin/events": async (request, env) => {
    const params = new URL(request.url).searchParams;
    const before = params.get("before");
    if (before !== null && !/^\d+$/.test(before)) return error(400, "before must be an event id");
    const events = await store(env).history(
      before === null ? null : Number(before),
      ADMIN_EVENTS,
      params.get("route") || null,
      params.get("q") || null,
    );
    return json({ events });
  },
  // With the cost in USD of what each route used of each model.
  "GET /dashboard/admin/stats": async (_request, env) => {
    const stats = await store(env).stats();
    return json({ ...stats, usage: stats.usage.map((u) => ({ ...u, cost: costOf(u) })) });
  },
  // How the coding jobs went, by the prompt that they had, and the newest ones.
  "GET /dashboard/admin/skill-coding": async (_request, env) => json(await skillCodingSummary(env.DB)),
  // Deletes every event, for when the exhibition is over. Only the admin page
  // sends the header.
  "POST /dashboard/admin/delete": async (request, env) => {
    if (request.headers.get("x-nui-dashboard") !== "delete") return error(400, "x-nui-dashboard: delete is required");
    await store(env).deleteAll();
    return new Response(null, { status: 204 });
  },
  ...SKILL_ROUTES,
  ...SPEAKER_IDENTIFICATION_ROUTES,
};
