import { Voices, type VoiceScore } from "../models/speaker-identification/voices";
import type { RouteContext } from "./context";
import { VOICE_RATE } from "./register-voice";

// How long the reply waits for the scores after the transcript, in ms. The
// comparison begins with the end of the speech, and most often ends first.
const WAIT_MS = 300;

// How long a talk that would be ignored waits for the scores, in ms. Dropping
// what somebody said is worse than a late reply, and the model may be loading.
const KNOWN_WAIT_MS = 5000;

// Compares who talks with the people who are registered, beside the reply.
export class VoiceComparison {
  // Read while the speaker talks.
  private readonly voices: Promise<Voices | null>;
  private comparing: Promise<void> = Promise.resolve();
  private found: VoiceScore[] | null | undefined;
  private owner = false;
  private known = false;

  constructor(private readonly c: RouteContext) {
    this.voices = this.load().catch((e) => this.failed(e));
  }

  start(pcm: Uint8Array, rate: number): void {
    this.comparing = this.compare(pcm, rate).catch((e) => void this.failed(e));
    this.c.ctx?.waitUntil(this.comparing);
  }

  // The scores, null when the speech was too short to tell, or undefined when
  // nobody is registered or they are not there (yet).
  get scores(): VoiceScore[] | null | undefined {
    return this.found;
  }

  // Whether the owner talks. False too when that is not known in time.
  async fromOwner(): Promise<boolean> {
    await this.compared(WAIT_MS);
    return this.owner;
  }

  // Whether somebody who is registered talks. False too when that is not known
  // in time.
  async fromKnown(): Promise<boolean> {
    await this.compared(KNOWN_WAIT_MS);
    return this.known;
  }

  private async compared(waitMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)));
    await Promise.race([this.comparing, late]).finally(() => clearTimeout(timer));
  }

  private async load(): Promise<Voices> {
    const voices = await Voices.all(this.c.env.DB);
    // The Worker loads its model, if it has not, before the speech ends.
    if (!voices.none) {
      const warming = this.c.deps.warmVoice().catch((e) => void this.failed(e));
      this.c.ctx?.waitUntil(warming);
    }
    return voices;
  }

  private async compare(pcm: Uint8Array, rate: number): Promise<void> {
    const voices = await this.voices;
    if (voices === null || voices.none) return;
    if (rate !== VOICE_RATE) throw new Error(`the rate is ${rate}, not ${VOICE_RATE}`);
    const voice = await this.c.deps.readVoice(pcm);
    this.found = voice && voices.compare(voice);
    this.owner = this.found !== null && voices.fromOwner(this.found);
    this.known = this.found !== null && voices.fromKnown(this.found);
    console.log({ route: this.c.route, rpc: this.c.rpc, deviceId: this.c.deviceId, voiceScores: this.found, fromOwner: this.owner });
  }

  private failed(e: unknown): null {
    console.warn({ route: this.c.route, voiceScores: e instanceof Error ? e.message : String(e) });
    return null;
  }
}
