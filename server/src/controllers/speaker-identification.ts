import { z } from "zod";
import page from "../views/speaker-identification.html";
import { error, json, parseJson } from "../http";
import { dashboardStore } from "../models/conversation/store";
import { People } from "../models/speaker-identification/people";
import { Registrations } from "../models/speaker-identification/registrations";
import type { DashboardRoute } from "./dashboard";

// The page of the dashboard that registers voices: a person's name is entered
// there, and then the person repeats what the nui says (register-voice.ts).

// "" for a nui without a client certificate.
const NuiId = z.string().max(200);
const Register = z.object({ nuiId: NuiId, name: z.string().trim().min(1).max(20) });
const AddVoices = z.object({ nuiId: NuiId, personId: z.number().int() });
const Stop = z.object({ nuiId: NuiId });
const DeletePerson = z.object({ personId: z.number().int() });

// Only the page sends the header, which a form or a link on another site cannot.
const fromPage = (request: Request) => request.headers.get("x-nui-dashboard") === "speaker-identification";
const NOT_FROM_PAGE = "x-nui-dashboard: speaker-identification is required";

export const SPEAKER_IDENTIFICATION_ROUTES: Record<string, DashboardRoute> = {
  "GET /dashboard/speaker-identification": () => new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }),
  "GET /dashboard/speaker-identification/people": async (_request, env) => {
    // In this order: a registration that ends in between is in the people.
    const registrations = await new Registrations(env.DB).all();
    return json({ registrations, people: await new People(env.DB).all() });
  },
  // The nuis that sent events, the last one first.
  "GET /dashboard/speaker-identification/nuis": async (_request, env) => {
    const devices = await dashboardStore(env).devices();
    return json({ nuis: devices.map((d) => ({ nuiId: d.deviceId ?? "", last: d.last })) });
  },
  // Adds a person, and starts to register the voice at the nui.
  "POST /dashboard/speaker-identification/register": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, Register);
    if (body instanceof Response) return body;
    const personId = await new People(env.DB).add(body.name);
    if (personId === null) return error(409, "この名前は、もう登録されています。声を足すときは、下の一覧の「声を足す」を押してください。");
    await new Registrations(env.DB).start(body.nuiId, personId);
    return json({ personId });
  },
  // Registers more of the voice of a person who is there.
  "POST /dashboard/speaker-identification/add-voices": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, AddVoices);
    if (body instanceof Response) return body;
    if (!(await new Registrations(env.DB).start(body.nuiId, body.personId))) return error(404, "no such person");
    return json({ personId: body.personId });
  },
  // Ends the registration at the nui, and keeps the voices so far.
  "POST /dashboard/speaker-identification/stop": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, Stop);
    if (body instanceof Response) return body;
    await new Registrations(env.DB).stop(body.nuiId);
    return json({ stopped: true });
  },
  // Deletes a person and the voice for good.
  "POST /dashboard/speaker-identification/delete": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, DeletePerson);
    if (body instanceof Response) return body;
    if (!(await new People(env.DB).delete(body.personId))) return error(404, "no such person");
    return json({ deleted: true });
  },
};
