import createSays from "../vendor/says.mjs";
import saysWasm from "../vendor/says.wasm";

// A string literal of Ruby code, in bytes of its UTF-8. A string given to say
// spans its text with the #{...} in keep; the other strings are their text.
export interface CodeString {
  say: boolean;
  start: number;
  end: number;
  keep: [number, number][];
  // The source has an escape, so its text differs from the string.
  escaped: boolean;
}

// Finds the strings of code with Prism, the parser of the device's compiler
// (server/wasm/mrbgems/nunui-says). null if the code does not parse.
// A fresh instance is made for each call because says exits after one run.
export async function findStrings(code: string): Promise<CodeString[] | null> {
  const out: string[] = [];
  const says = await createSays({
    print: (line: string) => out.push(line),
    printErr: () => {},
    instantiateWasm: (imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) => {
      WebAssembly.instantiate(saysWasm, imports).then(done);
      return {};
    },
  });
  says.FS.writeFile("/code.rb", code);
  try {
    says.callMain(["/code.rb"]);
  } catch {
    // exit() inside main throws ExitStatus; the output tells the result.
  }
  const result = JSON.parse(out.join("\n")) as { strings?: CodeString[]; error?: boolean };
  return result.strings ?? null;
}
