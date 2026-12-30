import { z } from "zod";
import skillsPage from "../views/skills.html";
import { markdownHtml, reasonsHtml } from "../views/markdown";
import { dashboardStore } from "../models/conversation/store";
import { error, json, parseJson } from "../http";
import { runInSimulator } from "../clients/simulator/simulator";
import { MAX_SKILL_CODE, MAX_SKILL_SOURCE, SkillSource } from "../models/skills/source";
import { argsReadProblem, SkillArg, skillArgsProblem } from "../models/skills/args";
import { bareCode } from "../models/skills/calls";
import { SkillCode } from "../models/skills/code";
import { NuiSkills } from "../models/skills/nui-skills";
import { Skill } from "../models/skills/skill";
import { SKILL_STATES, skillSummaryProblem } from "../models/skills/values";
import { skillCodingJobDetail } from "../models/skill-coding-job/dashboard";
import { SkillCodingJob } from "../models/skill-coding-job/job";
import { skillCodingJobProgress } from "../models/skill-coding-job/progress";
import { promptText } from "../models/skill-coding-job/traces";
import type { DashboardRoute } from "./dashboard";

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

// The most coding jobs that the list shows.
const MAX_SKILL_CODING_JOBS = 50;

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
const StopSkillCodingJob = z.object({ id: z.string().min(1).max(100) });

const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });

// Only the page sends the header, which a form or a link on another site cannot.
const fromPage = (request: Request) => request.headers.get("x-nui-dashboard") === "skills";
const NOT_FROM_PAGE = "x-nui-dashboard: skills is required";

