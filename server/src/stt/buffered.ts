import { pcmToWav } from "./audio";
import { AudioTooLarge, type StreamTranscriber } from "./streaming";
import type { Transcriber } from "./transcriber";

// Waits for the whole recording and transcribes it as a WAV file. It takes the
// time of one file transcription after the device stops, but gpt-transcribe
// hears short numbers such as "81かける9は" that gpt-live-transcribe often gets wrong.
export function bufferedTranscriber(transcribe: Transcriber): StreamTranscriber {
  return async (body, rate, maxBytes, timings) => {
    const started = Date.now();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of body) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new AudioTooLarge(`audio must be at most ${maxBytes} bytes`);
      chunks.push(chunk);
    }
    const uploaded = Date.now();
    timings.record("upload", uploaded - started);
    if (size === 0) return "";

    const pcm = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      pcm.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const transcript = await transcribe(pcmToWav(pcm.buffer, rate, 1));
    timings.record("stt", Date.now() - uploaded);
    return transcript;
  };
}
