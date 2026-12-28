import { errorFrame, type Frame, MAX_FRAME_BYTES, notifyFrame, parseFrame, resultFrame, RpcError, type RpcErrorName } from "./protocol";

// Where the session sends its frames: a WebSocket, or a fake in the tests.
export interface RpcTransport {
  send(frame: string | Uint8Array): void;
  close(code: number, reason: string): void;
}

// The binary frames that follow a call with "bytes" or "stream".
export interface IncomingAttachment {
  // The "bytes" value; null for "stream": true.
  readonly length: number | null;
  // Data that came before these are set is kept and given when they are.
  onData: ((chunk: Uint8Array) => void) | null;
  // Called once: why is the "why" of "end", undefined when "bytes" were all received.
  onEnd: ((why: string | undefined) => void) | null;
  // Sends "cancel" once; the data until "end" is dropped.
  cancel(): void;
}

export interface RpcCall {
  // Null for a notification.
  id: number | null;
  method: string;
  params: unknown;
  incoming: IncomingAttachment | null;
  // Sends a notification about this call, with its id in the params. False
  // when the connection had closed, and nothing was sent.
  notify(method: string, params?: object): boolean;
  // Runs `run` once the result of this call was sent, and never when the
  // connection closed before it.
  afterResult(run: () => void): void;
  // Aborted when the socket closes.
  signal: AbortSignal;
}

// A result with bytes attached, sent after it in binary frames.
export class RpcAttached {
  constructor(
    readonly result: object | undefined,
    readonly bytes: Uint8Array,
  ) {}
}

// Returns the result, or throws RpcError.
export type RpcMethod = (call: RpcCall) => Promise<object | RpcAttached | void>;

export interface RpcClock {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

export interface RpcSessionOptions {
  // Closes after this long without a frame while no call is running.
  idleMs: number;
  // Closes when a call has ended after this long since the connection opened.
  maxMs: number;
  // Closes when this many calls have ended.
  maxCalls: number;
  // Closes when a call has ended after the calls have sent this many requests
  // out of Cloudflare, counted by `subrequests`. The rest of the invocation's
  // limit (50 on Workers Free) is left for the calls that are still running.
  maxSubrequests?: number;
  subrequests?: () => number;
  // The methods that run only as notifications. The others run only as calls.
  notifications?: ReadonlySet<string>;
  clock?: RpcClock;
}

// The most bytes an attachment keeps for a method that has not started to
// read it. More is cancelled, so that a call cannot fill the memory.
export const MAX_KEPT_BYTES = 256 * 1024;

const realClock: RpcClock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

// One connection of ぬいRPC, without the WebSocket: it reads the frames, runs
// the methods side by side, and sends what they return.
export class RpcSession {
  private readonly clock: RpcClock;
  private incoming: Incoming | null = null;
  private running = 0;
  private calls = 0;
  // Set when a limit is reached: no new calls, and closed once the running ones end.
  private closing: string | null = null;
  private isClosed = false;
  private readonly aborts = new Set<AbortController>();
  private idleTimer: unknown = null;
  // The calls whose results had attachments, until the nui cancels them.
  // At most one for each call, so RPC_MAX_CALLS bounds it.
  private readonly sentAttachments = new Set<number>();
  private readonly maxTimer: unknown;
  private settle: () => void = () => {};
  // Resolves when the connection has closed.
  readonly done = new Promise<void>((resolve) => {
    this.settle = resolve;
  });

  constructor(
    private readonly transport: RpcTransport,
    private readonly methods: Record<string, RpcMethod>,
    private readonly options: RpcSessionOptions,
  ) {
    this.clock = options.clock ?? realClock;
    this.armIdle();
    this.maxTimer = this.clock.setTimeout(() => this.closeWhenDone("max time"), options.maxMs);
  }

  text(data: string): void {
    if (this.isClosed) return;
    this.armIdle();
    const frame = parseFrame(data);
    switch (frame.kind) {
      case "call":
        return this.call(frame);
      case "notify":
        return this.notification(frame);
      case "bad_call":
        return this.reject(frame.id, frame.attached, "bad_params", frame.message);
      case "result":
      case "error":
        // The server makes no calls yet, so nothing waits for these.
        return console.warn({ rpc: "dropped", reason: `${frame.kind} for no call`, id: frame.id });
      case "unreadable":
        return console.warn({ rpc: "dropped", reason: frame.reason });
    }
  }

  binary(data: Uint8Array): void {
    if (this.isClosed) return;
    this.armIdle();
    if (!this.incoming) {
      console.warn({ rpc: "dropped", reason: "binary frame with no open attachment", bytes: data.byteLength });
      return;
    }
    if (data.byteLength > MAX_FRAME_BYTES) {
      // Counted, so that an attachment of "bytes" still ends, but not given.
      console.warn({ rpc: "cancelled", reason: "binary frame over the limit", id: this.incoming.id, bytes: data.byteLength });
      this.incoming.cancel();
    }
    this.incoming.data(data);
  }

