import createSays from "../vendor/says.mjs";
import saysWasm from "../vendor/says.wasm";
import { runMain } from "../emscripten";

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
// (server/wasm/mrbgems/nunui-says). null if the code does not parse, or says
// does not answer, so that the code is left as it is.
export async function findStrings(code: string): Promise<CodeString[] | null> {
  const { stdout } = await runMain(createSays, saysWasm, code, []);
  try {
    const result = JSON.parse(stdout.join("\n")) as { strings?: CodeString[] };
    return result.strings ?? null;
  } catch {
    return null;
  }
}
