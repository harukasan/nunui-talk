import admin from "../views/admin.html";
import { dashboardStore } from "../models/conversation/store";
import { json } from "../http";
import { skillCodingSummary } from "../models/skill-coding-job/summary";
import { costOf } from "../usage";
import { DashboardController } from "./controller";

const ADMIN_EVENTS = 100;

// The admin page: every event, also the cleared ones, and how long each kind took.
export class AdminController extends DashboardController {
  index(): Response {
    return this.html(admin);
  }

  // ?before= an id, ?route= such as "GET /v1/live", and ?q= a text in the event.
  async events(): Promise<Response> {
    const events = await dashboardStore(this.env).history(this.before(), ADMIN_EVENTS, this.query("route") || null, this.query("q") || null);
    return json({ events });
  }

  // With the cost in USD of what each route used of each model.
  async stats(): Promise<Response> {
    const stats = await dashboardStore(this.env).stats();
    return json({ ...stats, usage: stats.usage.map((u) => ({ ...u, cost: costOf(u) })) });
  }

  // How the coding jobs went, by the prompt that they had, and the newest ones.
  async skillCoding(): Promise<Response> {
    return json(await skillCodingSummary(this.env.DB));
  }

  // Deletes every event, for when the exhibition is over.
  async deleteEvents(): Promise<Response> {
    this.requirePage("delete");
    await dashboardStore(this.env).deleteAll();
    return new Response(null, { status: 204 });
  }
}
