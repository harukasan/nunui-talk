import { runMain } from "../emscripten";
import createMrbc from "../vendor/mrbc.mjs";
import picorubyRevision from "../vendor/PICORUBY_REVISION";
import mrbcWasm from "../vendor/mrbc.wasm";
import { checkSyntax } from "./syntax";

// The PicoRuby that the server compiles with, which a nui must run to load
// the mrb.
export const PICORUBY_REVISION = picorubyRevision.trim();

// The wrapper that Runner.start in firmware/app/lib/nui/runner.rb puts around
// the code before it compiles it. The server compiles the code with the same
// one, so that the nui runs the mrb as it is. Change both together.
export function wrapForRunner(code: string): string {
  return `Runner.enter\nbegin\n${code}\nnil\nrescue Exception => e\ne\nend`;
}

export type CompileResult = { ok: true; id: string; bytes: Uint8Array } | { ok: false; error: string };

// The name of a compiled code: the same code wrapped the same way and
// compiled by the same PicoRuby always gets the same id.
export async function codeId(wrapped: string, revision = PICORUBY_REVISION): Promise<string> {
  const data = new TextEncoder().encode(`${revision}\n${wrapped}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Compiles the code, wrapped as the nui's Runner does, into mrb.
export async function compileMrb(code: string): Promise<CompileResult> {
  const wrapped = wrapForRunner(code);
  const { status, stderr, files } = await runMain(createMrbc, mrbcWasm, wrapped, ["-o", "/code.mrb"], ["/code.mrb"]);
  const bytes = files["/code.mrb"];
  if (status !== 0 || !bytes) {
    // The lines of the wrapped code are off, so the error is told for the code itself.
    const syntax = await checkSyntax(code);
    return { ok: false, error: syntax.ok ? stderr.join("\n") || "the code did not compile" : syntax.error };
  }
  return { ok: true, id: await codeId(wrapped), bytes };
}