  // The socket has closed: what is running is aborted and nothing more is sent.
  closed(): void {
    if (this.isClosed) return;
    this.isClosed = true;
    for (const abort of this.aborts) abort.abort();
    this.clock.clearTimeout(this.idleTimer);
    this.clock.clearTimeout(this.maxTimer);
    this.incoming = null;
    this.settle();
  }

  private call(frame: Extract<Frame, { kind: "call" }>): void {
    const { id, method } = frame;
    const attached = frame.attachment !== null;
    this.checkSubrequests();
    if (this.closing) return this.reject(id, attached, "busy", `the connection is closing (${this.closing})`);
    if (!this.isMethod(method) || this.isNotification(method)) return this.reject(id, attached, "unknown_method", method);
    if (attached && this.incoming) {
      return this.reject(id, attached, "busy", `the attachment of call ${this.incoming.id} is still open`);
    }
    this.calls += 1;
    if (this.calls >= this.options.maxCalls) this.closing = "max calls";
    let incoming: Incoming | null = null;
    if (frame.attachment) {
      incoming = new Incoming(id, "bytes" in frame.attachment ? frame.attachment.bytes : null, () => {
        this.send(notifyFrame("cancel", { id }));
      });
      incoming.closed = () => {
        if (this.incoming === incoming) this.incoming = null;
      };
      this.incoming = incoming;
      incoming.check();
    }
    this.run(id, method, frame.params, incoming);
  }

  private notification(frame: Extract<Frame, { kind: "notify" }>): void {
    const { method, params } = frame;
    if (method === "end") return this.end(params);
    if (method === "cancel") return this.cancelled(params);
    if (!this.isMethod(method) || !this.isNotification(method)) {
      return console.warn({ rpc: "dropped", reason: `unknown notification ${method}` });
    }
    if (this.closing) return console.warn({ rpc: "dropped", reason: `notification ${method} while closing` });
    this.run(null, method, params, null);
  }

  // Only the methods given, not what every object has, such as toString.
  private isMethod(method: string): boolean {
    return Object.hasOwn(this.methods, method);
  }

  private isNotification(method: string): boolean {
    return this.options.notifications?.has(method) ?? false;
  }

  // Refuses a call. When it said that an attachment follows, the nui is told
  // to stop sending it first, as when a method returns early.
  // Binary frames carry no id, so while another attachment is open, the
  // frames of the two cannot be told apart: the open one is cancelled too.
  private reject(id: number, attached: boolean, error: RpcErrorName, message: string): void {
    if (attached) this.incoming?.cancel();
    if (attached) this.send(notifyFrame("cancel", { id }));
    this.send(errorFrame(id, error, message));
  }

  // The server sends an attachment whole at once, so a cancel comes after the
  // last frame: "end" tells the nui that nothing more of it follows.
  private cancelled(params: unknown): void {
    const { id } = (params ?? {}) as { id?: unknown };
    if (typeof id !== "number" || !this.sentAttachments.delete(id)) {
      return console.warn({ rpc: "dropped", reason: "cancel for no attachment", id });
    }
    this.send(notifyFrame("end", { id, why: "cancel" }));
  }

  private end(params: unknown): void {
    const { id, why } = (params ?? {}) as { id?: unknown; why?: unknown };
    if (!this.incoming || this.incoming.id !== id) {
      return console.warn({ rpc: "dropped", reason: "end for no open attachment", id });
    }
    this.incoming.end(typeof why === "string" ? why : undefined);
  }

  private run(id: number | null, method: string, params: unknown, incoming: Incoming | null): void {
    const abort = new AbortController();
    this.aborts.add(abort);
    this.running += 1;
    const afterResult: (() => void)[] = [];
    const call: RpcCall = {
      id,
      method,
      params,
      incoming,
      notify: (name, more) => this.send(notifyFrame(name, { id, ...more })),
      afterResult: (run) => afterResult.push(run),
      signal: abort.signal,
    };
    void (async () => {
      let reply: string | null = null;
      // Whether reply is the result, not an error.
      let result = false;
      let attached: Uint8Array | null = null;
      try {
        const returned = await this.methods[method](call);
        if (id !== null && returned instanceof RpcAttached) {
          reply = resultFrame(id, returned.result, returned.bytes.byteLength);
          attached = returned.bytes;
        } else if (id !== null) {
          reply = resultFrame(id, returned ?? undefined);
        }
        result = reply !== null;
      } catch (e) {
        if (id === null) {
          console.warn({ rpc: method, message: e instanceof Error ? e.message : String(e) });
        } else if (e instanceof RpcError) {
          reply = errorFrame(id, e.error, e.message);
        } else {
          console.error(e);
          reply = errorFrame(id, "failed", e instanceof Error ? e.message : String(e));
        }
      } finally {
        // The method no longer reads what the nui still sends, so the nui
        // stops sending before it gets the reply.
        if (incoming && !incoming.isEnded) incoming.cancel();
        if (reply && this.send(reply) && result) for (const run of afterResult) run();
        if (attached && !this.isClosed) this.sendAttached(id as number, attached);
        this.aborts.delete(abort);
        this.running -= 1;
        // The nui closes the connection some time after its last call.
        this.armIdle();
        this.checkSubrequests();
        this.closeIfDone();
      }
    })();
  }

