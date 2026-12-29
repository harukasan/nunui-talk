import stub from "../../../../tools/stub/device.rb";
import { compileMrb } from "../../picoruby/compile";
import { rubyCode } from "../../models/skills/calls";
import { runPicoruby } from "./picoruby";

// What the world answers while a code runs in the simulator: the keys that
// tools/stub/device.rb reads. Lists answer one call each, in turn; once a
// list runs out, the call gets what the nui gets when nothing happens (nil
// for listen and ask, false for Touch).
export interface Scenario {
  // The arguments that the skill was called with, for Skill.args.
  args?: Record<string, string | number>;
  // Answers of listen, as the nui returns them (a choice, a number, a word).
  listen?: (string | number | null)[];
  // Answers of ask.
  ask?: (string | null)[];
  // What web_search finds: a string without fields, and with them objects of
  // the fields' strings.
  web_search?: (string | Record<string, string>[] | null)[];
  // Answers of Touch.wait and Touch.touched?.
  touch?: boolean[];
  // Whether the nui holds a lightstick (Light.attached?).
  light?: boolean;
  // Taps that each Tap.count counts.
  taps?: number | number[];
  orientation?: string;
  // MotionSensor events, as [kind, ms].
  motion?: [string, number][];
  // What ToneListener hears, as [value, ms]: MIDI notes for start(notes:),
  // indices into freqs: for start(freqs:).
  notes?: [number | null, number][];
  tones?: [number | null, number][];
  espnow?: { recv?: unknown[][]; send?: boolean[]; gateway?: string | null };
  // The virtual time the code may run, at most an hour as on the nui.
  max_ms?: number;
}

// One call of the device API, at the virtual time it started: for a call
// that waits, such as say or listen, before the wait, and for one that
// waited for a part another task held, once it had the part.
export interface SimEvent {
  ms: number;
  call: string;
  args: unknown[];
  result?: unknown;
}

export interface SimResult {
  ok: boolean;
  // As Runner.poll reports it on the nui: "message (ClassName)".
  error?: string;
  // The virtual time when the code ended.
  ms: number;
  // How much of ms the code waited for its requests to the conversation loop
  // (say, listen, Tap.count and the like), which the nui leaves out of the
  // code's time limit (Runner.waited). Missing when the code did not run.
  waited?: number;
  events: SimEvent[];
  // The code made more calls than the record keeps, and was stopped there.
  truncated?: boolean;
  // The text that the code ended with by think.
  think?: string;
}

// The line that tools/stub/device.rb prints the result on.
const RESULT_MARK = "\x01sim ";

// Runs the code of a skill on PicoRuby with the stubs of the device API, on
// a virtual clock, and returns what it did. A code that breaks the rules
// that the LLM is given (prompts/device-api.md) is refused without running.
// A code that loops without calling the device API or sleeping does not
// return until the Worker's CPU limit.
export async function simulate(source: string, scenario: Scenario = {}): Promise<SimResult> {
  const broken = brokenRule(source);
  if (broken) return { ok: false, error: `${broken} (RuleError)`, ms: 0, events: [] };
  // The syntax is checked alone, so that its errors tell the lines of the code.
  const compiled = await compileMrb(source);
  if (!compiled.ok) return { ok: false, error: `${compiled.error} (SyntaxError)`, ms: 0, events: [] };
  // The scenario as a Ruby string literal: JSON's escapes are Ruby's too, and
  // # is escaped so that nothing in it is interpolated.
  const literal = JSON.stringify(JSON.stringify(scenario)).replaceAll("#", "\\u0023");
  const before = `SIM_SCENARIO = JSON.parse(${literal})\n${stub}\nbegin\n`;
  // ensure also ends a code that returns at its top level. After an
  // exception, Stub.fail has ended it already, and the second end changes
  // nothing.
  const program = `${before}${source}\nrescue Exception => e\nStub.fail(e)\nensure\nStub.finish(true)\nend\n`;
  const { stdout, stderr } = await runPicoruby(program);
  const last = stdout.at(-1);
  if (last?.startsWith(RESULT_MARK)) return JSON.parse(last.slice(RESULT_MARK.length)) as SimResult;
  // The program stopped before the stubs could report, which the checks
  // above should leave only to a fault of the simulator itself.
  return { ok: false, error: `${stderr.join("\n").trim() || "the code did not run"} (SimulatorError)`, ms: 0, events: [] };
}

