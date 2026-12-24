// The frames of ぬいRPC (docs/rpc.md): calls between the nui and the server
// over one WebSocket, shaped like JSON-RPC 2.0 without its "jsonrpc" member,
// with binary attachments.

// The versions of ぬいRPC this server speaks, given as ?v= when connecting.
export const RPC_VERSIONS = [1];

// The most bytes in one binary frame.
export const MAX_FRAME_BYTES = 4096;

// The names an error may have.
export type RpcErrorName = "unknown_method" | "bad_params" | "not_found" | "too_large" | "busy" | "failed";

// A failed call, as a method throws it and as it goes back.
export class RpcError extends Error {
  constructor(
    readonly error: RpcErrorName,
    message?: string,
  ) {
    super(message ?? error);
    this.name = "RpcError";
  }
}

// How a call or a result says that binary frames follow it: "bytes" with the
// whole length, or "stream" when the length is not known yet.
export type Attachment = { bytes: number } | { stream: true };

export type Frame =
  | { kind: "call"; id: number; method: string; params: unknown; attachment: Attachment | null }
  | { kind: "notify"; method: string; params: unknown }
  | { kind: "result"; id: number; result: unknown; attachment: Attachment | null }
  | { kind: "error"; id: number; error: string; message: string | null }
  // A call that cannot be made: it is answered with bad_params.
  // attached: the call wrote "bytes" or "stream", so binary frames may follow it.
  | { kind: "bad_call"; id: number; message: string; attached: boolean }
  // Not a frame of ぬいRPC: it is logged and dropped.
  | { kind: "unreadable"; reason: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

// Tells which frame a text frame is.
export function parseFrame(text: string): Frame {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { kind: "unreadable", reason: "not JSON" };
  }
  if (!isObject(value)) return { kind: "unreadable", reason: "not a JSON object" };
  const { id, method } = value;
  if (id !== undefined && !isId(id)) return { kind: "unreadable", reason: "id must be a positive integer" };

  if (method !== undefined) {
    if (typeof method !== "string" || method === "") return { kind: "unreadable", reason: "method must be a string" };
    if (id === undefined) {
      // Only calls and results carry attachments, and a notification cannot be answered.
      if (value.bytes !== undefined || value.stream !== undefined) {
        return { kind: "unreadable", reason: "a notification cannot have an attachment" };
      }
      return { kind: "notify", method, params: value.params };
    }
    const attachment = parseAttachment(value);
    const attached = value.bytes !== undefined || value.stream !== undefined;
    if (typeof attachment === "string") return { kind: "bad_call", id, message: attachment, attached };
    if (value.params !== undefined && !isObject(value.params)) {
      return { kind: "bad_call", id, message: "params must be an object", attached };
    }
    return { kind: "call", id, method, params: value.params, attachment };
  }

  if (id === undefined) return { kind: "unreadable", reason: "neither method nor id" };
  if (value.error !== undefined) {
    if (typeof value.error !== "string") return { kind: "unreadable", reason: "error must be a string" };
    return { kind: "error", id, error: value.error, message: typeof value.message === "string" ? value.message : null };
  }
  const attachment = parseAttachment(value);
  if (typeof attachment === "string") return { kind: "unreadable", reason: attachment };
  return { kind: "result", id, result: value.result, attachment };
}

// The attachment of a call or a result, or why it is wrong.
function parseAttachment(value: Record<string, unknown>): Attachment | null | string {
  const { bytes, stream } = value;
  if (bytes !== undefined && stream !== undefined) return "bytes and stream cannot go together";
  if (bytes !== undefined) {
    return Number.isSafeInteger(bytes) && (bytes as number) >= 0 ? { bytes: bytes as number } : "bytes must be a whole number";
  }
  if (stream !== undefined) return stream === true ? { stream: true } : "stream must be true";
  return null;
}

// The text frames the server sends.

export function notifyFrame(method: string, params?: object): string {
  return JSON.stringify(params === undefined ? { method } : { method, params });
}

// `bytes` is the length of the attachment that follows the result.
export function resultFrame(id: number, result?: unknown, bytes?: number): string {
  return JSON.stringify({ id, ...(result === undefined ? {} : { result }), ...(bytes === undefined ? {} : { bytes }) });
}

export function errorFrame(id: number, error: RpcErrorName, message?: string): string {
  return JSON.stringify(message === undefined ? { id, error } : { id, error, message });
}
