import { z } from "zod";
import { markdownHtml, reasonsHtml } from "../views/markdown";
import { shownSkillCodingJob } from "../views/skill-coding-job";
import { json } from "../http";
import { skillCodingJobDetail } from "../models/skill-coding-job/dashboard";
import { SkillCodingJob } from "../models/skill-coding-job/job";
import { skillCodingJobProgress } from "../models/skill-coding-job/progress";
import { promptText } from "../models/skill-coding-job/traces";
import { DashboardController } from "./controller";

// The most coding jobs that the list shows.
const MAX_SKILL_CODING_JOBS = 50;

const StopSkillCodingJob = z.object({ id: z.string().min(1).max(100) });

// The coding jobs that make the skills, for the skills page and the
// conversation page.
export class SkillCodingJobsController extends DashboardController {
  // The coding jobs, newest first, or with ?id= the turns, reviews and files
  // of that coding job.
  async index(): Promise<Response> {
    const id = this.query("id");
    if (id === null) {
      const jobs = await SkillCodingJob.newest(this.env.DB, MAX_SKILL_CODING_JOBS);
      return json({ skillCodingJobs: jobs.map((job) => ({ ...job, requestHtml: markdownHtml(job.request) })) });
    }
    if (!id) return this.fail(400, "id must be a coding job id");
    const detail = await skillCodingJobDetail(this.env.DB, id);
    if (!detail) return this.fail(404, "no such coding job");
    return json({
      ...detail,
      reviews: detail.reviews.map((r) => ({ ...r, reasonsHtml: reasonsHtml(r.review) })),
      traces: detail.traces.map((t) => ({ ...t, thinkingHtml: t.thinking === null ? "" : markdownHtml(t.thinking) })),
    });
  }

  // What the LLM was told in the turn (?role=agent) or the review
  // (?role=reviewer) ?n= of the coding job ?id=, as text, while it is kept.
  async prompt(): Promise<Response> {
    const role = this.query("role");
    const n = this.query("n") ?? "";
    if ((role !== "agent" && role !== "reviewer") || !/^\d{1,6}$/.test(n)) return this.fail(400, "role must be agent or reviewer, and n a number");
    const text = await promptText(this.env.DB, this.query("id") ?? "", role, Number(n));
    if (text === null) return this.fail(404, "no such prompt, or it is no longer kept");
    return new Response(text, { headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" } });
  }

  // How the coding job in ?id= goes on, for the conversation page.
  async progress(): Promise<Response> {
    const progress = await skillCodingJobProgress(this.env.DB, this.query("id") ?? "");
    return progress ? json(shownSkillCodingJob(progress)) : this.fail(404, "no such coding job");
  }

  // Stops a coding job that is not over. Its Workflow is not terminated: a
  // step that runs finds the job stopped before it starts a tool, a
  // simulation or a request to an LLM, and the Workflow ends by itself. So a
  // step that asked an LLM before the stop still keeps what it cost.
  async stop(): Promise<Response> {
    this.requirePage("skills");
    const body = await this.body(StopSkillCodingJob);
    if (!(await new SkillCodingJob(this.env.DB, body.id).stop())) return this.fail(409, "the coding job is over, or there is no such coding job");
    return json({ stopped: true });
  }
}
