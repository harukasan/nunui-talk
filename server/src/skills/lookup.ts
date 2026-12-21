import { type SkillSummary, type SkillWithVersion, type StoredCode, USABLE_STATES, skillStore } from "./store";

// The skills of a nui as a reply sees them. Tests pass a fake.
export interface Skills {
  // The skills that a reply can call, for the LLM to read.
  usable(deviceId: string | null): Promise<SkillSummary[]>;
  // A skill that a reply can call, with the version that runs, or null.
  get(deviceId: string | null, name: string): Promise<SkillWithVersion | null>;
  // A compiled code of one of the nui's skills, by its id, or null.
  code(deviceId: string | null, id: string): Promise<StoredCode | null>;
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
  };
}
