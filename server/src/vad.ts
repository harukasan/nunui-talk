import { base64, connect, REALTIME_RATE } from "./live-stt";
import { PcmResampler } from "./resample";

// Tells when the speaker has stopped, from the PCM as it arrives.
export interface EndDetector {
  append(pcm: Uint8Array): void;
  close(): void;
}

export type EndDetectorFactory = (rate: number, onEnd: () => void) => EndDetector;

// Uses the voice activity detection of the Realtime API, without its
// transcription: the whole recording goes to gpt-transcribe, which hears better.
// If the Realtime API is not reachable, only the device's tap ends the speech.
export function realtimeEndDetector(apiKey: string, silenceMs: number): EndDetectorFactory {
  return (rate, onEnd) => {
    const resampler = new PcmResampler(rate, REALTIME_RATE);
    // PCM that arrives while connecting.
    const queued: Uint8Array[] = [];
    let ws: WebSocket | null = null;
    let closed = false;
    let spoke = false;

    const send = (socket: WebSocket, pcm: Uint8Array) => {
      const out = resampler.push(pcm);
      const audio = base64(new Uint8Array(out.buffer, out.byteOffset, out.byteLength));
      socket.send(JSON.stringify({ type: "input_audio_buffer.append", audio }));
    };

    connect(apiKey)
      .then((socket) => {
        if (closed) {
          socket.close();
          return;
        }
        socket.addEventListener("message", (event) => {
          const message = JSON.parse(String(event.data));
          switch (message.type) {
            case "input_audio_buffer.speech_started":
              spoke = true;
              break;
            case "input_audio_buffer.speech_stopped":
              // Silence before any speech is not the end.
              if (spoke) onEnd();
              break;
            case "error":
              console.warn({ vad: message.error?.message ?? message });
              break;
          }
        });
        socket.send(
          JSON.stringify({
            type: "session.update",
            session: {
              type: "transcription",
              audio: {
                input: {
                  format: { type: "audio/pcm", rate: REALTIME_RATE },
                  turn_detection: { type: "server_vad", silence_duration_ms: silenceMs },
                },
              },
            },
          }),
        );
        for (const pcm of queued) send(socket, pcm);
        queued.length = 0;
        ws = socket;
      })
      .catch((e) => console.warn({ vad: e instanceof Error ? e.message : String(e) }));

    return {
      append(pcm) {
        if (closed) return;
        if (ws) send(ws, pcm);
        else queued.push(pcm);
      },
      close() {
        closed = true;
        ws?.close();
      },
    };
  };
}
