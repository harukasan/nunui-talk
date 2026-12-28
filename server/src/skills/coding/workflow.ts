import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import OpenAI from "openai";
import type { ReasoningEffort } from "../../llm/generator";
import { checkSyntax } from "../../llm/syntax";
import { runInSimulator } from "../../sim/simulator";
import type { SkillCodingDeps } from "./agent";
import { endSkillCodingJob, skillCodingJobStep, limitsOf } from "./job";
import { openAISkillCoding } from "./openai";
import { fetchPage } from "./page";
import { SkillCodingJob } from "./states";

// Runs a job that makes a skill (binding SKILL_CODING_JOB_WORKFLOW), one turn of the LLM in each
// step, so that a failed turn runs again without the turns before it. What a
// step does is in job.ts, which the tests run without Workflows.

export type SkillCodingJobParams = { skillCodingJobId: string };

// A turn waits for the LLM, and may run the simulator and fetch pages: some
// minutes at most. Errors of OpenAI and the network are tried again.
const TURN: WorkflowStepConfig = {
  retries: { limit: 2, delay: "30 seconds", backoff: "exponential" },
  timeout: "10 minutes",
};

export function skillCodingDeps(env: Env): SkillCodingDeps {
  const model = env.SKILL_CODING_MODEL || env.LLM_MODEL;
  return {
    db: env.DB,
    model: openAISkillCoding(
      new OpenAI({ apiKey: env.OPENAI_API_KEY }),
      model,
      (env.SKILL_CODING_REASONING || undefined) as ReasoningEffort | undefined,
    ),
    checkSyntax,
    simulate: (source, scenario) => runInSimulator(env, source, scenario),
    fetchPage: (url) => fetchPage(url),
  };
}

export class SkillCodingJobWorkflow extends WorkflowEntrypoint<Env, SkillCodingJobParams> {
  async run(event: Readonly<WorkflowEvent<SkillCodingJobParams>>, step: WorkflowStep): Promise<void> {
    const { skillCodingJobId } = event.payload;
    try {
      // A step that runs again gets the same job; null when it ended or was
      // stopped before.
      const job = await step.do("begin", async () => {
        const job = new SkillCodingJob(this.env.DB, skillCodingJobId);
        await job.begin();
        return job.running();
      });
      if (!job) return;
      const deps = skillCodingDeps(this.env);
      const limits = limitsOf(this.env);
      for (let n = 1; ; n++) {
        if ((await step.do(`turn-${n}`, TURN, () => skillCodingJobStep(job, n, deps, limits))) === "ended") return;
      }
    } catch (e) {
      // The job must not stay running, which keeps the nui from another one.
      const error = e instanceof Error ? e.message : String(e);
      await step.do("fail", () => endSkillCodingJob(this.env.DB, skillCodingJobId, { kind: "error", error: error.slice(0, 500) }));
      throw e;
    }
  }
}