// What the code may not do (prompts/device-api.md, 守ること), read outside
// comments and strings: loading code, eval, files, the network, changing the
// classes, ending the program, and loops that never end. loop is allowed in
// the block of Task.new, which stops when the code ends.
const RULES: [RegExp, string][] = [
  [/\b(require|require_relative|load)\b/, "the code may not load other code"],
  [/\b(eval|instance_eval|class_eval|module_eval|instance_exec|class_exec|__send__|public_send|method|instance_variable_get|instance_variable_set|const_get)\b/, "the code may not use eval or send"],
  // send is allowed only as ESPNow.send and Peer#send (on a variable): not
  // without a receiver, on self, or on another module.
  [/(^|[^.\w])send\b|\bself\s*\.\s*send\b|\b(?!ESPNow\b)[A-Z]\w*\s*\.\s*send\b/m, "the code may not use eval or send"],
  [/\b(File|Dir|IO|Socket|TCPSocket|UDPSocket|TCPServer|Net|HTTP|Sandbox|Machine|ObjectSpace|VFS)\b/, "the code may not use files, the network or the system"],
  [/\b(class|module)\s+(<<|[A-Z])|\b(define_method|alias_method|remove_method|undef_method)\b|\b(alias|undef)\s/, "the code may not define or change classes"],
  // def x.name defines a method on an object, such as Light or self.
  [/\bdef\s+[^\s(;]+\./, "the code may not define methods of objects or modules"],
  [new RegExp(`\\bdef\\s+(${deviceFunctions().join("|")})(?![A-Za-z0-9_?!])`), "the code may not define a method of the device API"],
  [/\b(exit|exit!|abort|at_exit)\b/, "the code may not end the program"],
  [/\b(Stub|SIM_SCENARIO|SimClock|WORLD|LIGHT_ATTACHED)\b|__stub_/, "the code may not use the simulator's own names"],
  [/\bwhile\s+(true|1)\b|\buntil\s+(false|nil)\b/, "the code may not loop forever: repeat a number of times, such as 5.times"],
];

// The names of arguments and of keys, which call nothing whatever they are
// called: `method` in Skill.args[:method] and in Skill.run("しらべる", method: m).
// Only in a [ ] after a value, and after a bracket or a comma, so that neither
// inject(:eval) nor `x ? exit:1` is one.
const ARG_NAMES = /(?<=[\w\])]\[)\s*:\w+\s*(?=\])|(?<=[(,{]\s*)[a-z_]\w*:(?!:)/g;

// The functions of the device API that the code calls without a receiver:
// those that tools/stub/device.rb defines at the top level, and the ones of
// Kernel that it changes.
function deviceFunctions(): string[] {
  const names = ["sleep_ms", "puts", "print", "p"];
  for (const m of stub.matchAll(/^def ([a-z_][A-Za-z0-9_]*[?!]?)/gm)) names.push(m[1]);
  return names.map((name) => name.replace(/[?!]/g, "\\$&"));
}

export function brokenRule(source: string): string | null {
  const { plain, strings } = rubyCode(source);
  const code = plain.split("");
  for (const [start, end] of strings) code.fill(" ", start, end);
  const text = code.join("").replace(ARG_NAMES, (named) => named.replace(/\w/g, " "));
  for (const [rule, message] of RULES) {
    if (rule.test(text)) return message;
  }
  if (loopOutsideTask(text)) return "the code may not loop forever outside Task.new: repeat a number of times, such as 5.times";
  return null;
}

// Whether `loop` is used outside the block of a Task.new. Follows the blocks
// and the keywords that end with `end`, as LLM codes write them: an if,
// unless, while or until that does not start a statement is a modifier.
function loopOutsideTask(code: string): boolean {
  // Each open block, and whether it is the block of a Task.new.
  const open: boolean[] = [];
  const insideTask = () => open.includes(true);
  const tokens = code.matchAll(/Task\.new\b|[A-Za-z_][A-Za-z0-9_]*[?!]?|\.\.\.?|::|[{}()[\];=\n]|\.|\S/g);
  let statementStart = true;
  // A loop keyword (while, until, for) on this line takes the next `do`.
  let loopDo = false;
  // The next block on this line is the block of a Task.new.
  let taskNext = false;
  let previous = "";
  for (const m of tokens) {
    const token = m[0];
    if (token === "\n" || token === ";") {
      statementStart = true;
      loopDo = false;
      taskNext = false;
      previous = token;
      continue;
    }
    const begins = statementStart || ["=", "(", "[", "||", "&&", "?", ":"].includes(previous);
    statementStart = false;
    if (token === "Task.new") {
      taskNext = true;
    } else if (token === "do") {
      if (loopDo) loopDo = false;
      else open.push(taskNext);
      taskNext = false;
    } else if (token === "{") {
      open.push(taskNext);
      taskNext = false;
    } else if (token === "end" || token === "}") {
      open.pop();
    } else if (["if", "unless", "while", "until"].includes(token) && begins && previous !== ".") {
      open.push(false);
      if (token === "while" || token === "until") loopDo = true;
    } else if (["def", "case", "begin", "for"].includes(token) && previous !== ".") {
      open.push(false);
      if (token === "for") loopDo = true;
    } else if (token === "loop" && previous !== "." && !insideTask()) {
      return true;
    }
    previous = token;
  }
  return false;
}
