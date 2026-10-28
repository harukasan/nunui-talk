// Runs the main of a command-line tool built with Emscripten (server/wasm/),
// with the code in /code.rb. A fresh instance is made for each run because
// the tool exits after one.

interface EmscriptenModule {
  FS: { writeFile(path: string, data: string): void };
  callMain(args: string[]): number;
}

type Factory = (options: Record<string, unknown>) => Promise<EmscriptenModule>;

export interface RunResult {
  status: number;
  stdout: string[];
  stderr: string[];
}

export async function runMain(create: Factory, wasm: WebAssembly.Module, code: string, args: string[]): Promise<RunResult> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  // instantiateWasm cannot reject the module's promise, so a failure to
  // instantiate rejects this one instead of leaving the run waiting.
  let fail: (e: unknown) => void = () => {};
  const failed = new Promise<never>((_, reject) => {
    fail = reject;
  });
  const module = await Promise.race([
    create({
      print: (line: string) => stdout.push(line),
      printErr: (line: string) => stderr.push(line),
      instantiateWasm: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) => {
        WebAssembly.instantiate(wasm, imports).then(done, fail);
        return {};
      },
    }),
    failed,
  ]);
  module.FS.writeFile("/code.rb", code);
  let status: number;
  try {
    status = module.callMain([...args, "/code.rb"]);
  } catch (e) {
    // exit() inside main throws ExitStatus, and a trap throws a RuntimeError.
    status = (e as { status?: number }).status ?? 1;
  }
  return { status, stdout, stderr };
}
