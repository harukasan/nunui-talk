import { describe, expect, it, onTestFinished, vi } from "vitest";
import { compileMrb } from "../src/picoruby/compile";
import { runPicoruby } from "../src/clients/simulator/picoruby";
import { argsReadProblem, MAX_ARG_DESCRIPTION, MAX_ARG_VALUE, MAX_SKILL_ARGS, passesSkillArgs, type SkillArg, skillArgsProblem, skillArgValues } from "../src/models/skills/args";
import { skillRunCode } from "../src/models/skills/calls";
import deviceRb from "../../firmware/app/lib/nui/device.rb";

const METHOD: SkillArg = { name: "method", type: "string", description: "調べるメソッドの名前。String#subのように書く" };
const COUNT: SkillArg = { name: "count", type: "integer", description: "問題の数。1から10" };

describe("passesSkillArgs", () => {
  it("is true from the device API 8 on", () => {
    expect([{}, { api: 7 }, { api: 8 }, { api: 9 }].map(passesSkillArgs)).toEqual([false, false, true, true]);
  });
});

describe("skillArgsProblem", () => {
  it("takes what the conversation's LLM can read and Ruby can name", () => {
    expect(skillArgsProblem([])).toBeNull();
    expect(skillArgsProblem([METHOD, COUNT])).toBeNull();
    const refused: SkillArg[][] = [
      [METHOD, METHOD],
      Array.from({ length: MAX_SKILL_ARGS + 1 }, (_, i) => ({ ...COUNT, name: `a${i}` })),
      ...["Method", "1a", "a-b", "なまえ", "", "a".repeat(33)].map((name) => [{ ...METHOD, name }]),
      ...["", "  ", "一行\n二行", "あ".repeat(MAX_ARG_DESCRIPTION + 1), "https://example.com/を見る"].map((description) => [{ ...METHOD, description }]),
    ];
    for (const args of refused) expect(skillArgsProblem(args)).not.toBeNull();
  });
});

describe("skillArgValues", () => {
  it("reads the values as their types", () => {
    const given = [{ name: "method", value: " String#sub " }, { name: "count", value: "１０" }];
    expect(skillArgValues([METHOD, COUNT], given)).toEqual({ method: "String#sub", count: 10 });
    expect(skillArgValues([COUNT], [{ name: "count", value: "-3" }])).toEqual({ count: -3 });
    // 12 is a string where a string is asked for.
    expect(skillArgValues([METHOD], [{ name: "method", value: "12" }])).toEqual({ method: "12" });
  });

  it("leaves out what the skill does not take, or is not of the type", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const wrong = ["さん", "3.5", "", "99999999999"].map((value) => ({ name: "count", value }));
    for (const given of [...wrong, { name: "size", value: "3" }, { name: "method", value: " " }, { name: "method", value: "a".repeat(MAX_ARG_VALUE + 1) }]) {
      expect(skillArgValues([METHOD, COUNT], [given])).toEqual({});
    }
    expect(warn).toHaveBeenCalledTimes(7);
  });
});

describe("the arguments in a call", () => {
  it("reach Ruby as they are, whatever is in them", async () => {
    const values = { a: '"); puts("x', b: "#{1 + 1} #$0 #@a \\#{2}", c: "あ\n\t\\n'", d: -3 };
    const run = skillRunCode("ひかる", values);
    expect(await compileMrb(run)).toMatchObject({ ok: true });
    const { stdout } = await runPicoruby(`module Skill\n  def self.run(name, **args)\n    puts JSON.generate([name, args])\n  end\nend\n${run}`);
    expect(JSON.parse(stdout.join("\n"))).toEqual(["ひかる", values]);
  });

  it("are not there when none are given", () => {
    expect(skillRunCode("ひかる")).toBe('Skill.run("ひかる")');
    expect(skillRunCode("しらべる", { method: "String#sub" })).toBe('Skill.run("しらべる", method: "String#sub")');
  });
});

describe("argsReadProblem", () => {
  it("wants the source to read what is declared, and nothing else", () => {
    expect(argsReadProblem("m = Skill.args[:method]\nn = Skill.args[:count] || 3", [METHOD, COUNT])).toBeNull();
    expect(argsReadProblem("args = Skill.args\nm = args[:method]", [METHOD])).toBeNull();
    expect(argsReadProblem("puts 1", [])).toBeNull();
    expect(argsReadProblem("m = Skill.args[:method]", [])).toContain("引数を宣言して");
    expect(argsReadProblem("m = Skill.args[:name]", [METHOD])).toContain("引数 name を宣言");
    expect(argsReadProblem("puts 1", [METHOD])).toContain("読んでいません");
    expect(argsReadProblem("m = Skill.args[:method]", [METHOD, COUNT])).toContain("引数 count");
  });
});

// The part of the firmware that keeps the arguments on the task, on the VM
// that the nui has: CRuby's tests have a stand-in for Task.
describe("Skill.args of the firmware", () => {
  const skillModule = /^module Skill$[\s\S]*?^end$/m.exec(deviceRb)![0];
  const accessors = deviceRb.match(/^ *attr_accessor :__nui_skill_\w+$/gm)!;

  it("keeps the arguments of each task apart, and gives those of the outer skill back", async () => {
    const program = [
      "class Task",
      ...accessors,
      "end",
      "module Runner",
      "  class Stop < Exception; end",
      "end",
      skillModule,
      "class Cache",
      "  def path(name) = name",
      "  def ended(*args) = $ended << args",
      "end",
      "$ended = []",
      "Skill.cache = Cache.new",
      "$out = []",
      "def load(name)",
      "  $out << [name, Skill.args]",
      '  Skill.run("inner", n: 2) if name == "outer"',
      "  sleep_ms(10)",
      "  $out << [name, Skill.args]",
      '  raise "broken" if name == "broken"',
      '  raise Runner::Stop, "stopped" if name == "stopped"',
      "end",
      'task = Task.new { Skill.run("other", n: 9) }',
      'Skill.run("outer", n: 1)',
      "begin",
      '  Skill.run("broken", n: 3)',
      "rescue => e",
      "  $out << [e.message, Skill.args]",
      "end",
      "task.join",
      "begin",
      '  Skill.run("stopped")',
      "rescue Runner::Stop => e",
      "  $ended << [e.message]",
      "end",
      '$out << ["ended", $ended]',
      "puts JSON.generate($out)",
    ].join("\n");
    const { stdout, stderr } = await runPicoruby(program);
    expect(stderr).toEqual([]);
    const out = JSON.parse(stdout.at(-1)!) as [string, object][];
    const of = (name: string) => out.filter(([n]) => n === name).map(([, args]) => args);
    expect(of("outer")).toEqual([{ n: 1 }, { n: 1 }]);
    expect(of("inner")).toEqual([{ n: 2 }, { n: 2 }]);
    expect(of("other")).toEqual([{ n: 9 }, { n: 9 }]);
    expect(of("broken")).toEqual([{ n: 3 }, { n: 3 }, {}]);
    // The cache is told how each went, but not of the skill that was stopped.
    const ended = of("ended")[0] as string[][];
    expect(ended.filter(([name]) => name !== "other")).toEqual([["inner"], ["outer"], ["broken", "broken (RuntimeError)"], ["stopped"]]);
    expect(ended).toContainEqual(["other"]);
  });
});
