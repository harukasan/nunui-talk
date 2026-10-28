import createSayStrings from "../vendor/say-strings.mjs";
import sayStringsWasm from "../vendor/say-strings.wasm";
import { runMain } from "../emscripten";

// A string given to say in Ruby code, in bytes of its UTF-8: start and end
// span its text, with the #{...} in keep.
export interface SayString {
  start: number;
  end: number;
  keep: [number, number][];
  // The source is not the text of the string as it is: an escape, or a heredoc.
  escaped: boolean;
}

// Finds the strings given to say with Prism, the parser of the device's
// compiler (server/wasm/mrbgems/nunui-say-strings). null if the code does not
// parse, or the tool does not answer, so that the code is left as it is.
export async function findSayStrings(code: string): Promise<SayString[] | null> {
  const { stdout } = await runMain(createSayStrings, sayStringsWasm, code, []);
  try {
    const result = JSON.parse(stdout.join("\n")) as { strings?: SayString[] };
    return result.strings ?? null;
  } catch {
    return null;
  }
}
