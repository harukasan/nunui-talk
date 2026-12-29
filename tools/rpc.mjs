#!/usr/bin/env node
// Calls a method of ぬいRPC (GET /v1/rpc, docs/rpc.md) like the nui does, and
// prints every frame that comes back with the ms from the call. With --repeat
// it makes the call that many times over the same socket, so that the time of
// a call on a reused connection shows.
// talk and hear stream the PCM in a 16kHz/16bit/mono WAV file at real-time
// speed, and send "end" only after the whole file, so a "cancel" before that
// shows that the server heard the speech end.
// Usage: tools/rpc.mjs ping
//        tools/rpc.mjs talk sample.wav
//        tools/rpc.mjs hear sample.wav [choice ...]
//        tools/rpc.mjs think "じゃんけんがしたい"
//        tools/rpc.mjs ask "しりとりで りんご のつぎ"
//        tools/rpc.mjs web_search "あしたの東京の天気"
//        tools/rpc.mjs web_search "雑学の三択クイズ" '{"question":"問題文","answer":"正しい答え"}' 3
//        tools/rpc.mjs fix "かぞえて" "puts(x)" "undefined local variable or method 'x' (NameError)"
//        tools/rpc.mjs said "きみの/かち。" "また/あそぼーね。"
//        tools/rpc.mjs --repeat 3 hear sample.wav ぐー ちょき ぱー
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
let repeat = 1;
if (args[0] === "--repeat") {
  args.shift();
  repeat = Number(args.shift());
  if (!Number.isSafeInteger(repeat) || repeat < 1) usage();
}
const [method, ...rest] = args;

function usage() {
  console.error(
    "usage: tools/rpc.mjs [--repeat N] ping | talk WAV | hear WAV [CHOICE...] | think TEXT | ask QUESTION | web_search QUESTION [FIELDS_JSON [COUNT]] | fix TRANSCRIPT CODE ERROR | said LINE...",
  );
  process.exit(2);
}

// The params of each method, and whether it is a notification.
function request() {
  switch (method) {
    case "ping":
      return { params: undefined };
    case "talk":
      if (rest.length !== 1) usage();
      return { params: { rate: 16000 }, wav: rest[0] };
    case "hear":
      if (rest.length < 1) usage();
      return { params: rest.length > 1 ? { rate: 16000, choices: rest.slice(1) } : { rate: 16000 }, wav: rest[0] };
    case "think":
      if (rest.length !== 1) usage();
      return { params: { text: rest[0] } };
    case "ask":
      if (rest.length !== 1) usage();
      return { params: { question: rest[0] } };
    case "web_search":
      if (rest.length < 1 || rest.length > 3) usage();
      return {
        params: {
          question: rest[0],
          ...(rest[1] ? { fields: JSON.parse(rest[1]) } : {}),
          ...(rest[2] ? { count: Number(rest[2]) } : {}),
        },
      };
    case "fix":
      if (rest.length !== 3) usage();
      return { params: { transcript: rest[0], code: rest[1], error: rest[2] } };
    case "said":
      if (rest.length === 0) usage();
      return { params: { said: rest }, notification: true };
    default:
      usage();
  }
}

const { params, notification, wav } = request();
// The PCM after the 44-byte header.
const pcm = wav ? readFileSync(wav).subarray(44) : null;
const server = (process.env.NUI_SERVER ?? "http://localhost:8787").replace(/^http/, "ws");
const opened = Date.now();
const ws = new WebSocket(`${server}/v1/rpc?v=1`);
ws.binaryType = "arraybuffer";
let nextId = 1;
// The id of the call waiting for its reply, and when it was sent.
let waiting = null;
let sent = 0;
let done = 0;
// The audio of the last call, until its "end" has been sent.
let streaming = Promise.resolve();

function call() {
  const frame = { method, ...(params ? { params } : {}) };
  if (notification) {
    ws.send(JSON.stringify(frame));
    console.error(`sent ${method} as a notification`);
    // A notification has no reply: a ping tells that the server has read it.
    send("ping");
    return;
  }
  if (!pcm) {
    send(method, frame);
    return;
  }
  send(method, { ...frame, stream: true });
  streaming = stream(waiting);
}

// The id whose audio the server cancelled.
let cancelled = null;

async function stream(id) {
  const started = Date.now();
  for (let i = 0; i < pcm.length; i += 3200) {
    if (cancelled === id || ws.readyState !== WebSocket.OPEN) break;
    ws.send(pcm.subarray(i, i + 3200));
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (ws.readyState !== WebSocket.OPEN) return;
  if (cancelled === id) {
    console.error(`cancel ${Date.now() - started}ms after the first audio`);
    ws.send(JSON.stringify({ method: "end", params: { id, why: "server" } }));
  } else {
    console.error(`sent the whole ${pcm.length / 32}ms, sending end`);
    ws.send(JSON.stringify({ method: "end", params: { id } }));
  }
}

function send(name, frame = { method: name }) {
  const id = nextId;
  // The nui's calls have odd ids.
  nextId += 2;
  waiting = id;
  sent = Date.now();
  ws.send(JSON.stringify({ id, ...frame }));
}

ws.addEventListener("open", () => {
  console.error(`connected in ${Date.now() - opened}ms`);
  call();
});

ws.addEventListener("message", async (event) => {
  if (typeof event.data !== "string") {
    console.error(`binary ${event.data.byteLength} bytes`);
    return;
  }
  const frame = JSON.parse(event.data);
  const ms = Date.now() - sent;
  console.log(event.data);
  if (frame.method === "cancel") cancelled = frame.params?.id;
  if (frame.method !== undefined || frame.id !== waiting) return;
  console.error(`${frame.error ? "error" : "reply"} in ${ms}ms`);
  done += 1;
  if (frame.error) process.exitCode = 1;
  // The server may reply before the nui has sent "end" for the audio: the
  // next call's audio must not start before it.
  await streaming;
  if (done < repeat) call();
  else ws.close(1000, "done");
});

ws.addEventListener("close", (event) => {
  if (done < repeat) {
    console.error(`closed by the server: ${event.code} ${event.reason}`);
    process.exitCode = 1;
  }
});

ws.addEventListener("error", (event) => {
  console.error(event.message ?? "WebSocket error");
  process.exitCode = 1;
});
