import { describe, expect, it, vi } from "vitest";
import { RpcError } from "../src/rpc/protocol";
import { MAX_KEPT_BYTES, RpcAttached, type RpcCall, type RpcClock, type RpcMethod, RpcSession, type RpcSessionOptions } from "../src/rpc/session";

// A clock that moves only when the test moves it.
class FakeClock implements RpcClock {
  time = 0;
  private timers = new Map<number, { at: number; run: () => void }>();
  private next = 1;

  now() {
    return this.time;
  }

  setTimeout(run: () => void, ms: number) {
    const id = this.next++;
    this.timers.set(id, { at: this.time + ms, run });
    return id;
  }

  clearTimeout(timer: unknown) {
    this.timers.delete(timer as number);
  }

  advance(ms: number) {
    const until = this.time + ms;
    for (;;) {
      const due = [...this.timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].run();
    }
    this.time = until;
  }
}

function setup(methods: Record<string, RpcMethod>, options: Partial<RpcSessionOptions> = {}) {
  const sent: (string | Uint8Array)[] = [];
  const closes: [number, string][] = [];
  const clock = new FakeClock();
  const session = new RpcSession(
    { send: (frame) => sent.push(frame), close: (code, reason) => closes.push([code, reason]) },
    methods,
    { idleMs: 90_000, maxMs: 900_000, maxCalls: 200, notifications: new Set(["said"]), clock, ...options },
  );
  // The text frames sent so far, as JSON.
  const texts = () => sent.filter((f): f is string => typeof f === "string").map((f) => JSON.parse(f));
  return { session, sent, texts, closes, clock };
}

// Lets the methods' promises settle.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const bytes = (...values: number[]) => new Uint8Array(values);

describe("RpcSession", () => {
  it("calls the method by its name and sends its result", async () => {
    const ask = vi.fn(async () => ({ answer: "ごま" }));
    const { session, texts } = setup({ ask });
    session.text('{"id":1,"method":"ask","params":{"question":"ご"}}');
    await settle();
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ id: 1, method: "ask", params: { question: "ご" }, incoming: null }));
    expect(texts()).toEqual([{ id: 1, result: { answer: "ごま" } }]);
  });

  it("sends only the id when the method returns nothing", async () => {
    const { session, texts } = setup({ ping: async () => {} });
    session.text('{"id":3,"method":"ping"}');
    await settle();
    expect(texts()).toEqual([{ id: 3 }]);
  });

  it("answers unknown_method to a method it does not have", async () => {
    const { session, texts } = setup({});
    session.text('{"id":1,"method":"sing"}');
    await settle();
    expect(texts()).toEqual([{ id: 1, error: "unknown_method", message: "sing" }]);
  });

  it("answers bad_params to a call it cannot make", async () => {
    const { session, texts } = setup({ talk: async () => {} });
    session.text('{"id":1,"method":"talk","bytes":3,"stream":true}');
    session.text('{"id":3,"method":"talk","params":[]}');
    await settle();
    // The nui may already send the attachment, so it is told to stop first.
    expect(texts()).toEqual([
      { method: "cancel", params: { id: 1 } },
      expect.objectContaining({ id: 1, error: "bad_params" }),
      expect.objectContaining({ id: 3, error: "bad_params" }),
    ]);
  });

  it("cancels the attachment of a call it refuses", async () => {
    const { session, texts } = setup({});
    session.text('{"id":1,"method":"sing","stream":true}');
    session.binary(bytes(1, 2));
    await settle();
    expect(texts()).toEqual([
      { method: "cancel", params: { id: 1 } },
      { id: 1, error: "unknown_method", message: "sing" },
    ]);
  });

  it("knows only the methods it was given, not those of every object", async () => {
    const { session, texts } = setup({});
    session.text('{"id":1,"method":"toString"}');
    session.text('{"method":"constructor"}');
    await settle();
    expect(texts()).toEqual([{ id: 1, error: "unknown_method", message: "toString" }]);
  });

  it("runs notifications only as notifications, and calls only as calls", async () => {
    const ask = vi.fn(async () => ({ answer: "ごま" }));
    const said = vi.fn(async () => {});
    const { session, texts } = setup({ ask, said });
    session.text('{"method":"ask","params":{"question":"ご"}}');
    session.text('{"id":1,"method":"said","params":{"said":[]}}');
    await settle();
    expect(ask).not.toHaveBeenCalled();
    expect(said).not.toHaveBeenCalled();
    expect(texts()).toEqual([{ id: 1, error: "unknown_method", message: "said" }]);
  });

  it("does not answer a notification", async () => {
    const said = vi.fn(async () => ({ ignored: true }));
    const { session, sent } = setup({ said });
    session.text('{"method":"said","params":{"said":["やあ"]}}');
    await settle();
    expect(said).toHaveBeenCalledWith(expect.objectContaining({ id: null, params: { said: ["やあ"] } }));
    expect(sent).toEqual([]);
  });

  it("drops a notification it does not know, and one that fails", async () => {
    const { session, sent } = setup({
      said: async () => {
        throw new Error("boom");
      },
    });
    session.text('{"method":"hum"}');
    session.text('{"method":"said"}');
    await settle();
    expect(sent).toEqual([]);
  });

  it("sends the name of an RpcError, and failed for other errors", async () => {
    const { session, texts } = setup({
      get: async () => {
        throw new RpcError("not_found", "no such code");
      },
      ask: async () => {
        throw new Error("the LLM is down");
      },
    });
    session.text('{"id":1,"method":"get"}');
    session.text('{"id":3,"method":"ask"}');
    await settle();
    expect(texts()).toEqual([
      { id: 1, error: "not_found", message: "no such code" },
      { id: 3, error: "failed", message: "the LLM is down" },
    ]);
  });

  it("runs calls side by side", async () => {
    let finishSlow: () => void = () => {};
    const { session, texts } = setup({
      slow: () =>
        new Promise((resolve) => {
          finishSlow = () => resolve({ slow: true });
        }),
      ping: async () => {},
    });
    session.text('{"id":1,"method":"slow"}');
    session.text('{"id":3,"method":"ping"}');
    await settle();
    expect(texts()).toEqual([{ id: 3 }]);
    finishSlow();
    await settle();
    expect(texts()).toEqual([{ id: 3 }, { id: 1, result: { slow: true } }]);
  });

  it("drops frames it cannot read without closing", async () => {
    const { session, texts, closes } = setup({ ping: async () => {} });
    session.text("not json");
    session.text('{"hello":1}');
    session.text('{"id":9,"result":{}}');
    session.text('{"id":1,"method":"ping"}');
    await settle();
    expect(texts()).toEqual([{ id: 1 }]);
    expect(closes).toEqual([]);
  });

  it("lets a call send notifications with its id", async () => {
    const { session, texts } = setup({
      talk: async (call) => {
        call.notify("talk.heard", { turn: "t1" });
        return {};
      },
    });
    session.text('{"id":5,"method":"talk"}');
    await settle();
    expect(texts()).toEqual([{ method: "talk.heard", params: { id: 5, turn: "t1" } }, { id: 5, result: {} }]);
  });
});

