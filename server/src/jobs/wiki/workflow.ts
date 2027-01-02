import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { nuisWithNews } from "../../models/wiki/records";
import { wikiDeps } from "./deps";
import { writeWiki } from "./pass";

// Writes the Wiki of every nui each night (binding WIKI_WORKFLOW), one pass of the
// LLM in each step. A pass that failed kept nothing, so it runs again from the
// same records.

// A pass is many turns of the LLM.
const PASS: WorkflowStepConfig = {
  retries: { limit: 1, delay: "1 minute" },
  timeout: "20 minutes",
};

export class WikiWorkflow extends WorkflowEntrypoint<Env> {
  async run(_: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep): Promise<void> {
    const nuis = await step.do("nuis", () => nuisWithNews(this.env.DB));
    for (const [i, nui] of nuis.entries()) {
      try {
        const result = await writeWiki(nui, Number(this.env.WIKI_MAX_USD), {
          ...wikiDeps(this.env),
          step: (name, run) => step.do(`${i + 1}-${name}`, PASS, run as never) as never,
        });
        console.log({ wiki: result });
      } catch (e) {
        // The Wiki of the next nui does not wait for this one.
        console.error("the Wiki was not written", e);
      }
    }
  }
}

// Starts the run of a night, once even when the Cron Trigger comes twice.
export async function startWiki(env: Env, at: number): Promise<void> {
  const id = `night-${new Date(at).toISOString().slice(0, 10)}`;
  try {
    await env.WIKI_WORKFLOW.create({ id });
  } catch (e) {
    // It fails when there is one with the id.
    const before = await env.WIKI_WORKFLOW.get(id).catch(() => null);
    if (!before) throw e;
  }
}
