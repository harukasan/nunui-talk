import { DurableObject } from "cloudflare:workers";
import { type Scenario, type SimResult, simulate } from "./simulate";

// Runs the simulator in a Durable Object of its own. The Wasm call does not
// return until the program ends, so a code that loops without sleep_ms or a
// call of the device API, past the static check, runs until the CPU time
// limit of the invocation. Here only that invocation fails, and the caller,
// the Worker, gets the failure instead of being stopped with it.
export class Simulator extends DurableObject<Env> {
  async run(source: string, scenario: Scenario): Promise<SimResult> {
    return simulate(source, scenario);
  }
}

// Runs the code in a new Simulator, so that one that never ends holds up no
// other run.
export async function runInSimulator(env: Env, source: string, scenario: Scenario): Promise<SimResult> {
  const simulator = env.SIMULATOR.get(env.SIMULATOR.newUniqueId());
  try {
    // The types of Workers give `never` for a result with `unknown` in it, but
    // it is a promise, whose failure the catch below needs.
    // oxlint-disable-next-line typescript/await-thenable
    return await simulator.run(source, scenario);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const error = /cpu/i.test(message)
      ? "the code did not end within the CPU time of the simulator (Timeout)"
      : `the simulator stopped: ${message} (SimulatorError)`;
    return { ok: false, error, ms: 0, events: [] };
  }
}