export const SKILL_ROUTES: Record<string, DashboardRoute> = {
  "GET /dashboard/skills": () => html(skillsPage),
  // Every skill with its active version, also the deleted ones, and the nuis that sent events.
  "GET /dashboard/skills/list": async (_request, env) => {
    const [skills, devices] = await Promise.all([Skill.all(env.DB), dashboardStore(env).devices()]);
    return json({ skills, devices: devices.map((d) => ({ deviceId: d.deviceId ?? "", last: d.last })) });
  },
  // The versions of a skill in ?id=, newest first, with the notes and the
  // reasons of the AI reviews also as HTML, and how they went on the nui.
  "GET /dashboard/skills/versions": async (request, env) => {
    const id = new URL(request.url).searchParams.get("id");
    if (id === null || !/^\d+$/.test(id)) return error(400, "id must be a skill id");
    const skill = await Skill.find(env.DB, Number(id));
    const [versions, runs] = skill ? await Promise.all([skill.versions(), skill.runs()]) : [[], []];
    return json({
      runs,
      versions: versions.map((v) => ({
        ...v,
        noteHtml: v.note === null ? "" : markdownHtml(v.note),
        reasonsHtml: v.review === null ? "" : reasonsHtml(JSON.parse(v.review)),
      })),
    });
  },
  // The version of the skill ?name= of the nui ?device= ("" without a client
  // certificate) whose compiled code has the id ?code=, for the conversation page.
  "GET /dashboard/skills/version": async (request, env) => {
    const params = new URL(request.url).searchParams;
    const code = params.get("code") ?? "";
    const version = await new NuiSkills(env.DB, params.get("device")).versionOfCode(params.get("name") ?? "", code);
    if (!version) return error(404, "no such skill or version");
    return json({ number: version.number, summary: version.summary, source: version.source });
  },
  // Adds a version, which becomes the active one, and keeps it compiled. Code
  // that does not compile, or that the chip cannot say, is not kept.
  "POST /dashboard/skills/save": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, SaveSkill);
    if (body instanceof Response) return body;
    const unread = argsReadProblem(bareCode(body.source), body.args);
    if (unread) return error(422, unread);
    // The say strings are rewritten for the chip, as in the code the LLM writes.
    const checked = await SkillSource.create(body.source);
    if (!(checked instanceof SkillSource)) {
      return checked.kind === "too_large"
        ? error(413, `the source is over ${MAX_SKILL_SOURCE} bytes as it is saved (${checked.bytes} bytes)`)
        : error(422, `the chip cannot read these say strings:\n${checked.problems.join("\n")}`);
    }
    const source = checked.text;
    const code = await SkillCode.compile(source);
    if ("error" in code) return error(422, code.error);
    if (code.bytes.length > MAX_SKILL_CODE) {
      return error(413, `the compiled code is over ${MAX_SKILL_CODE} bytes`);
    }
    const { deviceId, ...skill } = body;
    return json({ skill: await new NuiSkills(env.DB, deviceId).save({ ...skill, source, code }) });
  },
  // Runs a source in the simulator, saved or not, and returns its event log.
  "POST /dashboard/skills/try": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, TrySkill);
    if (body instanceof Response) return body;
    if (new TextEncoder().encode(body.source).length > MAX_SKILL_SOURCE) {
      return error(413, `the source is over ${MAX_SKILL_SOURCE} bytes`);
    }
    if (new TextEncoder().encode(JSON.stringify(body.scenario)).length > MAX_SCENARIO) {
      return error(413, `the scenario is over ${MAX_SCENARIO} bytes`);
    }
    return json({ result: await runInSimulator(env, body.source, body.scenario) });
  },
  "POST /dashboard/skills/state": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, SetState);
    if (body instanceof Response) return body;
    const skill = await (await Skill.find(env.DB, body.id))?.setState(body.state);
    return skill ? json({ skill }) : error(404, "no such skill");
  },
  // Makes an earlier version the active one again.
  "POST /dashboard/skills/rollback": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, Rollback);
    if (body instanceof Response) return body;
    const skill = await (await Skill.find(env.DB, body.id))?.rollback(body.number);
    return skill ? json({ skill }) : error(404, "no such skill or version");
  },
  // Deletes a skill, which can be restored.
  "POST /dashboard/skills/delete": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, SkillId);
    if (body instanceof Response) return body;
    const result = await (await Skill.find(env.DB, body.id))?.delete();
    if (result === "busy") return error(409, "このわざをつくりなおしているので、消せません。消すには、先にコーディングジョブを止めてください。");
    return result === "deleted" ? json({ deleted: true }) : error(404, "no such skill");
  },
  "POST /dashboard/skills/restore": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, SkillId);
    if (body instanceof Response) return body;
    const skill = await (await Skill.find(env.DB, body.id))?.restore();
    return skill ? json({ skill }) : error(404, "no such deleted skill");
  },
  // The coding jobs, newest first, or with ?id= the turns, reviews and files
  // of that coding job.
  "GET /dashboard/skills/coding-jobs": async (request, env) => {
    const id = new URL(request.url).searchParams.get("id");
    if (id === null) {
      const jobs = await SkillCodingJob.newest(env.DB, MAX_SKILL_CODING_JOBS);
      return json({ skillCodingJobs: jobs.map((job) => ({ ...job, requestHtml: markdownHtml(job.request) })) });
    }
    if (!id) return error(400, "id must be a coding job id");
    const detail = await skillCodingJobDetail(env.DB, id);
    if (!detail) return error(404, "no such coding job");
    return json({
      ...detail,
      reviews: detail.reviews.map((r) => ({ ...r, reasonsHtml: reasonsHtml(r.review) })),
      traces: detail.traces.map((t) => ({ ...t, thinkingHtml: t.thinking === null ? "" : markdownHtml(t.thinking) })),
    });
  },
  // What the LLM was told in the turn (?role=agent) or the review
  // (?role=reviewer) ?n= of the coding job ?id=, as text, while it is kept.
  "GET /dashboard/skills/coding-jobs/prompt": async (request, env) => {
    const params = new URL(request.url).searchParams;
    const role = params.get("role");
    const n = params.get("n") ?? "";
    if ((role !== "agent" && role !== "reviewer") || !/^\d{1,6}$/.test(n)) return error(400, "role must be agent or reviewer, and n a number");
    const text = await promptText(env.DB, params.get("id") ?? "", role, Number(n));
    if (text === null) return error(404, "no such prompt, or it is no longer kept");
    return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
  },
  // How the coding job in ?id= goes on, for the conversation page.
  "GET /dashboard/skills/coding-jobs/progress": async (request, env) => {
    const progress = await skillCodingJobProgress(env.DB, new URL(request.url).searchParams.get("id") ?? "");
    return progress ? json(progress) : error(404, "no such coding job");
  },
  // Stops a coding job that is not over. Its Workflow is not terminated: a
  // step that runs finds the job stopped before it starts a tool, a
  // simulation or a request to an LLM, and the Workflow ends by itself. So a
  // step that asked an LLM before the stop still keeps what it cost.
  "POST /dashboard/skills/coding-jobs/stop": async (request, env) => {
    if (!fromPage(request)) return error(400, NOT_FROM_PAGE);
    const body = await parseJson(request, StopSkillCodingJob);
    if (body instanceof Response) return body;
    if (!(await new SkillCodingJob(env.DB, body.id).stop())) return error(409, "the coding job is over, or there is no such coding job");
    return json({ stopped: true });
  },
};