describe("RpcSession attachments", () => {
  // A method that gathers its attachment and returns how many bytes and why it ended.
  function gather(): RpcMethod {
    return (call: RpcCall) =>
      new Promise((resolve) => {
        const chunks: number[] = [];
        call.incoming!.onData = (chunk) => chunks.push(...chunk);
        call.incoming!.onEnd = (why) => resolve({ data: chunks, why: why ?? null });
      });
  }

  it("gives the binary frames of a stream to the method until end", async () => {
    const { session, texts } = setup({ talk: gather() });
    session.text('{"id":1,"method":"talk","stream":true}');
    session.binary(bytes(1, 2));
    session.binary(bytes(3));
    session.text('{"method":"end","params":{"id":1,"why":"tap"}}');
    await settle();
    expect(texts()).toEqual([{ id: 1, result: { data: [1, 2, 3], why: "tap" } }]);
  });

  it("ends an attachment of a known length when all of its bytes have come", async () => {
    const { session, texts } = setup({ put: gather() });
    session.text('{"id":1,"method":"put","bytes":3}');
    session.binary(bytes(1, 2));
    session.binary(bytes(3, 4));
    await settle();
    expect(texts()).toEqual([{ id: 1, result: { data: [1, 2, 3], why: null } }]);
  });

  it("keeps the data that comes before the method reads it", async () => {
    let call: RpcCall | undefined;
    let done: (value: object) => void = () => {};
    const { session, texts } = setup({
      talk: async (c) => {
        call = c;
        return new Promise((resolve) => {
          done = resolve;
        });
      },
    });
    session.text('{"id":1,"method":"talk","stream":true}');
    session.binary(bytes(7));
    session.text('{"method":"end","params":{"id":1}}');
    await settle();
    const chunks: number[] = [];
    call!.incoming!.onEnd = (why) => done({ data: chunks, why: why ?? null });
    call!.incoming!.onData = (chunk) => chunks.push(...chunk);
    await settle();
    expect(texts()).toEqual([{ id: 1, result: { data: [7], why: null } }]);
  });

  it("stops giving the kept data when the method cancels while reading it", async () => {
    const data: number[] = [];
    let ended = 0;
    let done: (value: object) => void = () => {};
    let call: RpcCall | undefined;
    const { session, texts } = setup({
      talk: async (c) => {
        call = c;
        return new Promise((resolve) => {
          done = resolve;
        });
      },
    });
    session.text('{"id":1,"method":"talk","stream":true}');
    session.binary(bytes(1));
    session.binary(bytes(2));
    await settle();
    call!.incoming!.onEnd = () => {
      ended += 1;
      done({});
    };
    call!.incoming!.onData = (chunk) => {
      data.push(...chunk);
      call!.incoming!.cancel();
    };
    session.text('{"method":"end","params":{"id":1,"why":"server"}}');
    await settle();
    expect(data).toEqual([1]);
    expect(ended).toBe(1);
    expect(texts()).toEqual([{ method: "cancel", params: { id: 1 } }, { id: 1, result: {} }]);
  });

  it("sends cancel once and drops the data until end", async () => {
    const data: number[] = [];
    let ended: string | undefined;
    let call: RpcCall | undefined;
    const { session, texts } = setup({
      talk: (c) =>
        new Promise((resolve) => {
          call = c;
          c.incoming!.onData = (chunk) => data.push(...chunk);
          c.incoming!.onEnd = (why) => {
            ended = why;
            resolve({});
          };
        }),
    });
    session.text('{"id":1,"method":"talk","stream":true}');
    session.binary(bytes(1));
    call!.incoming!.cancel();
    call!.incoming!.cancel();
    session.binary(bytes(2));
    session.text('{"method":"end","params":{"id":1,"why":"server"}}');
    session.binary(bytes(3));
    await settle();
    expect(data).toEqual([1]);
    expect(ended).toBe("server");
    expect(texts()).toEqual([{ method: "cancel", params: { id: 1 } }, { id: 1, result: {} }]);
  });

  it("cancels the attachment of a method that returned before its end", async () => {
    const { session, texts } = setup({ talk: async () => ({ early: true }) });
    session.text('{"id":1,"method":"talk","stream":true}');
    await settle();
    expect(texts()).toEqual([{ method: "cancel", params: { id: 1 } }, { id: 1, result: { early: true } }]);
  });

  it("answers busy to a second attachment while one is open", async () => {
    const { session, texts } = setup({ talk: gather(), ping: async () => {} });
    session.text('{"id":1,"method":"talk","stream":true}');
    session.text('{"id":3,"method":"talk","stream":true}');
    // Text frames without an attachment may go between.
    session.text('{"id":5,"method":"ping"}');
    session.binary(bytes(1));
    session.text('{"method":"end","params":{"id":1}}');
    await settle();
    // The frames of the two cannot be told apart, so both are cancelled.
    expect(texts()).toEqual([
      { method: "cancel", params: { id: 1 } },
      { method: "cancel", params: { id: 3 } },
      expect.objectContaining({ id: 3, error: "busy" }),
      { id: 5 },
      { id: 1, result: { data: [], why: null } },
    ]);
  });

  it("cancels an attachment with a frame over 4096 bytes", async () => {
    const { session, texts } = setup({ talk: gather() });
    session.text('{"id":1,"method":"talk","bytes":4099}');
    session.binary(bytes(1, 2));
    session.binary(new Uint8Array(4097));
    await settle();
    // All the bytes came, so the attachment ended, without the frame over the limit.
    expect(texts()).toEqual([{ method: "cancel", params: { id: 1 } }, { id: 1, result: { data: [1, 2], why: null } }]);
  });

  it("cancels an attachment that the method does not read", async () => {
    let finish: () => void = () => {};
    const ask: RpcMethod = () => new Promise((resolve) => (finish = () => resolve({})));
    const { session, texts } = setup({ ask });
    session.text('{"id":1,"method":"ask","stream":true}');
    for (let sent = 0; sent <= MAX_KEPT_BYTES; sent += 4096) session.binary(new Uint8Array(4096));
    await settle();
    expect(texts()).toEqual([{ method: "cancel", params: { id: 1 } }]);
    finish();
    await settle();
    expect(texts()).toEqual([{ method: "cancel", params: { id: 1 } }, { id: 1, result: {} }]);
  });

  it("cancels the open attachment when it refuses another attached call for any reason", async () => {
    for (const refused of [
      '{"id":3,"method":"sing","stream":true}',
      '{"id":3,"method":"talk","bytes":1,"stream":true}',
      '{"id":3,"method":"talk","stream":true,"params":[]}',
    ]) {
      const { session, texts } = setup({ talk: gather() });
      session.text('{"id":1,"method":"talk","stream":true}');
      session.text(refused);
      session.binary(bytes(9));
      session.text('{"method":"end","params":{"id":1}}');
      await settle();
      expect(texts()).toEqual([
        { method: "cancel", params: { id: 1 } },
        { method: "cancel", params: { id: 3 } },
        expect.objectContaining({ id: 3 }),
        { id: 1, result: { data: [], why: null } },
      ]);
    }
  });

  it("cancels the open attachment when it refuses an attached call while closing", async () => {
    const { session, texts } = setup({ talk: gather() }, { maxCalls: 1 });
    session.text('{"id":1,"method":"talk","stream":true}');
    session.text('{"id":3,"method":"talk","stream":true}');
    session.binary(bytes(9));
    session.text('{"method":"end","params":{"id":1}}');
    await settle();
    expect(texts()).toEqual([
      { method: "cancel", params: { id: 1 } },
      { method: "cancel", params: { id: 3 } },
      expect.objectContaining({ id: 3, error: "busy" }),
      { id: 1, result: { data: [], why: null } },
    ]);
  });

  it("drops binary frames when no attachment is open", async () => {
    const { session, sent } = setup({ ping: async () => {} });
    session.binary(bytes(1, 2, 3));
    session.text('{"method":"end","params":{"id":1}}');
    await settle();
    expect(sent).toEqual([]);
  });

  it("aborts the running calls when the socket closes, and sends nothing more", async () => {
    let signal: AbortSignal | undefined;
    let finish: () => void = () => {};
    const { session, sent } = setup({
      slow: (call) =>
        new Promise((resolve) => {
          signal = call.signal;
          finish = () => resolve({});
        }),
    });
    session.text('{"id":1,"method":"slow"}');
    await settle();
    expect(signal!.aborted).toBe(false);
    session.closed();
    expect(signal!.aborted).toBe(true);
    finish();
    await settle();
    expect(sent).toEqual([]);
    await session.done;
  });
  it("runs what a call asked to run after its result only once the result went out", async () => {
    const after = vi.fn();
    let finish!: () => void;
    const { session, texts } = setup({
      think: async (call) => {
        call.afterResult(after);
        expect(call.notify("talk.speech", { speech: "いち。" })).toBe(true);
        return { speech: "いち。" };
      },
      slow: (call) =>
        new Promise((resolve) => {
          call.afterResult(after);
          finish = () => {
            expect(call.notify("talk.speech", { speech: "に。" })).toBe(false);
            resolve({ speech: "に。" });
          };
        }),
      broken: async (call) => {
        call.afterResult(after);
        throw new RpcError("failed", "down");
      },
    });
    session.text('{"id":1,"method":"think"}');
    await settle();
    expect(texts().at(-1)).toEqual({ id: 1, result: { speech: "いち。" } });
    expect(after).toHaveBeenCalledTimes(1);
    session.text('{"id":3,"method":"broken"}');
    await settle();
    expect(after).toHaveBeenCalledTimes(1);
    session.text('{"id":5,"method":"slow"}');
    await settle();
    session.closed();
    finish();
    await settle();
    expect(after).toHaveBeenCalledTimes(1);
    await session.done;
  });
});

