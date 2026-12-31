// Computes what tells a voice from others in 16kHz mono 16-bit PCM, or null
// when the speech is too short to tell.
export type VoiceReader = (pcm: Uint8Array) => Promise<Float32Array | null>;

// Asks the Worker of speaker-identification/. wrangler does not write the
// methods of another Worker in the type of a binding.
export function speakerIdentificationReader(binding: Fetcher): { readVoice: VoiceReader; warmVoice: () => Promise<void> } {
  const service = binding as unknown as { voice(pcm: Uint8Array): Promise<Float32Array | null>; warm(): Promise<void> };
  return { readVoice: (pcm) => service.voice(pcm), warmVoice: () => service.warm() };
}
