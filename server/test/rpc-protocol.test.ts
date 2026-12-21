import { describe, expect, it } from "vitest";
import { errorFrame, notifyFrame, parseFrame, resultFrame } from "../src/rpc/protocol";

describe("parseFrame", () => {
  it("tells a call by its method and id", () => {
    expect(parseFrame('{"id":1,"method":"ask","params":{"question":"なに"}}')).toEqual({
      kind: "call",
      id: 1,
      method: "ask",
      params: { question: "なに" },
      attachment: null,
    });
  });

  it("tells a notification by its method without an id", () => {
    expect(parseFrame('{"method":"said","params":{"said":["やあ"]}}')).toEqual({
      kind: "notify",
      method: "said",
      params: { said: ["やあ"] },
    });
  });

  it("tells a result by its id without a method", () => {
    expect(parseFrame('{"id":2,"result":{"answer":"ごま"}}')).toEqual({
      kind: "result",
      id: 2,
      result: { answer: "ごま" },
      attachment: null,
    });
  });

  it("tells an error by its error", () => {
    expect(parseFrame('{"id":3,"error":"not_found","message":"no such code"}')).toEqual({
      kind: "error",
      id: 3,
      error: "not_found",
      message: "no such code",
    });
    expect(parseFrame('{"id":3,"error":"busy"}')).toMatchObject({ kind: "error", message: null });
  });

  it("lets params and result be left out", () => {
    expect(parseFrame('{"id":1,"method":"ping"}')).toMatchObject({ kind: "call", params: undefined });
    expect(parseFrame('{"method":"said"}')).toMatchObject({ kind: "notify", params: undefined });
    expect(parseFrame('{"id":5}')).toMatchObject({ kind: "result", id: 5, result: undefined });
  });

  it("drops what it cannot read", () => {
    expect(parseFrame("end")).toMatchObject({ kind: "unreadable" });
    expect(parseFrame("[1,2]")).toMatchObject({ kind: "unreadable" });
    expect(parseFrame("{}")).toMatchObject({ kind: "unreadable" });
    expect(parseFrame('{"id":0,"method":"ping"}')).toMatchObject({ kind: "unreadable" });
    expect(parseFrame('{"id":1.5,"method":"ping"}')).toMatchObject({ kind: "unreadable" });
    expect(parseFrame('{"id":"1","method":"ping"}')).toMatchObject({ kind: "unreadable" });
    expect(parseFrame('{"id":1,"method":""}')).toMatchObject({ kind: "unreadable" });
    expect(parseFrame('{"id":1,"method":3}')).toMatchObject({ kind: "unreadable" });
    expect(parseFrame('{"id":1,"error":4}')).toMatchObject({ kind: "unreadable" });
  });

  it("reads an attachment of a known length", () => {
    expect(parseFrame('{"id":1,"method":"talk","bytes":1234}')).toMatchObject({ kind: "call", attachment: { bytes: 1234 } });
    expect(parseFrame('{"id":2,"result":{"id":"x"},"bytes":10}')).toMatchObject({ kind: "result", attachment: { bytes: 10 } });
  });

  it("reads a streamed attachment", () => {
    expect(parseFrame('{"id":1,"method":"talk","params":{"rate":16000},"stream":true}')).toMatchObject({
      kind: "call",
      params: { rate: 16000 },
      attachment: { stream: true },
    });
  });

  it("answers bad_params to a call with both bytes and stream", () => {
    expect(parseFrame('{"id":1,"method":"talk","bytes":3,"stream":true}')).toMatchObject({ kind: "bad_call", id: 1 });
  });

  it("answers bad_params to bytes or stream of the wrong type", () => {
    expect(parseFrame('{"id":1,"method":"talk","bytes":"3"}')).toMatchObject({ kind: "bad_call", id: 1 });
    expect(parseFrame('{"id":1,"method":"talk","bytes":-1}')).toMatchObject({ kind: "bad_call", id: 1 });
    expect(parseFrame('{"id":1,"method":"talk","bytes":1.5}')).toMatchObject({ kind: "bad_call", id: 1 });
    expect(parseFrame('{"id":1,"method":"talk","stream":false}')).toMatchObject({ kind: "bad_call", id: 1 });
    expect(parseFrame('{"id":1,"method":"talk","stream":1}')).toMatchObject({ kind: "bad_call", id: 1 });
  });

  it("answers bad_params to params that are not an object", () => {
    expect(parseFrame('{"id":1,"method":"ask","params":["なに"]}')).toMatchObject({ kind: "bad_call", id: 1 });
  });

  it("drops a notification with an attachment, which cannot be answered", () => {
    expect(parseFrame('{"method":"said","stream":true}')).toMatchObject({ kind: "unreadable" });
  });
});

describe("frames the server sends", () => {
  it("leaves out what is not given", () => {
    expect(resultFrame(1)).toBe('{"id":1}');
    expect(resultFrame(1, { answer: null })).toBe('{"id":1,"result":{"answer":null}}');
    expect(notifyFrame("cancel", { id: 1 })).toBe('{"method":"cancel","params":{"id":1}}');
    expect(errorFrame(1, "busy")).toBe('{"id":1,"error":"busy"}');
    expect(errorFrame(1, "failed", "boom")).toBe('{"id":1,"error":"failed","message":"boom"}');
  });
});
