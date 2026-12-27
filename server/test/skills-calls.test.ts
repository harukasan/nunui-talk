import { describe, expect, it } from "vitest";
import { expandSkillCalls, MAX_SKILL_DEPTH } from "../src/skills/calls";
import type { SkillWithVersion } from "../src/skills/store";

const skill = (name: string, versionId: number, source: string, seconds = 5): SkillWithVersion => ({
  id: versionId,
  deviceId: "",
  name,
  summary: "",
  state: "active",
  activeVersion: 1,
  createdAt: 0,
  updatedAt: 0,
  version: { id: versionId, skillId: versionId, number: 1, source, seconds, note: null, createdAt: 0 },
});

const store = (...skills: SkillWithVersion[]) => async (name: string) => skills.find((s) => s.name === name) ?? null;

describe("expandSkillCalls", () => {
  it("leaves code without Skill as it is", async () => {
    expect(await expandSkillCalls('say("やあ。")\n', undefined)).toEqual({ ok: true, code: 'say("やあ。")\n', seconds: 0, called: [] });
  });

  it("replaces each call with a method that holds the skill's code", async () => {
    const get = store(skill("ひかる", 7, "Light.color 255, 0, 0\nsleep_ms 500", 3), skill("おどる", 9, "Motor.swing\n", 4));
    const result = await expandSkillCalls(
      'say("いくよ。")\nSkill.run("ひかる")\nSkill.run \'おどる\'\nSkill.run( "ひかる" )\n',
      get,
    );
    expect(result).toEqual({
      ok: true,
      code: [
        "def __nui_skill_7\nLight.color 255, 0, 0\nsleep_ms 500\nend\n",
        "def __nui_skill_9\nMotor.swing\nend\n",
        'say("いくよ。")\n__nui_skill_7\n__nui_skill_9\n__nui_skill_7\n',
      ].join(""),
      seconds: 10,
      called: ["ひかる", "おどる"],
    });
  });

  it("expands skills that call skills, each defined once", async () => {
    const get = store(
      skill("あいさつ", 1, 'say("こんにちは。")\n', 2),
      skill("ひかる", 2, 'Skill.run("あいさつ")\nLight.color 0, 0, 255\n', 3),
    );
    const result = await expandSkillCalls('Skill.run("ひかる")\nSkill.run("あいさつ")\n', get);
    expect(result).toEqual({
      ok: true,
      code: [
        'def __nui_skill_1\nsay("こんにちは。")\nend\n',
        "def __nui_skill_2\n__nui_skill_1\nLight.color 0, 0, 255\nend\n",
        "__nui_skill_2\n__nui_skill_1\n",
      ].join(""),
      seconds: 7,
      called: ["あいさつ", "ひかる"],
    });
  });

  it("rewrites the say strings of a skill for the chip, and refuses one it cannot say", async () => {
    let result = await expandSkillCalls('Skill.run("よぶ")', store(skill("よぶ", 1, 'say "ネェ!"\n')));
    expect(result).toMatchObject({ ok: true, code: 'def __nui_skill_1\nsay "ねー。"\nend\n__nui_skill_1' });
    result = await expandSkillCalls('Skill.run("よぶ")', store(skill("よぶ", 1, 'say "今日"\n')));
    expect(result).toEqual({ ok: false, error: 'Skill.run("よぶ"): the skill has say strings that the chip cannot read.' });
  });

  it("refuses names that the nui does not have", async () => {
    expect(await expandSkillCalls('Skill.run("ない")', store())).toEqual({
      ok: false,
      error: 'Skill.run("ない"): this nui has no skill of that name.',
    });
  });

  it("refuses Skill when the nui has no skills", async () => {
    expect(await expandSkillCalls('Skill.run("ひかる")', undefined)).toEqual({
      ok: false,
      error: "This nui has no skills: write the code without Skill.run.",
    });
  });

  it("refuses other uses of Skill", async () => {
    const get = store(skill("ひかる", 1, "x = 1\n"));
    for (const code of ["name = 'ひかる'\nSkill.run(name)", "Skill.list", 'Skill.run("ひかる") { 1 }\nSkill']) {
      expect(await expandSkillCalls(code, get)).toMatchObject({ ok: false, error: expect.stringContaining("Skill.run(\"name\")") });
    }
  });

  it("refuses skills that call themselves", async () => {
    const get = store(skill("A", 1, 'Skill.run("B")'), skill("B", 2, 'Skill.run("A")'));
    expect(await expandSkillCalls('Skill.run("A")', get)).toEqual({
      ok: false,
      error: 'The skill "A" calls itself through A → B → A.',
    });
    // A skill chosen by the reply is already inside itself.
    expect(await expandSkillCalls('Skill.run("A")', get, ["B"])).toMatchObject({ ok: false });
  });

  it("refuses calls deeper than the limit", async () => {
    const names = Array.from({ length: MAX_SKILL_DEPTH + 1 }, (_, i) => `s${i}`);
    const skills = names.map((name, i) => skill(name, i + 1, i + 1 < names.length ? `Skill.run("${names[i + 1]}")` : "x = 1"));
    const get = store(...skills);
    expect(await expandSkillCalls('Skill.run("s1")', get)).toMatchObject({ ok: true });
    expect(await expandSkillCalls('Skill.run("s0")', get)).toEqual({
      ok: false,
      error: `Skills call skills more than ${MAX_SKILL_DEPTH} deep: s0 → s1 → s2 → s3.`,
    });
  });
});
