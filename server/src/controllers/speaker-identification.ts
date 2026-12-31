import { z } from "zod";
import page from "../views/speaker-identification.html";
import { json } from "../http";
import { dashboardStore } from "../models/conversation/store";
import { People } from "../models/speaker-identification/people";
import { Registrations } from "../models/speaker-identification/registrations";
import { DashboardController } from "./controller";

// The page of the dashboard that registers voices: a person's name is entered
// there, and then the person repeats what the nui says (register-voice.ts).

// "" for a nui without a client certificate.
const NuiId = z.string().max(200);
const Register = z.object({ nuiId: NuiId, name: z.string().trim().min(1).max(20) });
const AddVoices = z.object({ nuiId: NuiId, personId: z.number().int() });
const Stop = z.object({ nuiId: NuiId });
// null when nobody is the owner any more.
const Owner = z.object({ personId: z.number().int().nullable() });
const DeletePerson = z.object({ personId: z.number().int() });

// How many of the last talks the page shows the scores of.
const TALKS = 30;

// What the page says in the header x-nui-dashboard.
const PAGE = "speaker-identification";

export class SpeakerIdentificationController extends DashboardController {
  index(): Response {
    return this.html(page);
  }

  async people(): Promise<Response> {
    return json(await this.registrations.withPeople());
  }

  // The nuis that sent events, the last one first.
  async nuis(): Promise<Response> {
    const devices = await dashboardStore(this.env).devices();
    return json({ nuis: devices.map((d) => ({ nuiId: d.deviceId ?? "", last: d.last })) });
  }

  // The last talks, and how like each person who talked was.
  async talks(): Promise<Response> {
    const events = await dashboardStore(this.env).comparedTalks(TALKS);
    return json({
      talks: events.map((e) => ({ id: e.id, at: e.at, nuiId: e.deviceId ?? "", transcript: e.transcript, scores: e.voiceScores, fromOwner: e.fromOwner ?? false })),
    });
  }

  // Adds a person, and starts to register the voice at the nui.
  async register(): Promise<Response> {
    this.requirePage(PAGE);
    const { nuiId, name } = await this.body(Register);
    const personId = await new People(this.env.DB).add(name);
    if (personId === null) this.fail(409, "この名前は、もう登録されています。声を足すときは、下の一覧の「声を足す」を押してください。");
    await this.registrations.start(nuiId, personId);
    return json({ personId });
  }

  // Registers more of the voice of a person who is there.
  async addVoices(): Promise<Response> {
    this.requirePage(PAGE);
    const { nuiId, personId } = await this.body(AddVoices);
    if (!(await this.registrations.start(nuiId, personId))) this.fail(404, "no such person");
    return json({ personId });
  }

  // Ends the registration at the nui, and keeps the voices so far.
  async stop(): Promise<Response> {
    this.requirePage(PAGE);
    const { nuiId } = await this.body(Stop);
    await this.registrations.stop(nuiId);
    return json({ stopped: true });
  }

  // Whom the nuis call マスター.
  async setOwner(): Promise<Response> {
    this.requirePage(PAGE);
    const { personId } = await this.body(Owner);
    if (!(await new People(this.env.DB).setOwner(personId))) this.fail(404, "no such person");
    return json({ personId });
  }

  // Deletes a person and the voice for good.
  async delete(): Promise<Response> {
    this.requirePage(PAGE);
    const { personId } = await this.body(DeletePerson);
    if (!(await new People(this.env.DB).delete(personId))) this.fail(404, "no such person");
    return json({ deleted: true });
  }

  private get registrations(): Registrations {
    return new Registrations(this.env.DB);
  }
}
