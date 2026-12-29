import { runMain } from "../emscripten";
import createMrbc from "../vendor/mrbc.mjs";
import picorubyRevision from "../vendor/PICORUBY_REVISION";
import mrbcWasm from "../vendor/mrbc.wasm";

// The PicoRuby that the server compiles with, which a nui must run to load
// the mrb.
export const PICORUBY_REVISION = picorubyRevision.trim();

export type CompileResult = { ok: true; id: string; bytes: Uint8Array } | { ok: false; error: string };

// The name of a compiled code: the same source compiled by the same PicoRuby
// always gets the same id.
export async function codeId(source: string, revision = PICORUBY_REVISION): Promise<string> {
  const data = new TextEncoder().encode(`${revision}\n${source}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(hash.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Compiles the source of a skill into mrb as it is. The nui runs it with
// Skill.run, which loads the mrb inside the code that called it, so an error
// in the skill goes up to that code: Runner.start's wrapper is not put around it.
export async function compileMrb(source: string): Promise<CompileResult> {
  const { status, stderr, files } = await runMain(createMrbc, mrbcWasm, source, ["-o", "/code.mrb"], ["/code.mrb"]);
  const bytes = files["/code.mrb"];
  if (status !== 0 || !bytes) {
    return { ok: false, error: stderr.join("\n").replaceAll("/code.rb:", "") || "the code did not compile" };
  }
  return { ok: true, id: await codeId(source), bytes };
}
