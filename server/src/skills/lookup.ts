import { type SkillSummary, type SkillWithVersion, USABLE_STATES } from "./skill";
import { type StoredCode, skillStore } from "./store";

// The skills of a nui as a reply sees them. Tests pass a fake.
export interface Skills {
  // The skills that a reply can call, for the LLM to read.
  usable(deviceId: string | null): Promise<SkillSummary[]>;
  // A skill that a reply can call, with the version that runs, or null.
  get(deviceId: string | null, name: string): Promise<SkillWithVersion | null>;
  // A compiled code of one of the nui's skills, by its id, or null.
  code(deviceId: string | null, id: string): Promise<StoredCode | null>;
  // The skill and the number of the version that a compiled code of the nui
  // is of, by its id, or null.
  versionOf(deviceId: string | null, id: string): Promise<{ name: string; number: number } | null>;
  // The id and size of the compiled code of a skill that get returned, from
  // its source as the nui gets it, compiled now if it was not yet.
  compiled(skill: SkillWithVersion, source: string): Promise<{ id: string; bytes: number }>;
}

// A nui without a client certificate keeps its skills under "".
const key = (deviceId: string | null) => deviceId ?? "";

export function storedSkills(env: Env): Skills {
  return {
    usable: (deviceId) => skillStore(env).usable(key(deviceId)),
    get: async (deviceId, name) => {
      const skill = await skillStore(env).get(key(deviceId), name);
      return skill && USABLE_STATES.includes(skill.state) ? skill : null;
    },
    code: (deviceId, id) => skillStore(env).code(key(deviceId), id),
    versionOf: (deviceId, id) => skillStore(env).versionOf(key(deviceId), id),
    compiled: (skill, source) => skillStore(env).compiled(skill.version.id, source),
  };
}
