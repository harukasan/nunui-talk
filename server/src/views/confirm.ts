import { normalizeKana } from "../aquestalk/normalize";
import { rubyCode } from "../models/skills/calls";

// Making a skill (わざ) starts only after the nui asked whether it may and the
// answer was yes. The LLM offers to make one with `proposal` in its reply; the
// server keeps the offer as a proposal and replies with a code of its own that
// asks, listens, and on yes accepts the proposal by its id with
// Skill.accept_proposal (ぬいRPC skill.accept_proposal), which starts the
// coding job. Another answer than yes or no, such as a correction, goes back to
// the LLM, which may offer again. The LLM never sees the id, so a code that it
// wrote cannot start a job.

// The device API (`api` of talk and think) of a nui that has what confirmCode
// uses, Skill.accept_proposal (3) and other: of listen (4), and all that the
// coding agent may use (device-api.md), web_search (5), ToneListener.current and
// elapsed_ms (7), and Skill.args (8), and so may be offered to make a skill.
export const SKILL_PROPOSAL_API = 8;

// Whether the caller can run confirmCode, so that the reply may offer to make
// a skill.
export function acceptsProposals({ api }: { api?: number }): boolean {
  return (api ?? 1) >= SKILL_PROPOSAL_API;
}

// The device API of a nui that has Skill.delete, besides what confirmCode
// uses, and so may be asked to delete a skill.
export const SKILL_DELETE_API = 6;

// Whether the caller can run confirmDeleteCode.
export function deletesSkills({ api }: { api?: number }): boolean {
  return (api ?? 1) >= SKILL_DELETE_API;
}

// The choices of the question, as the code of the server asks it.
export const CONFIRM_CHOICES = ["いいよ", "やめる"] as const;

// What the code of the server says when the coding job started, when it could
// not start, and when the nui did not hear which of them it was.
export const SKILL_CODING_JOB_STARTED = "わかった、つくって/みるね。できたら/おしえるね。";
export const SKILL_CODING_JOB_NOT_STARTED = "ごめんね、いまわ/つくれ/ないみたい。";
export const SKILL_CODING_JOB_UNSURE = "ごめんね、つくり/はじめられたか/わからなかった。あとで/たしかめるね。";
// What the nui says when the code of the server failed on it. That code is
// not given to the LLM to fix, since it holds the id of the proposal.
export const CONFIRM_FAILED = "ごめんね、うまく/できなかった。";

// Whether a code calls Skill.accept_proposal, which only the code of the server
// may.
export function usesAcceptProposal(code: string): boolean {
  return /\baccept_proposal\b/.test(code);
}

// Whether a code calls Skill.delete, which only the code of the server may,
// after the speaker said yes.
export function usesSkillDelete(code: string): boolean {
  const call = /\bSkill\s*(?:\.|&\.|::)\s*delete\b/;
  // Also without its comments, which may stand between Skill and delete.
  return call.test(code) || call.test(rubyCode(code).plain);
}

// What the code of the server says when the skill was deleted, when it could
// not be, and when the nui has no skill of the name that the LLM wrote.
export const SKILL_DELETED = "わかった、けしたよ。";
export const SKILL_NOT_DELETED = "ごめんね、いまわ/けせ/ないみたい。";
export const NO_SUCH_SKILL = "その/なまえの/わざわ、ないみたい。";

// The code that the server sends to ask whether the nui may delete the skill,
// as confirmCode does for a proposal. Only for a name that callableName
// (calls.ts) accepts.
export function confirmDeleteCode(name: string): string {
  const [yes, no] = CONFIRM_CHOICES;
  return [
    `say("${name}の/わざを/けして/いい？")`,
    `answer = listen(${JSON.stringify(CONFIRM_CHOICES)}, other: true)`,
    `if answer == "${yes}"`,
    `  if Skill.delete("${name}")`,
    `    say("${SKILL_DELETED}")`,
    "  else",
    `    say("${SKILL_NOT_DELETED}")`,
    "  end",
    `elsif answer.nil? || answer == "${no}"`,
    `  say("わかった、けさないで/おくね。")`,
    "else",
    `  think("わざ「${name}」を消していいかきいたら、「#{answer}」とこたえた")`,
    "end",
  ].join("\n");
}

// The code that the server sends in place of the LLM's, to ask whether the
// nui may make the skill. Only the server writes Skill.accept_proposal (see
// checked.ts). Only yes accepts the proposal. An answer that is neither yes nor
// no (「算数じゃなくて、三択」) goes to the LLM with think, and nobody
// answering is a no. Skill.accept_proposal is nil when the nui heard no answer
// from the server: it then asks by itself (skill.check_proposal). With remakes,
// it asks whether it may make again the skill that the nui has.
export function confirmCode(name: string, proposalId: string, remakes = false): string {
  const make = remakes ? "つくりなおして" : "つくって";
  const [yes, no] = CONFIRM_CHOICES;
  return [
    `say("${name}の/わざを/${make}/いい？")`,
    `answer = listen(${JSON.stringify(CONFIRM_CHOICES)}, other: true)`,
    `if answer == "${yes}"`,
    `  accepted = Skill.accept_proposal("${proposalId}")`,
    "  if accepted",
    `    say("${SKILL_CODING_JOB_STARTED}")`,
    "  elsif accepted.nil?",
    `    say("${SKILL_CODING_JOB_UNSURE}")`,
    "  else",
    `    say("${SKILL_CODING_JOB_NOT_STARTED}")`,
    "  end",
    `elsif answer.nil? || answer == "${no}"`,
    `  say("わかった、やめて/おくね。")`,
    "else",
    `  think("わざ「${name}」を${make}いいかきいたら、「#{answer}」とこたえた")`,
    "end",
  ].join("\n");
}

// What the nui says once it could ask whether the server makes the skill, after
// it did not hear so when it accepted the proposal: that it does, or that it does
// not. Without a name when the server does not know the proposal.
export function checkedProposalSpeech(name: string | null, making: boolean): string {
  const skill = name === null ? "さっきの" : `${name}の`;
  return normalizeKana(making ? `${skill}/わざ、つくり/はじめたよ。できたら/おしえるね。` : `${skill}/わざわ、つくれて/ないみたい。もういちど/たのんでね。`);
}

// About how long confirmCode runs, besides say and listen.
export const CONFIRM_SECONDS = 5;
