import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import OpenAI from "openai";
import type { ReasoningEffort } from "../../clients/openai/generator";
import { checkSyntax } from "../../picoruby/syntax";
import { runInSimulator } from "../../clients/simulator/simulator";
import type { SkillCodingDeps } from "./agent";
import { gitHub } from "../../clients/github";
import { SkillCodingJob } from "../../models/skill-coding-job/job";
import { openAISkillCoding } from "../../clients/openai/skill-coding";
import { fetchPage } from "../../clients/page";
import { ANSWER_TIMEOUT, answerEvent } from "../../models/skill-coding-job/questions";
import { openAISkillReviewer, type SkillReviewDeps, skillReviewerStep, skillReviewSaveStep } from "./review";
import { limitsOf, skillCodingJobAnswerStep, skillCodingJobModelStep, skillCodingJobTurnStep } from "./steps";
import { NuiSkills } from "../../models/skills/nui-skills";

// Runs a job that makes a skill (binding SKILL_CODING_JOB_WORKFLOW), one turn of the
// LLM in two steps: model-<n> asks the LLM, and turn-<n> runs the calls of its
// response and keeps the turn. A failed step runs again without the steps
// before it, so that a turn that failed to be kept does not ask the LLM again.
// After a turn that asked a question, the job waits for the answer (questions.ts).
// What a step does is in steps.ts and review.ts, which the tests run without Workflows.

export type SkillCodingJobParams = { skillCodingJobId: string };

// The LLM answers, and a turn runs the simulator and fetches pages, in some
// minutes at most. Errors of OpenAI, the network and D1 are tried again.
const STEP: WorkflowStepConfig = {
  retries: { limit: 2, delay: "30 seconds", backoff: "exponential" },
  timeout: "10 minutes",
};

// The review reads the request, the code and the simulations: about a minute.
const REVIEW: WorkflowStepConfig = {
  retries: { limit: 2, delay: "30 seconds", backoff: "exponential" },
  timeout: "5 minutes",
};

const effortOf = (text: string) => (text || undefined) as ReasoningEffort | undefined;

// The client does not try a failed request again by itself: it would send one
// for a job that was stopped in the meantime. The step tries again, and looks
// at the state of the job first.
const openAI = (env: Env) => new OpenAI({ apiKey: env.OPENAI_API_KEY, maxRetries: 0 });

export function skillCodingDeps(env: Env): SkillCodingDeps {
  return {
    db: env.DB,
    model: openAISkillCoding(openAI(env), env.SKILL_CODING_MODEL || env.LLM_MODEL, effortOf(env.SKILL_CODING_REASONING)),
    checkSyntax,
    simulate: (source, scenario) => runInSimulator(env, source, scenario),
    fetchPage: (url) => fetchPage(url),
    github: (goingOn) => gitHub(env.GITHUB_TOKEN, goingOn),
  };
}

export function skillReviewDeps(env: Env): SkillReviewDeps {
  return {
    db: env.DB,
    reviewer: openAISkillReviewer(openAI(env), env.SKILL_REVIEW_MODEL || env.LLM_MODEL, effortOf(env.SKILL_REVIEW_REASONING)),
    simulate: (source, scenario) => runInSimulator(env, source, scenario),
    skills: (nuiId) => new NuiSkills(env.DB, nuiId),
    savedState: env.SKILL_CODING_SAVED_STATE === "draft" ? "draft" : "trial",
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
      const review = skillReviewDeps(this.env);
      const limits = limitsOf(this.env);
      let reviews = 0;
      for (let n = 1; ; n++) {
        const asked = await step.do(`model-${n}`, STEP, () => skillCodingJobModelStep(job, n, deps, limits));
        if ("ended" in asked) return;
        const next = await step.do(`turn-${n}`, STEP, () => skillCodingJobTurnStep(job, n, asked.response, deps));
        if (next === "ended") return;
        if (next === "question") {
          // The answer is in D1: the event only ends the wait. Nobody may
          // answer, and then the wait fails.
          await step.waitForEvent(`answer-${n}`, { type: answerEvent(n), timeout: ANSWER_TIMEOUT }).catch(() => {});
          if ((await step.do(`answered-${n}`, STEP, () => skillCodingJobAnswerStep(job, n, deps))) === "ended") return;
        }
        if (next === "review") {
          const k = (reviews += 1);
          const asked = await step.do(`reviewer-${k}`, REVIEW, () => skillReviewerStep(job.id, k, review, limits));
          if ("ended" in asked) return;
          if ((await step.do(`review-${k}`, REVIEW, () => skillReviewSaveStep(job.id, k, asked.asked, review))) === "ended") return;
        }
      }
    } catch (e) {
      // The job must not stay open, which keeps the nui from another one.
      const error = e instanceof Error ? e.message : String(e);
      await step.do("fail", () => new SkillCodingJob(this.env.DB, skillCodingJobId).end({ kind: "error", error: error.slice(0, 500) }, Date.now()));
      throw e;
    }
  }
}
