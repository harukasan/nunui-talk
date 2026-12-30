import { describe, expect, it, vi } from "vitest";
import { MAX_SKILL_DEPTH, rubyCode, SkillCallError, type SkillRunner, skillCalls, skillRunCode, skillsRunBy } from "../src/models/skills/calls";
import type { SkillArg } from "../src/models/skills/args";
import type { SkillWithVersion } from "../src/models/skills/values";

function skill(name: string, source: string, seconds = 5, versionId = 1, args: SkillArg[] = []): SkillWithVersion {
  return {
    id: versionId,
    deviceId: "",
    name,
    state: "active",
    activeVersion: 1,
    createdAt: 0,
    updatedAt: 0, deletedAt: null,
    version: { id: versionId, skillId: versionId, number: 1, summary: name, source, args, seconds, note: null, review: null, createdAt: 0 },
  };
}

function runner(skills: SkillWithVersion[]): SkillRunner {
  return {
    find: vi.fn(async (name: string) => skills.find((s) => s.name === name) ?? null),
    compiled: vi.fn(async (s: SkillWithVersion, source: string) => ({ id: `id-${s.name}`, bytes: source.length })),
  };
}

describe("skillCalls", () => {
  it("reads the names that Skill.run is given as strings", () => {
    expect(skillCalls('Skill.run("ひかる")\nSkill.run \'うた\'\n3.times { Skill.run("ひかる") }')).toEqual({
      names: ["ひかる", "うた"],
      coded: ["ひかる", "うた"],
      other: false,
    });
    expect(skillCalls("puts 1")).toEqual({ names: [], coded: [], other: false });
    expect(skillCalls('3.times { Skill.run "ひかる" }\nSkill.run "うた" if x; Skill.run "まわる" # くるくる')).toEqual({
      names: ["ひかる", "うた", "まわる"],
      coded: ["ひかる", "うた", "まわる"],
      other: false,
    });
  });

  it("tells a use of Skill whose skill cannot be read", () => {
    expect(skillCalls("name = 'ひかる'\nSkill.run(name)").other).toBe(true);
    expect(skillCalls('Skill.run("a" + "b")').other).toBe(true);
    // Without parentheses, Ruby passes the whole expression.
    expect(skillCalls('Skill.run "ひかる" + "うた"')).toEqual({ names: [], coded: [], other: true });
    expect(skillCalls('Skill.run "ひかる".upcase').other).toBe(true);
    expect(skillCalls('Skill.run "ひかる", 2').other).toBe(true);
    expect(skillCalls("Skill.list").other).toBe(true);
  });

  it("reads the calls with arguments, which are written as name: value", () => {
    const found = { names: ["しらべる"], coded: ["しらべる"], other: false };
    for (const code of [
      'Skill.run("しらべる", method: "String#sub")',
      'Skill.run("しらべる", count: [1, 2].max, method: "a, b")',
      'Skill.run "しらべる", method: "String#sub" if x',
      'Skill.run "しらべる", method: name,\n  count: 3\nputs 1, 2',
      'Skill.run(\n  "しらべる",\n  method: "#{a}, #{b(1, 2)}",\n  count: x ? 1 : 2\n)',
      '3.times { Skill.run "しらべる", count: 3 }',
      '[Skill.run("しらべる"), Skill.run("しらべる", count: 3), 1]',
      'foo(Skill.run( "しらべる" ), 2)',
      'Skill.run("しらべる", count: 3,)',
      'Skill.run(\n  "しらべる",\n  count: 3, # みっつ\n)',
      'Skill.run("しらべる",)',
      'm = Skill.args[:method] || listen\nSkill.run("しらべる", method: m)',
    ]) {
      expect(skillCalls(code)).toEqual(found);
    }
    // Which arguments these pass cannot be read.
    for (const args of ['"String#sub"', "3", "**given", ":a => 1", "{ a: 1 }", "count: 3, 4", "count: 3, 4,", "A::B"]) {
      expect(skillCalls(`Skill.run("しらべる", ${args})`).other, args).toBe(true);
      expect(skillCalls(`Skill.run "しらべる", ${args}`).other).toBe(true);
    }
    expect(skillCalls("Skill.args_of(1)").other).toBe(true);
  });

  it("reads a skill whose name has Skill in it", () => {
    expect(skillCalls('Skill.run("Skill")\nSkill.run "My-Skill"')).toEqual({ names: ["Skill", "My-Skill"], coded: ["Skill", "My-Skill"], other: false });
    expect(skillCalls('Skill.run("Skill")\nSkill.list').other).toBe(true);
  });

  it("leaves out comments and the words inside strings", () => {
    expect(skillCalls('# Skill example\nputs "Skill"\nputs \'Skill.run("x")\'\n# Skill.run("gone")\nSkill.run("ひかる") # Skill.run("b")')).toEqual({
      // Still sent if the nui has them, in case the code was read wrong.
      names: ["x", "gone", "ひかる", "b"],
      coded: ["ひかる"],
      other: false,
    });
    expect(skillCalls('=begin\nSkill.run("gone")\n=end\nputs 1')).toEqual({ names: ["gone"], coded: [], other: false });
    // A quote in a regexp is read as a string, but the call is still found.
    expect(skillCalls('text = /"/\nSkill.run("a")')).toMatchObject({ names: ["a"], coded: [] });
    expect(skillCalls('say "#{Skill.list}です"').other).toBe(true);
    expect(skillCalls('puts "a\\"Skill"; Skill.run "ひかる"')).toEqual({ names: ["ひかる"], coded: ["ひかる"], other: false });
    // A comment between the parentheses is Ruby too.
    expect(skillCalls('Skill.run( # the light\n  "ひかる")')).toEqual({ names: ["ひかる"], coded: ["ひかる"], other: false });
  });

  it("finds the strings and blanks the comments", () => {
    const code = 'a = "x#{b("y")}z" # c\nd = \'#\'';
    const { plain, strings } = rubyCode(code);
    expect(plain).toBe('a = "x#{b("y")}z"    \nd = \'#\'');
    expect(strings.map(([start, end]) => code.slice(start, end))).toEqual(['"x', '"y"', '}z"', "'#'"]);
  });

  it("is what the reply sends for a skill", () => {
    expect(skillCalls(skillRunCode("ぽんぽんうらない"))).toEqual({ names: ["ぽんぽんうらない"], coded: ["ぽんぽんうらない"], other: false });
  });
});

