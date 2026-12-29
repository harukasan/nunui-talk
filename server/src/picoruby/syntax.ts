import createMrbc from "../vendor/mrbc.mjs";
import mrbcWasm from "../vendor/mrbc.wasm";
import { runMain } from "../emscripten";

export type SyntaxResult = { ok: true } | { ok: false; error: string };

export type SyntaxChecker = (code: string) => Promise<SyntaxResult>;

// Checks the code with PicoRuby's compiler (`mrbc -c`).
export const checkSyntax: SyntaxChecker = async (code) => {
  const { status, stderr } = await runMain(createMrbc, mrbcWasm, code, ["-c"]);
  if (status === 0) return { ok: true };
  return { ok: false, error: stderr.join("\n").replaceAll("/code.rb:", "") || "syntax error" };
};
