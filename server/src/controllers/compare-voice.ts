import { Voices, type VoiceScore } from "../models/speaker-identification/voices";
import type { RouteContext } from "./context";
import { VOICE_RATE } from "./register-voice";

// Compares who talks with the people who are registered, beside the reply,
// which does not wait for it. So far the scores are only for the dashboard.
export class VoiceComparison {
  // Read while the speaker talks.
  private readonly voices: Promise<Voices | null>;
  private found: VoiceScore[] | null | undefined;

  constructor(private readonly c: RouteContext) {
    this.voices = Voices.all(c.env.DB).catch((e) => this.failed(e));
  }

  start(pcm: () => Uint8Array, rate: number): void {
    const comparing = this.compare(pcm, rate).catch((e) => void this.failed(e));
    this.c.ctx?.waitUntil(comparing);
  }

  // The scores, null when the speech was too short to tell, or undefined when
  // nobody is registered or they are not there (yet).
  get scores(): VoiceScore[] | null | undefined {
    return this.found;
  }

  private async compare(pcm: () => Uint8Array, rate: number): Promise<void> {
    const voices = await this.voices;
    if (voices === null || voices.none) return;
    if (rate !== VOICE_RATE) throw new Error(`the rate is ${rate}, not ${VOICE_RATE}`);
    const voice = await this.c.deps.readVoice(pcm());
    this.found = voice && voices.compare(voice);
    console.log({ route: this.c.route, rpc: this.c.rpc, deviceId: this.c.deviceId, voiceScores: this.found });
  }

  private failed(e: unknown): null {
    console.warn({ route: this.c.route, voiceScores: e instanceof Error ? e.message : String(e) });
    return null;
  }
}
