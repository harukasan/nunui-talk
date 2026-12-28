import { mkdirSync, writeFileSync } from "node:fs";
import type { Reporter, TestModule } from "vitest/node";
import type { Result } from "./run";
import { asking } from "./setting";
import { table } from "./table";

// Prints how many answers were right, by stage, and writes every answer to a file.
export default class MemoryReporter implements Reporter {
  constructor(private readonly settings: Record<string, string> = {}) {}

  onTestRunEnd(modules: readonly TestModule[]): void {
    const results: Result[] = [];
    const failed: string[] = [];
    for (const module of modules) {
      for (const error of module.errors()) failed.push(String(error.message));
      for (const test of module.children.allTests()) {
        const { result } = test.meta() as { result?: Result };
        if (result) results.push(result);
        else if (test.result().state === "failed") {
          failed.push(`${test.name}: ${test.result().errors?.[0]?.message}`);
        }
      }
    }
    const at = new Date().toISOString();
    mkdirSync("evals/results", { recursive: true });
    const file = `evals/results/memory-${at.replace(/[:.]/g, "-")}.json`;
    writeFileSync(file, `${JSON.stringify({ at, settings: this.settings, results, failed }, null, 2)}\n`);
    console.log(`\n${Object.entries(this.settings).map(([name, value]) => `${name}=${value}`).join(" ")}\n\n${table(results)}\n`);
    for (const r of results.filter((r) => !r.ok)) {
      console.log(`✗ ${r.memory ? "記憶あり" : "記憶なし"} ${r.ask} → ${r.speech}（${r.why}）`);
    }
    for (const line of failed) console.log(`! ${line}`);
    console.log(`\n${file}`);
  }

  onTestModuleCollected(module: TestModule): void {
    console.log(asking([...module.children.allTests()].map((test) => test.result())));
  }
}
