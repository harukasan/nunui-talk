import { error } from "../http";
import type { Transcriber } from "../stt/transcriber";
import type { EndDetectorFactory } from "./end-detector";
import { LiveTurn, type LiveTurnOptions } from "./turn";

export interface LiveSocketOptions {
  maxBytes: number;
  transcribe: Transcriber;
  detectEnd: EndDetectorFactory;
  reply: LiveTurnOptions["reply"];
  heard?: LiveTurnOptions["heard"];
  // Gets the text messages other than "end", with the turn.
  text?: (text: string, turn: LiveTurn) => void;
  // Gets each message once the socket took it.
  sent?: (message: object, last: boolean) => void;
  // Gets why the turn ended, after the 101 response.
  done: (ended: string) => void;
  waitUntil?: (promise: Promise<unknown>) => void;
}

// Accepts a WebSocket and runs a LiveTurn over it. The device sends PCM as
// binary messages and "end:<why>" when it ends the speech, and the last
// message of the turn closes the socket.
export function acceptLiveTurn(request: Request, options: LiveSocketOptions): Response {
  const { pathname, searchParams } = new URL(request.url);
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return error(426, `${pathname} takes a WebSocket`);
  }
  const rate = Number(searchParams.get("rate") ?? 16000);
  if (!(rate > 0)) return error(400, "rate must be a positive number");
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  const turn = new LiveTurn(
    {
      rate,
      maxBytes: options.maxBytes,
      transcribe: options.transcribe,
      reply: options.reply,
      heard: options.heard,
      send: (message, last) => {
        server.send(JSON.stringify(message));
        options.sent?.(message, last);
        if (last) server.close(1000, "replied");
      },
    },
    options.detectEnd,
  );
  // Binary messages may come as a Blob, which is read asynchronously, so
  // keep the order: "end" must not overtake the audio before it.
  let received = Promise.resolve();
  server.addEventListener("message", (event) => {
    const data = event.data as string | ArrayBuffer | Blob;
    received = received
      .then(async () => {
        if (typeof data !== "string") {
          turn.audio(new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data));
        } else if (data === "end" || data.startsWith("end:")) {
          // "end:tap" or "end:max" says why the device ended it, for the logs.
          void turn.end(data === "end" ? "device" : data.slice(4));
        } else {
          options.text?.(data, turn);
        }
      })
      .catch((e) => console.warn({ path: pathname, message: e instanceof Error ? e.message : String(e) }));
  });
  server.addEventListener("close", () => turn.abort());
  // The turn goes on after the 101 response.
  options.waitUntil?.(turn.done.then(options.done));
  return new Response(null, { status: 101, webSocket: client });
}
