import { afterEach, describe, expect, it, vi } from "vitest";
import { ResponsesSocket } from "../src/clients/openai/socket";

// OpenAI's side of each connection that the socket made.
function openAI() {
  const servers: WebSocket[] = [];
  const received: Record<string, unknown>[] = [];
  const fetcher = vi.fn(async (_input: unknown, _init?: RequestInit) => {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    server.addEventListener("message", (e) => received.push(JSON.parse(String(e.data))));
    servers.push(server);
    return new Response(null, { status: 101, webSocket: client });
  });
  const say = (event: object, at = servers.length - 1) => servers[at].send(JSON.stringify(event));
  return { fetcher: fetcher as unknown as typeof fetch, calls: fetcher, servers, received, say };
}

const completed = (id: string) => ({ type: "response.completed", response: { id, output: [] } });

afterEach(() => void vi.useRealTimers());

describe("ResponsesSocket", () => {
  it("sends the requests over one connection", async () => {
    const { fetcher, calls, received, say } = openAI();
    const socket = new ResponsesSocket("key", fetcher);
    expect(socket.request({})).toBeNull();
    await Promise.all([socket.open(), socket.open()]);
    const onDelta = vi.fn();
    const first = socket.request({ model: "m" }, onDelta);
    // Busy, so the caller goes over HTTP.
    expect(socket.request({ model: "other" })).toBeNull();
    say({ type: "response.output_text.delta", delta: "う" });
    say(completed("r1"));
    expect(await first).toEqual({ id: "r1", output: [] });
    expect(onDelta).toHaveBeenCalledExactlyOnceWith("う");
    await socket.open();
    const second = socket.request({ model: "m", previous_response_id: "r1" });
    say(completed("r2"));
    expect(await second).toMatchObject({ id: "r2" });
    expect(received).toEqual([
      { type: "response.create", model: "m" },
      { type: "response.create", model: "m", previous_response_id: "r1" },
    ]);
    expect(calls).toHaveBeenCalledOnce();
    expect(new Headers(calls.mock.calls[0][1]?.headers).get("authorization")).toBe("Bearer key");
  });

  it("fails the request and connects again after an error or a close", async () => {
    const { fetcher, calls, servers, say } = openAI();
    const socket = new ResponsesSocket("key", fetcher);
    await socket.open();
    const refused = socket.request({});
    say({ type: "error", code: "websocket_connection_limit_reached", message: "60 minutes" });
    await expect(refused).rejects.toThrow("websocket_connection_limit_reached");
    expect(socket.request({})).toBeNull();
    await socket.open();
    const cut = socket.request({});
    servers[1].close(1011, "bye");
    await expect(cut).rejects.toThrow("closed: 1011 bye");
    await socket.open();
    expect(calls).toHaveBeenCalledTimes(3);
  });

  it("gives up a connection that says nothing", async () => {
    const { fetcher } = openAI();
    const socket = new ResponsesSocket("key", fetcher);
    await socket.open();
    vi.useFakeTimers();
    const silent = expect(socket.request({})).rejects.toThrow("silent for 5000ms");
    await vi.advanceTimersByTimeAsync(5000);
    await silent;
    expect(socket.request({})).toBeNull();
  });

  it("closes after the request that runs, and does not open again", async () => {
    const { fetcher, calls, servers, say } = openAI();
    const socket = new ResponsesSocket("key", fetcher);
    await socket.open();
    const gone = new Promise((resolve) => servers[0].addEventListener("close", resolve));
    const last = socket.request({});
    socket.close();
    say(completed("r"));
    expect(await last).toMatchObject({ id: "r" });
    await gone;
    await socket.open();
    expect(calls).toHaveBeenCalledOnce();
  });

  it("stays on HTTP when OpenAI does not accept it", async () => {
    const socket = new ResponsesSocket("key", (async () => new Response("no", { status: 401 })) as typeof fetch);
    await socket.open();
    expect(socket.request({})).toBeNull();
  });
});
