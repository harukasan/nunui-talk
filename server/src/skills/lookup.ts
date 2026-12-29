import { type SkillRun, SkillRuns } from "./runs";
import { type SkillSummary, type SkillWithVersion, USABLE_STATES } from "./skill";
import { type StoredCode, skillStore } from "./store";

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

// A nui without a client certificate keeps its skills under "".
const key = (deviceId: string | null) => deviceId ?? "";

export function storedSkills(env: Env): Skills {
  const get: Skills["get"] = async (deviceId, name) => {
    const skill = await skillStore(env).get(key(deviceId), name);
    return skill && USABLE_STATES.includes(skill.state) ? skill : null;
  };
  return {
    usable: (deviceId) => skillStore(env).usable(key(deviceId)),
    get,
    remove: async (deviceId, name) => {
      const skill = await get(deviceId, name);
      return skill !== null && (await skillStore(env).remove(skill.id)) === "removed";
    },
    code: (deviceId, id) => skillStore(env).code(key(deviceId), id),
    compiled: (skill, source) => skillStore(env).compiled(skill.version.id, source),
    ran: (deviceId, run) => new SkillRuns(env.DB).keep(key(deviceId), run, Date.now()),
  };
}
