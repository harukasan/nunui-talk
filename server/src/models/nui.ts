import { NuiCodingJobs } from "./skill-coding-job/nui-coding-jobs";
import { NuiProposals } from "./skills/nui-proposals";
import { NuiSkills } from "./skills/nui-skills";
import type { Stores } from "./stores";

// A nui, and what the server keeps of it. id is null for a nui without a client
// certificate.
export class Nui {
  readonly skills: NuiSkills;
  readonly codingJobs: NuiCodingJobs;
  readonly proposals: NuiProposals;

  constructor(
    readonly id: string | null,
    stores: Stores,
  ) {
    this.skills = new NuiSkills(stores.db, id);
    this.codingJobs = new NuiCodingJobs(id, stores);
    this.proposals = new NuiProposals(id, stores, this.skills, this.codingJobs);
  }
}
