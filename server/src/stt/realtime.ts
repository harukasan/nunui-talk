// The Realtime API in transcription mode.

// The Realtime API takes PCM at 24kHz only.
export const REALTIME_RATE = 24000;

// How long gpt-live-transcribe may wait for more audio before it writes.
export type LiveDelay = "minimal" | "low" | "medium" | "high" | "xhigh";

export async function connect(apiKey: string, fetcher: typeof fetch = fetch): Promise<WebSocket> {
  const response = await fetcher("https://api.openai.com/v1/realtime?intent=transcription", {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${apiKey}` },
  });
  const ws = response.webSocket;
  if (!ws) {
    throw new Error(`Realtime API did not accept the WebSocket: ${response.status} ${await response.text()}`);
  }
  ws.accept();
  return ws;
}

export function base64(bytes: Uint8Array): string {
  let binary = "";
  // String.fromCharCode takes the bytes as arguments, so go in slices.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
