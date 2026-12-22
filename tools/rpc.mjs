#!/usr/bin/env node
// Calls a method of ぬいRPC (GET /v1/rpc, docs/rpc.md) like the nui does, and
// prints every frame that comes back with the ms from the call. With --repeat
// it makes the call that many times over the same socket, so that the time of
// a call on a reused connection shows.
// Usage: tools/rpc.mjs ping
//        tools/rpc.mjs ask "しりとりで りんご のつぎ"
//        tools/rpc.mjs fix "かぞえて" "puts(x)" "undefined local variable or method 'x' (NameError)"
//        tools/rpc.mjs said "きみの/かち。" "また/あそぼーね。"
//        tools/rpc.mjs --repeat 3 ask "ごではじまることば"
const args = process.argv.slice(2);
let repeat = 1;
if (args[0] === "--repeat") {
  args.shift();
  repeat = Number(args.shift());
  if (!Number.isSafeInteger(repeat) || repeat < 1) usage();
}
const [method, ...rest] = args;

function usage() {
  console.error("usage: tools/rpc.mjs [--repeat N] ping | ask QUESTION | fix TRANSCRIPT CODE ERROR | said LINE...");
  process.exit(2);
}

// The params of each method, and whether it is a notification.
function request() {
  switch (method) {
    case "ping":
      return { params: undefined };
    case "ask":
      if (rest.length !== 1) usage();
      return { params: { question: rest[0] } };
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

const { params, notification } = request();
const server = (process.env.NUI_SERVER ?? "http://localhost:8787").replace(/^http/, "ws");
const opened = Date.now();
const ws = new WebSocket(`${server}/v1/rpc?v=1`);
ws.binaryType = "arraybuffer";
let nextId = 1;
// The id of the call waiting for its reply, and when it was sent.
let waiting = null;
let sent = 0;
let done = 0;

function call() {
  const frame = { method, ...(params ? { params } : {}) };
  if (notification) {
    ws.send(JSON.stringify(frame));
    console.error(`sent ${method} as a notification`);
    // A notification has no reply: a ping tells that the server has read it.
    send("ping");
    return;
  }
  send(method, frame);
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

ws.addEventListener("message", (event) => {
  if (typeof event.data !== "string") {
    console.error(`binary ${event.data.byteLength} bytes`);
    return;
  }
  const frame = JSON.parse(event.data);
  const ms = Date.now() - sent;
  console.log(event.data);
  if (frame.method !== undefined || frame.id !== waiting) return;
  console.error(`${frame.error ? "error" : "reply"} in ${ms}ms`);
  done += 1;
  if (frame.error) process.exitCode = 1;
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