  // Takes no more calls once the calls have sent out maxSubrequests requests.
  private checkSubrequests(): void {
    const { maxSubrequests, subrequests } = this.options;
    if (maxSubrequests !== undefined && subrequests && subrequests() >= maxSubrequests) {
      this.closing ??= "max subrequests";
    }
  }

  // All of it at once, in frames of MAX_FRAME_BYTES: nothing else is sent in
  // between, so no two attachments from the server are ever open together.
  private sendAttached(id: number, bytes: Uint8Array): void {
    for (let start = 0; start < bytes.byteLength; start += MAX_FRAME_BYTES) {
      this.send(bytes.subarray(start, start + MAX_FRAME_BYTES));
    }
    this.sentAttachments.add(id);
  }

  // False when the connection had closed, and the frame was dropped.
  private send(frame: string | Uint8Array): boolean {
    if (this.isClosed) return false;
    this.transport.send(frame);
    return true;
  }

  private armIdle(): void {
    if (this.isClosed) return;
    this.clock.clearTimeout(this.idleTimer);
    this.idleTimer = this.clock.setTimeout(() => {
      // A call that runs long, such as the LLM writing code, is not idle.
      if (this.running > 0) return this.armIdle();
      this.close("idle");
    }, this.options.idleMs);
  }

  private closeWhenDone(reason: string): void {
    this.closing ??= reason;
    this.closeIfDone();
  }

  private closeIfDone(): void {
    if (this.closing && this.running === 0) this.close(this.closing);
  }

  private close(reason: string): void {
    if (this.isClosed) return;
    console.log({ rpc: "close", reason, calls: this.calls });
    this.transport.close(1000, reason);
    this.closed();
  }
}

// The open attachment of a call.
class Incoming implements IncomingAttachment {
  private received = 0;
  private kept: Uint8Array[] = [];
  private keptBytes = 0;
  private dataHandler: ((chunk: Uint8Array) => void) | null = null;
  private endHandler: ((why: string | undefined) => void) | null = null;
  // Set once the attachment ended: [why].
  private ending: [string | undefined] | null = null;
  private endGiven = false;
  private cancelled = false;
  // Called once when no more frames belong to this attachment.
  closed: () => void = () => {};

  constructor(
    readonly id: number,
    readonly length: number | null,
    private readonly sendCancel: () => void,
  ) {}

  get isEnded(): boolean {
    return this.ending !== null;
  }

  get onData() {
    return this.dataHandler;
  }

  set onData(handler: ((chunk: Uint8Array) => void) | null) {
    this.dataHandler = handler;
    if (!handler) return;
    const kept = this.kept;
    this.kept = [];
    this.keptBytes = 0;
    for (const chunk of kept) {
      // The handler may cancel: what it has not read yet is dropped.
      if (this.cancelled) break;
      handler(chunk);
    }
    this.giveEnd();
  }

  get onEnd() {
    return this.endHandler;
  }

  set onEnd(handler: ((why: string | undefined) => void) | null) {
    this.endHandler = handler;
    this.giveEnd();
  }

  cancel(): void {
    if (this.cancelled || this.ending) return;
    this.cancelled = true;
    this.kept = [];
    this.keptBytes = 0;
    this.sendCancel();
  }

  // Ends an attachment of no bytes at once.
  check(): void {
    if (this.length !== null && this.received >= this.length) this.finish(undefined);
  }

  data(chunk: Uint8Array): void {
    let part = chunk;
    if (this.length !== null) {
      const left = this.length - this.received;
      if (part.byteLength > left) {
        console.warn({ rpc: "dropped", reason: "more bytes than the attachment has", id: this.id, extra: part.byteLength - left });
        part = part.subarray(0, left);
      }
    }
    this.received += part.byteLength;
    if (!this.cancelled) {
      if (this.dataHandler) {
        this.dataHandler(part);
      } else {
        this.kept.push(part);
        this.keptBytes += part.byteLength;
        if (this.keptBytes > MAX_KEPT_BYTES) {
          console.warn({ rpc: "cancelled", reason: "attachment not read", id: this.id, bytes: this.keptBytes });
          this.cancel();
        }
      }
    }
    this.check();
  }

  end(why: string | undefined): void {
    this.finish(why);
  }

  private finish(why: string | undefined): void {
    if (this.ending) return;
    this.ending = [why];
    this.closed();
    this.giveEnd();
  }

  // The end goes after the data that came before it.
  private giveEnd(): void {
    if (!this.ending || this.endGiven || !this.endHandler) return;
    if (this.kept.length > 0 && !this.cancelled) return;
    this.endGiven = true;
    this.endHandler(this.ending[0]);
  }
}
