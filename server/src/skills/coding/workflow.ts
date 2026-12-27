import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import OpenAI from "openai";
import type { ReasoningEffort } from "../../llm/generator";
import { checkSyntax } from "../../llm/syntax";
import { runInSimulator } from "../../sim/simulator";
import type { SkillCodingDeps } from "./agent";
import { beginJob, endJob, jobStep, limitsOf } from "./job";
import { openAIBuilder } from "./openai";
import { fetchPage } from "./page";

// Runs a job that makes a skill (binding BUILDER), one turn of the LLM in each
// step, so that a failed turn runs again without the turns before it. What a
// step does is in job.ts, which the tests run without Workflows.

export type BuildParams = { skillCodingJobId: string };

// A turn waits for the LLM, and may run the simulator and fetch pages: some
// minutes at most. Errors of OpenAI and the network are tried again.
const TURN: WorkflowStepConfig = {
  retries: { limit: 2, delay: "30 seconds", backoff: "exponential" },
  timeout: "10 minutes",
};

export function builderDeps(env: Env): SkillCodingDeps {
  const model = env.BUILD_MODEL || env.LLM_MODEL;
  return {
    db: env.DB,
    model: openAIBuilder(
      new OpenAI({ apiKey: env.OPENAI_API_KEY }),
      model,
      (env.BUILD_REASONING || undefined) as ReasoningEffort | undefined,
    ),
    checkSyntax,
    simulate: (source, scenario) => runInSimulator(env, source, scenario),
    fetchPage: (url) => fetchPage(url),
  };
}

export class SkillBuildWorkflow extends WorkflowEntrypoint<Env, BuildParams> {
  async run(event: Readonly<WorkflowEvent<BuildParams>>, step: WorkflowStep): Promise<void> {
    const { skillCodingJobId } = event.payload;
    const job = await step.do("begin", () => beginJob(this.env.DB, skillCodingJobId));
    if (!job) return;
    try {
      const deps = builderDeps(this.env);
      const limits = limitsOf(this.env);
      for (let n = 1; ; n++) {
        if ((await step.do(`turn-${n}`, TURN, () => jobStep(job, n, deps, limits))) === "ended") return;
      }
    } catch (e) {
      // The job must not stay running, which keeps the nui from another one.
      const error = e instanceof Error ? e.message : String(e);
      await step.do("fail", () => endJob(this.env.DB, skillCodingJobId, { kind: "error", error: error.slice(0, 500) }));
      throw e;
    }
  }
}