describe("skillsRunBy", () => {
  it("lists the skills that the code runs, and those that they run, once each", async () => {
    const skills = [
      skill("a", 'Skill.run("b")\nSkill.run("c")', 3),
      skill("b", 'Skill.run("c")', 4),
      skill("c", "puts 1", 2),
    ];
    expect(await skillsRunBy('Skill.run("a")\nSkill.run("a")', runner(skills))).toEqual([
      { name: "a", id: "id-a", seconds: 3, bytes: skills[0].version.source.length },
      { name: "b", id: "id-b", seconds: 4, bytes: skills[1].version.source.length },
      { name: "c", id: "id-c", seconds: 2, bytes: 6 },
    ]);
  });

  it("follows the skills MAX_SKILL_DEPTH deep, and stops at a loop", async () => {
    const chain = ["s1", "s2", "s3", "s4", "s5"].map((name, i) => skill(name, `Skill.run("s${i + 2}")`));
    const refs = await skillsRunBy('Skill.run("s1")', runner(chain));
    expect(refs.map((r) => r.name)).toEqual(chain.slice(0, MAX_SKILL_DEPTH).map((s) => s.name));
    const loop = [skill("x", 'Skill.run("y")'), skill("y", 'Skill.run("x")')];
    expect((await skillsRunBy('Skill.run("x")', runner(loop))).map((r) => r.name)).toEqual(["x", "y"]);
  });

  it("refuses a skill that the code runs and the nui does not have, and tells it to forget one that a skill runs", async () => {
    const skills = [skill("a", 'Skill.run("gone")')];
    await expect(skillsRunBy('Skill.run("gone")', runner(skills))).rejects.toThrow(SkillCallError);
    expect(await skillsRunBy('Skill.run("a")', runner(skills))).toEqual([expect.objectContaining({ name: "a", id: "id-a" }), { name: "gone", id: null }]);
  });

  it("refuses arguments that the skill does not have, or that the nui cannot pass", async () => {
    const args: SkillArg[] = [{ name: "count", type: "integer", description: "数" }];
    const skills = [skill("a", "puts Skill.args[:count]", 5, 1, args), skill("b", "puts 1"), skill("c", 'Skill.run("b", old: 1)')];
    const passing = { ...runner(skills), passesArgs: true };
    expect((await skillsRunBy('Skill.run("a", count: 3)\nSkill.run("a")\nSkill.run("b")', passing)).map((r) => r.name)).toEqual(["a", "b"]);
    await expect(skillsRunBy('Skill.run("a")\nSkill.run("a", size: 3)', passing)).rejects.toThrow("no argument size. Its arguments are: count.");
    await expect(skillsRunBy('Skill.run("b", count: 3)', passing)).rejects.toThrow("no argument count. It takes no arguments.");
    await expect(skillsRunBy('Skill.run("a", count: 3)', runner(skills))).rejects.toThrow("cannot pass arguments");
    // The code of a skill is not what the LLM can write again: the nui leaves
    // it to the skill that is run.
    expect((await skillsRunBy('Skill.run("c")', passing)).map((r) => r.name)).toEqual(["c", "b"]);
  });

  it("refuses nothing for a skill that is only in a comment or a string", async () => {
    const skills = [skill("a", "puts 1")];
    expect((await skillsRunBy('text = /"/\nSkill.run("a")\n# Skill.run("gone")', runner(skills))).map((r) => r.id)).toEqual(["id-a", null]);
  });

  it("refuses a code that uses Skill otherwise", async () => {
    await expect(skillsRunBy("Skill.run(name)", runner([]))).rejects.toThrow(/Skill\.run\("名前"\)/);
  });

  it("compiles the source with its say strings as the chip reads them, and refuses one the chip cannot say", async () => {
    const r = runner([skill("a", 'say "ネェ、ひかるよ!"\n'), skill("b", 'say "今日"\n')]);
    await skillsRunBy('Skill.run("a")', r);
    expect(r.compiled).toHaveBeenCalledWith(expect.objectContaining({ name: "a" }), 'say "ねー、ひかるよ。"\n');
    await expect(skillsRunBy('Skill.run("b")', r)).rejects.toThrow(SkillCallError);
  });

  it("uses the skills it was given before asking the store", async () => {
    const a = skill("a", "puts 1");
    const r = runner([]);
    expect((await skillsRunBy('Skill.run("a")', r, [a])).map((x) => x.name)).toEqual(["a"]);
    expect(r.find).not.toHaveBeenCalled();
  });

  it("lets the store's failure through", async () => {
    const r = runner([]);
    vi.mocked(r.find).mockRejectedValue(new Error("store down"));
    await expect(skillsRunBy('Skill.run("a")', r)).rejects.toThrow("store down");
  });
});