describe("RpcSession limits", () => {
  it("closes after idleMs without a frame", async () => {
    const { session, closes, clock } = setup({ ping: async () => {} }, { idleMs: 90_000 });
    clock.advance(60_000);
    session.text('{"id":1,"method":"ping"}');
    await settle();
    clock.advance(89_999);
    expect(closes).toEqual([]);
    clock.advance(1);
    expect(closes).toEqual([[1000, "idle"]]);
    await session.done;
  });

  it("does not close for idleness while a call runs", async () => {
    let finish: () => void = () => {};
    const { session, closes, clock, texts } = setup(
      { slow: () =>
        new Promise((resolve) => {
          finish = () => resolve({});
        }) },
      { idleMs: 90_000 },
    );
    session.text('{"id":1,"method":"slow"}');
    clock.advance(200_000);
    expect(closes).toEqual([]);
    finish();
    await settle();
    expect(texts()).toEqual([{ id: 1, result: {} }]);
    clock.advance(90_000);
    expect(closes).toEqual([[1000, "idle"]]);
  });

  it("closes after maxMs once the running call has ended", async () => {
    let finish: () => void = () => {};
    const { session, closes, clock, texts } = setup(
      { slow: () =>
        new Promise((resolve) => {
          finish = () => resolve({});
        }), ping: async () => {} },
      { idleMs: 1_000_000, maxMs: 900_000 },
    );
    session.text('{"id":1,"method":"slow"}');
    clock.advance(900_000);
    expect(closes).toEqual([]);
    // No new calls once the limit is reached.
    session.text('{"id":3,"method":"ping"}');
    finish();
    await settle();
    expect(texts()).toEqual([expect.objectContaining({ id: 3, error: "busy" }), { id: 1, result: {} }]);
    expect(closes).toEqual([[1000, "max time"]]);
  });

  it("drops notifications once it is closing", async () => {
    let finish: () => void = () => {};
    const said = vi.fn(async () => {});
    const slow: RpcMethod = () => new Promise((resolve) => (finish = () => resolve({})));
    const { session } = setup({ slow, said }, { maxCalls: 1 });
    session.text('{"id":1,"method":"slow"}');
    session.text('{"method":"said","params":{"said":[]}}');
    await settle();
    expect(said).not.toHaveBeenCalled();
    finish();
  });

  it("sends an attached result in binary frames of 4096 bytes", async () => {
    const bytes = new Uint8Array(4096 * 2 + 1).fill(7);
    const { session, sent } = setup({ get: async () => new RpcAttached({ picoruby: "abc" }, bytes) });
    session.text('{"id":1,"method":"get"}');
    await settle();
    expect(sent.map((f) => (typeof f === "string" ? JSON.parse(f) : f.byteLength))).toEqual([
      { id: 1, result: { picoruby: "abc" }, bytes: 8193 },
      4096,
      4096,
      1,
    ]);
  });

  it("answers a cancel of an earlier attachment after a later one was sent", async () => {
    const { session, texts } = setup({ get: async () => new RpcAttached(undefined, new Uint8Array(10)) });
    session.text('{"id":1,"method":"get"}');
    session.text('{"id":3,"method":"get"}');
    await settle();
    session.text('{"method":"cancel","params":{"id":1}}');
    session.text('{"method":"cancel","params":{"id":3}}');
    expect(texts().filter((f) => f.method === "end")).toEqual([
      { method: "end", params: { id: 1, why: "cancel" } },
      { method: "end", params: { id: 3, why: "cancel" } },
    ]);
  });

  it("answers a cancel of the attachment it sent with end, and drops others", async () => {
    const { session, texts } = setup({ get: async () => new RpcAttached(undefined, new Uint8Array(10)) });
    session.text('{"id":1,"method":"get"}');
    await settle();
    session.text('{"method":"cancel","params":{"id":3}}');
    session.text('{"method":"cancel","params":{"id":1}}');
    session.text('{"method":"cancel","params":{"id":1}}');
    expect(texts()).toEqual([{ id: 1, bytes: 10 }, { method: "end", params: { id: 1, why: "cancel" } }]);
  });

  it("closes once the calls have sent out maxSubrequests requests", async () => {
    let spent = 0;
    let finish: () => void = () => {};
    const ask: RpcMethod = async () => {
      spent += 2;
      return {};
    };
    const slow: RpcMethod = () => {
      spent += 2;
      return new Promise((resolve) => (finish = () => resolve({})));
    };
    const { session, closes, texts } = setup(
      { ask, slow, ping: async () => {} },
      { maxSubrequests: 3, subrequests: () => spent },
    );
    session.text('{"id":1,"method":"ask"}');
    await settle();
    expect(closes).toEqual([]);
    session.text('{"id":3,"method":"slow"}');
    // The slow call has spent the rest: no new calls while it runs.
    session.text('{"id":5,"method":"ping"}');
    await settle();
    expect(closes).toEqual([]);
    finish();
    await settle();
    expect(texts()).toEqual([{ id: 1, result: {} }, expect.objectContaining({ id: 5, error: "busy" }), { id: 3, result: {} }]);
    expect(closes).toEqual([[1000, "max subrequests"]]);
  });

  it("closes after maxCalls calls", async () => {
    const { session, closes, texts } = setup({ ping: async () => {} }, { maxCalls: 2 });
    session.text('{"id":1,"method":"ping"}');
    session.text('{"id":3,"method":"ping"}');
    session.text('{"id":5,"method":"ping"}');
    await settle();
    expect(texts()).toEqual([expect.objectContaining({ id: 5, error: "busy" }), { id: 1 }, { id: 3 }]);
    expect(closes).toEqual([[1000, "max calls"]]);
  });
});
