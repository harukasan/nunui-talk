import type { StoredCode } from "./code";
import { NuiSkills } from "./nui-skills";
import type { SkillRun } from "./runs";
import type { Skill } from "./skill";
import type { SkillSummary, SkillWithVersion } from "./values";

// The skills of a nui as a reply sees them. Tests pass a fake.
export interface Skills {
  // The skills that a reply can call, for the LLM to read.
  usable(deviceId: string | null): Promise<SkillSummary[]>;
  // A skill that a reply can call, with the version that runs, or null.
  get(deviceId: string | null, name: string): Promise<SkillWithVersion | null>;
  // Deletes a skill that a reply can call. False when there is none, or a
  // coding job makes it again.
  remove(deviceId: string | null, name: string): Promise<boolean>;
  // A compiled code of one of the nui's skills, by its id, or null.
  code(deviceId: string | null, id: string): Promise<StoredCode | null>;
  // The id and size of the compiled code of a skill that get returned, from
  // its source as the nui gets it, compiled now if it was not yet.
  compiled(skill: SkillWithVersion, source: string): Promise<{ id: string; bytes: number }>;
  // Keeps how a skill went on the nui. False when the nui has no such skill.
  ran(deviceId: string | null, run: SkillRun): Promise<boolean>;
}

// The skills of the nuis for the routes, until these get NuiSkills itself.
export function storedSkills(env: Env): Skills {
  const of = (deviceId: string | null) => new NuiSkills(env.DB, deviceId);
  return {
    usable: (deviceId) => of(deviceId).usable(),
    get: (deviceId, name) => of(deviceId).findUsable(name),
    remove: async (deviceId, name) => (await (await of(deviceId).findUsable(name))?.delete()) === "deleted",
    code: (deviceId, id) => of(deviceId).code(id),
    // What get gave.
    compiled: (skill, source) => (skill as Skill).compiled(source),
    ran: (deviceId, run) => of(deviceId).ran(run),
  };
}
