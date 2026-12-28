import type { Response, ResponseStreamEvent } from "openai/resources/responses/responses";

// How long OpenAI may take to say the first thing about a request, and then
// between two events. It says response.created at once.
const FIRST_EVENT_MS = 5_000;
const NEXT_EVENT_MS = 30_000;

// The Responses API over one WebSocket that stays open for several requests
// (https://developers.openai.com/api/docs/guides/websocket-mode). It answers
// sooner than HTTP, and is only a faster way: a caller that gets null, or an
// error, sends the same request over HTTP.
export class ResponsesSocket {
  private ws: WebSocket | null = null;
  private connecting = false;
  // Set by close(): nothing is opened any more.
  private closed = false;
  // Fails the request that runs now.
  private fail: ((why: Error) => void) | null = null;

  constructor(
    private readonly apiKey: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  // Connects, unless it is connected. Nobody waits for it: a request that
  // comes before it is open goes over HTTP.
  async open(): Promise<void> {
    if (this.ws || this.connecting || this.closed) return;
    this.connecting = true;
    try {
      const response = await this.fetcher("https://api.openai.com/v1/responses", {
        headers: { Upgrade: "websocket", Authorization: `Bearer ${this.apiKey}` },
      });
      const ws = response.webSocket;
      if (!ws) throw new Error(`${response.status} ${(await response.text()).slice(0, 200)}`);
      ws.accept();
      if (this.closed) return ws.close(1000);
      ws.addEventListener("close", (event) => this.lost(ws, `closed: ${event.code} ${event.reason}`));
      ws.addEventListener("error", () => this.lost(ws, "failed"));
      this.ws = ws;
    } catch (e) {
      console.warn({ llmSocket: "not connected", error: e instanceof Error ? e.message : String(e) });
    } finally {
      this.connecting = false;
    }
  }

  // Sends the body of a request and resolves to its response, with onDelta
  // getting the text as it is written. Null when the socket is not open or
  // runs another request, which would hold this one up.
  request(body: object, onDelta?: (text: string) => void): Promise<Response> | null {
    const ws = this.ws;
    if (!ws || this.fail) return null;
    return new Promise<Response>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const wait = (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => this.lost(ws, `silent for ${ms}ms`), ms);
      };
      const end = () => {
        clearTimeout(timer);
        ws.removeEventListener("message", onMessage);
        this.fail = null;
      };
      const onMessage = (message: MessageEvent) => {
        wait(NEXT_EVENT_MS);
        try {
          const event = JSON.parse(String(message.data)) as ResponseStreamEvent;
          if (event.type === "response.output_text.delta") onDelta?.(event.delta);
          else if (event.type === "response.completed" || event.type === "response.incomplete") {
            end();
            resolve(event.response);
            if (this.closed) this.drop(ws);
          } else if (event.type === "response.failed" || event.type === "error") {
            // The next one gets a new connection, whatever this one had.
            this.lost(ws, JSON.stringify(event.type === "error" ? event : event.response.error).slice(0, 200));
          }
        } catch (e) {
          this.lost(ws, String(e));
        }
      };
      this.fail = (why) => {
        end();
        reject(why);
      };
      ws.addEventListener("message", onMessage);
      wait(FIRST_EVENT_MS);
      try {
        ws.send(JSON.stringify({ type: "response.create", ...body }));
      } catch (e) {
        this.lost(ws, String(e));
      }
    });
  }

  // Closes the connection, after the request that runs now: the LLM finishes a
  // reply even when the nui went away.
  close(): void {
    this.closed = true;
    if (this.ws && !this.fail) this.drop(this.ws);
  }

  private lost(ws: WebSocket, why: string): void {
    if (this.ws !== ws) return;
    if (this.fail) console.warn({ llmSocket: "lost", why });
    this.drop(ws);
    this.fail?.(new Error(`LLM WebSocket ${why}`));
  }

  private drop(ws: WebSocket): void {
    this.ws = null;
    try {
      ws.close(1000);
    } catch {
      // It was closed already.
    }
  }
}
