import type { SkillRunResult, StartedBy } from "../../schema";
import type { ModelUsage } from "../../usage";
import type { Feeling, FeelingsReading, Mood } from "./feelings";
import type { VoiceScore } from "../speaker-identification/voices";

// What the nui heard and did in one request, for the dashboard.
export interface NuiEvent {
  // Milliseconds since the epoch.
  at: number;
  // Such as "GET /v1/live": the route that the call had before ぬいRPC.
  route: string;
  deviceId: string | null;
  transcript: string;
  speech?: string;
  code?: string | null;
  // The skill whose code the reply ran: its name, and the number of the version.
  skill?: string;
  skillVersion?: number;
  // With the route "skill started", the id of the compiled code of `skill`
  // that the code started on the device. Also with "skill ended", which has how
  // it went, and how long it took.
  skillCodeId?: string;
  skillResult?: SkillRunResult;
  skillMs?: number;
  // The skill that the reply offered to make: its code asked whether the nui
  // may (the code is not kept, as it carries the id of the proposal).
  proposal?: string;
  // With the route "skill coding job", the job that began to make `skill`.
  skillCodingJobId?: string;
  // hear: what the code listened for, and which one was heard.
  choices?: string[];
  choice?: string | null;
  // fix: the error of the code on the device. skill ended: that of the skill.
  error?: string;
  timings: Record<string, number>;
  // What the request used of each model, for the costs on the admin page.
  usage?: ModelUsage[];
  // talk and think record a turn in stages with the same turn id: "heard" when
  // the speech is transcribed, "speech" when the LLM has written it, and then the
  // whole reply without a stage. The store keeps only the last of them.
  // With the route "stopped", the turn that a tap cut off on the device.
  turn?: string;
  stage?: "heard" | "speech";
  // web_search: what the code looked up on the web (transcript is its question).
  // Missing when nothing was found.
  found?: Record<string, string>[];
  // talk: what started it on the nui.
  startedBy?: StartedBy;
  // talk: why the nui stopped listening without a word, taking it that nobody
  // had called it. The transcript is empty then.
  ignored?: "no_words" | "max";
  // The transcript is what the code passed on with think, not speech.
  handedBack?: boolean;
  // The LLM read the recent conversation or the long-term memory before it replied.
  recalled?: boolean;
  // talk: how like the registered people the speaker is, or null when the speech
  // was too short to tell. Missing when nobody is registered, or when the scores
  // came after the reply. Without the names, so that deleting a person deletes
  // who it was.
  voiceScores?: VoiceScore[] | null;
  // The nui replied as to its owner.
  fromOwner?: boolean;
  // talk and text: how the speaker seemed to feel, and the mood of the nui.
  // Missing when they were not read in time.
  feeling?: Feeling;
  mood?: Mood;
  // The numbers behind them. Missing in the events from before they were kept.
  feelingsReading?: FeelingsReading;
  // The LLM searched the web before it replied.
  searched?: boolean;
  // What the code on the device said with say, in order.
  said?: string[];
  // Came over ぬいRPC (GET /v1/rpc). The route is still the one the call
  // would have had before it, such as "POST /v1/ask".
  rpc?: boolean;
}

// An event as the dashboard stores it, with its order.
export type StoredEvent = NuiEvent & { id: number };

// Keeps an event for the dashboard.
export type Recorder = (event: NuiEvent) => Promise<void>;
