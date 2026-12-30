import { WorkerEntrypoint } from "cloudflare:workers";
import { embed } from "./model";
import { speechIn } from "./speech";

// Describes the voice in a speech, so that the server can tell who speaks. It
// keeps nothing. The server calls it through a service binding.
export default class SpeakerIdentification extends WorkerEntrypoint {
  // The binding is the only way in.
  fetch(): Response {
    return new Response(null, { status: 404 });
  }

  // Loads the model ahead of a speech.
  async warm(): Promise<void> {
    await embed(new Float32Array(8000));
  }

  // The voice in 16kHz mono 16-bit little-endian PCM, or null when the speech
  // is too short to tell.
  async voice(pcm: Uint8Array): Promise<Float32Array | null> {
    const samples = speechIn(pcm);
    return samples && (await embed(samples));
  }
}
