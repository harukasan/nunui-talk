import { expect, it } from "vitest";

// Which folder of src may import which: calls go one way, from the
// controllers and the jobs to the models. The files right in src are not checked.
const MAY_IMPORT: Record<string, string[]> = {
  controllers: ["models", "views", "rpc", "live"],
  jobs: ["models", "clients", "aquestalk", "picoruby"],
  models: ["aquestalk", "picoruby"],
  views: ["models", "aquestalk"],
  clients: ["models", "aquestalk", "picoruby"],
  rpc: ["models"],
  live: [],
  picoruby: [],
  aquestalk: [],
};

// The imports that go against it, sorted. A pull request that moves one takes it
// out of here; nothing new goes in.
const STILL_TO_MOVE = [
  "clients/openai/skill-coding → jobs/skill-coding/agent",
  "clients/openai/skill-coding → jobs/skill-coding/tools",
  "controllers/hear → clients/openai/choose",
  "controllers/hear → clients/openai/read",
  "controllers/rpc-methods → aquestalk/code",
  "controllers/rpc-methods → picoruby/compile",
  "controllers/skills → clients/simulator/simulator",
  "controllers/web-search → clients/openai/web-search",
  "jobs/skill-coding/tools → views/confirm",
  "live/end-detector → clients/stt/realtime",
  "live/end-detector → clients/stt/resample",
  "live/end-detector → clients/stt/transcriber",
  "live/turn → clients/stt/audio",
  "live/turn → clients/stt/transcriber",
  "models/reply/checked → clients/openai/generator",
  "models/reply/checked → views/confirm",
  "models/reply/reply → clients/openai/generator",
  "models/reply/reply → deps",
  "models/reply/reply → views/confirm",
  "models/skill-coding-job/job → jobs/skill-coding/agent",
  "models/skill-coding-job/job → jobs/skill-coding/review",
  "models/skill-coding-job/job → jobs/skill-coding/steps",
  "models/skill-coding-job/job → jobs/skill-coding/tools",
  "models/skill-coding-job/job → jobs/skill-coding/turn",
  "models/skill-coding-job/progress → jobs/skill-coding/agent",
  "models/skill-coding-job/progress → jobs/skill-coding/review",
  "models/skill-coding-job/progress → jobs/skill-coding/turn",
  "models/skill-coding-job/progress → views/markdown",
  "models/skill-coding-job/traces → clients/openai/generator",
];

const FOLDERS = Object.keys(MAY_IMPORT);

declare global {
  interface ImportMeta {
    // Vite's: the files that match, by path.
    glob(pattern: string, options: { query: string; import: string; eager: true }): Record<string, string>;
  }
}

const sources = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true });

// The files of src that a source imports, also only types, as paths in src
// without .ts.
function importsOf(path: string, source: string): string[] {
  return [...source.matchAll(/^(?:import|export)\b[^;"]*?(?:from )?"(\.[^"]+)";/gms)].map(([, to]) => new URL(to, `file:///${path}`).pathname.slice(1));
}

it("imports only what the folders may, but for what is still to be moved", () => {
  const against: string[] = [];
  for (const [file, source] of Object.entries(sources)) {
    const path = file.replace("../src/", "").replace(/\.ts$/, "");
    const from = path.split("/")[0];
    if (!FOLDERS.includes(from)) continue;
    for (const to of importsOf(path, source)) {
      const folder = to.split("/")[0];
      if (FOLDERS.includes(folder) && folder !== from && !MAY_IMPORT[from].includes(folder)) against.push(`${path} → ${to}`);
      // The models get what they call as arguments.
      if (from === "models" && to === "deps") against.push(`${path} → ${to}`);
    }
  }
  expect(against.sort()).toEqual(STILL_TO_MOVE);
});
