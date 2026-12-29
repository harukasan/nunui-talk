import { runMain, type RunResult } from "../../emscripten";
import createPicoruby from "../../vendor/picoruby.mjs";
import picorubyWasm from "../../vendor/picoruby.wasm";

// Runs Ruby on PicoRuby with the firmware's VM and gems (server/wasm/sim-worker.rb),
// for the simulator. Time is virtual: sleep_ms returns at once and moves
// SimClock.ms, and a task switches only when it sleeps or waits. The run
// does not return until the code ends, so code that loops without sleeping
// holds the caller until the Worker's CPU limit.
export function runPicoruby(code: string): Promise<RunResult> {
  return runMain(createPicoruby, picorubyWasm, code, []);
}
