import page from "../views/page.html";
import { dashboardStore } from "../models/conversation/store";
import { json } from "../http";
import { DashboardController } from "./controller";

const PAGE_EVENTS = 30;

// The conversation page, which shows what the nuis hear and say.
export class ConversationController extends DashboardController {
  index(): Response {
    return this.html(page);
  }

  // Each new event over a WebSocket, after the recent ones.
  live(): Promise<Response> {
    return dashboardStore(this.env).fetch(this.request);
  }

  // Older events, before the id in ?before=.
  async events(): Promise<Response> {
    return json({ events: await dashboardStore(this.env).list(this.before(), PAGE_EVENTS) });
  }

  // Empties the pages, and keeps the events.
  async clear(): Promise<Response> {
    this.requirePage("clear");
    await dashboardStore(this.env).clear();
    return new Response(null, { status: 204 });
  }
}
