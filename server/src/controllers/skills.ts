import { z } from "zod";
import skillsPage from "../views/skills.html";
import { markdownHtml, reasonsHtml } from "../views/markdown";
import { dashboardStore } from "../models/conversation/store";
import { json } from "../http";
import { runInSimulator } from "../clients/simulator/simulator";
import { MAX_SKILL_CODE, MAX_SKILL_SOURCE, SkillSource } from "../models/skills/source";
import { argsReadProblem, SkillArg, skillArgsProblem } from "../models/skills/args";
import { bareCode } from "../models/skills/calls";
import { SkillCode } from "../models/skills/code";
import { NuiSkills } from "../models/skills/nui-skills";
import { Skill } from "../models/skills/skill";
import { SKILL_STATES, skillSummaryProblem } from "../models/skills/values";
import { DashboardController } from "./controller";

// The skills page of the dashboard: the skills of each nui, added and changed
// by hand until the builder (a later stage) writes them.

// The most seconds a skill may say it runs.
export const MAX_SKILL_SECONDS = 3600;

// The LLM calls a skill by its name, so the name is one word without spaces.
const SkillName = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[^\s]+$/, "the name has no spaces")
  // A code runs the skill as Skill.run("名前"), which the server reads.
  .regex(/^[^"'\\#]+$/, "the name has no quotes, backslashes or #");

const SaveSkill = z.object({
  // "" for a nui without a client certificate.
  deviceId: z.string().max(200),
  name: SkillName,
  summary: z
    .string()
    .trim()
    .refine((summary) => skillSummaryProblem(summary) === null),
  source: z.string().min(1),
  args: z
    .array(SkillArg)
    .superRefine((args, context) => {
      const problem = skillArgsProblem(args);
      if (problem) context.addIssue({ code: "custom", message: problem });
    })
    .default([]),
  seconds: z.number().int().min(1).max(MAX_SKILL_SECONDS),
  note: z.string().trim().max(500).optional(),
});

// The most bytes of the scenario of a try, as JSON.
export const MAX_SCENARIO = 16 * 1024;

const TrySkill = z.object({
  source: z.string().min(1),
  // What the inputs of the device API answer (src/clients/simulator/simulate.ts).
  scenario: z.record(z.string(), z.unknown()).default({}),
});

const SetState = z.object({ id: z.number().int(), state: z.enum(SKILL_STATES) });
const Rollback = z.object({ id: z.number().int(), number: z.number().int().min(1) });
const SkillId = z.object({ id: z.number().int() });

export class SkillsController extends DashboardController {
  index(): Response {
    return this.html(skillsPage);
  }

  // Every skill with its active version, also the deleted ones, and the nuis that sent events.
  async list(): Promise<Response> {
    const [skills, devices] = await Promise.all([Skill.all(this.env.DB), dashboardStore(this.env).devices()]);
    return json({ skills, devices: devices.map((d) => ({ deviceId: d.deviceId ?? "", last: d.last })) });
  }

  // The versions of a skill in ?id=, newest first, with the notes and the
  // reasons of the AI reviews also as HTML, and how they went on the nui.
  async versions(): Promise<Response> {
    const id = this.query("id");
    if (id === null || !/^\d+$/.test(id)) return this.fail(400, "id must be a skill id");
    const skill = await Skill.find(this.env.DB, Number(id));
    const [versions, runs] = skill ? await Promise.all([skill.versions(), skill.runs()]) : [[], []];
    return json({
      runs,
      versions: versions.map((v) => ({
        ...v,
        noteHtml: v.note === null ? "" : markdownHtml(v.note),
        reasonsHtml: v.review === null ? "" : reasonsHtml(JSON.parse(v.review)),
      })),
    });
  }

  // The version of the skill ?name= of the nui ?device= ("" without a client
  // certificate) whose compiled code has the id ?code=, for the conversation page.
  async version(): Promise<Response> {
    const code = this.query("code") ?? "";
    const version = await new NuiSkills(this.env.DB, this.query("device")).versionOfCode(this.query("name") ?? "", code);
    if (!version) return this.fail(404, "no such skill or version");
    return json({ number: version.number, summary: version.summary, source: version.source });
  }

  // Adds a version, which becomes the active one, and keeps it compiled. Code
  // that does not compile, or that the chip cannot say, is not kept.
  async save(): Promise<Response> {
    this.requirePage("skills");
    const body = await this.body(SaveSkill);
    const unread = argsReadProblem(bareCode(body.source), body.args);
    if (unread) return this.fail(422, unread);
    // The say strings are rewritten for the chip, as in the code the LLM writes.
    const checked = await SkillSource.create(body.source);
    if (!(checked instanceof SkillSource)) {
      return checked.kind === "too_large"
        ? this.fail(413, `the source is over ${MAX_SKILL_SOURCE} bytes as it is saved (${checked.bytes} bytes)`)
        : this.fail(422, `the chip cannot read these say strings:\n${checked.problems.join("\n")}`);
    }
    const source = checked.text;
    const code = await SkillCode.compile(source);
    if ("error" in code) return this.fail(422, code.error);
    if (code.bytes.length > MAX_SKILL_CODE) {
      return this.fail(413, `the compiled code is over ${MAX_SKILL_CODE} bytes`);
    }
    const { deviceId, ...skill } = body;
    return json({ skill: await new NuiSkills(this.env.DB, deviceId).save({ ...skill, source, code }) });
  }

  // Runs a source in the simulator, saved or not, and returns its event log.
  async tryOut(): Promise<Response> {
    this.requirePage("skills");
    const body = await this.body(TrySkill);
    if (new TextEncoder().encode(body.source).length > MAX_SKILL_SOURCE) {
      return this.fail(413, `the source is over ${MAX_SKILL_SOURCE} bytes`);
    }
    if (new TextEncoder().encode(JSON.stringify(body.scenario)).length > MAX_SCENARIO) {
      return this.fail(413, `the scenario is over ${MAX_SCENARIO} bytes`);
    }
    return json({ result: await runInSimulator(this.env, body.source, body.scenario) });
  }

  async changeState(): Promise<Response> {
    this.requirePage("skills");
    const body = await this.body(SetState);
    const skill = await (await Skill.find(this.env.DB, body.id))?.setState(body.state);
    return json({ skill: this.found(skill, "no such skill") });
  }

  // Makes an earlier version the active one again.
  async rollback(): Promise<Response> {
    this.requirePage("skills");
    const body = await this.body(Rollback);
    const skill = await (await Skill.find(this.env.DB, body.id))?.rollback(body.number);
    return json({ skill: this.found(skill, "no such skill or version") });
  }

  // Deletes a skill, which can be restored.
  async delete(): Promise<Response> {
    this.requirePage("skills");
    const body = await this.body(SkillId);
    const result = await (await Skill.find(this.env.DB, body.id))?.delete();
    if (result === "busy") return this.fail(409, "このわざをつくりなおしているので、消せません。消すには、先にコーディングジョブを止めてください。");
    return result === "deleted" ? json({ deleted: true }) : this.fail(404, "no such skill");
  }

  async restore(): Promise<Response> {
    this.requirePage("skills");
    const body = await this.body(SkillId);
    const skill = await (await Skill.find(this.env.DB, body.id))?.restore();
    return json({ skill: this.found(skill, "no such deleted skill") });
  }
}
