#!/usr/bin/env node
// Streams the PCM in a 16kHz/16bit/mono WAV file to /v1/live at real-time speed,
// like the device does, and prints the reply. It sends "end" only after the
// whole file, so a reply before that shows that the server heard the speech end.
// Usage: tools/live.mjs sample.wav
import { readFileSync } from "node:fs";

const server = (process.env.NUI_SERVER ?? "http://localhost:8787").replace(/^http/, "ws");
const pcm = readFileSync(process.argv[2] ?? "").subarray(44);
const ws = new WebSocket(`${server}/v1/live?rate=16000`);
let started = 0;

ws.addEventListener("open", async () => {
  started = Date.now();
  for (let i = 0; i < pcm.length && ws.readyState === WebSocket.OPEN; i += 3200) {
    ws.send(pcm.subarray(i, i + 3200));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (ws.readyState === WebSocket.OPEN) {
    console.error(`sent the whole ${pcm.length / 32}ms, sending end`);
    ws.send("end");
  }
});
// The speech comes first as {"partial": true, "speech"}, and then the whole reply.
ws.addEventListener("message", (event) => {
  const partial = JSON.parse(event.data).partial;
  console.error(`${partial ? "speech" : "reply"} ${Date.now() - started}ms after the first audio`);
  console.log(event.data);
  if (!partial) ws.close();
});
ws.addEventListener("error", (event) => {
  console.error(event.message ?? "WebSocket error");
  process.exitCode = 1;
});
