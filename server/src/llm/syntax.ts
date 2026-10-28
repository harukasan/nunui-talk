import createMrbc from "../vendor/mrbc.mjs";
import mrbcWasm from "../vendor/mrbc.wasm";

export type SyntaxResult = { ok: true } | { ok: false; error: string };

export type SyntaxChecker = (code: string) => Promise<SyntaxResult>;

// Checks the code with PicoRuby's compiler (`mrbc -c`).
// A fresh instance is created for each check because mrbc exits after one run.
export const checkSyntax: SyntaxChecker = async (code) => {
  const stderr: string[] = [];
  const mrbc = await createMrbc({
    print: () => {},
    printErr: (line: string) => stderr.push(line),
    instantiateWasm: (
      imports: WebAssembly.Imports,
      done: (instance: WebAssembly.Instance) => void,
    ) => {
      WebAssembly.instantiate(mrbcWasm, imports).then(done);
      return {};
    },
  });
  mrbc.FS.writeFile("/code.rb", code);
  let status: number;
  try {
    status = mrbc.callMain(["-c", "/code.rb"]);
  } catch (e) {
    // exit() inside main throws ExitStatus.
    status = (e as { status?: number }).status ?? 1;
  }
  if (status === 0) return { ok: true };
  return { ok: false, error: stderr.join("\n").replaceAll("/code.rb:", "") || "syntax error" };
};
