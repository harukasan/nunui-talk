import * as ort from "onnxruntime-web/wasm";
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm";
import model from "../model/campplus-int8.onnx";
import { BINS, fbank } from "./fbank";

// How many numbers the model describes a voice with.
export const DIMENSIONS = 192;

let session: Promise<ort.InferenceSession> | null = null;

// Loads the model on the first call, which takes most of a second.
function load(): Promise<ort.InferenceSession> {
  session ??= create().catch((e) => {
    // The next call tries again.
    session = null;
    throw e;
  });
  return session;
}

async function create(): Promise<ort.InferenceSession> {
  // Workers has no threads.
  ort.env.wasm.numThreads = 1;
  // ONNX Runtime compiles its Wasm from bytes, which Workers does not allow. It
  // gets bytes that it does not read, and the module that Wrangler compiled at
  // the deploy takes their place.
  ort.env.wasm.wasmBinary = new ArrayBuffer(8);
  const instantiate = WebAssembly.instantiate;
  WebAssembly.instantiate = (async (_: BufferSource, imports?: WebAssembly.Imports) => ({
    instance: await instantiate(wasm, imports),
    module: wasm,
  })) as unknown as typeof WebAssembly.instantiate;
  try {
    return await ort.InferenceSession.create(new Uint8Array(model), {
      executionProviders: ["wasm"],
      // Gives the memory of a long speech back for the next.
      enableCpuMemArena: false,
    });
  } finally {
    WebAssembly.instantiate = instantiate;
  }
}

// What the model hears of the voice: DIMENSIONS numbers of length 1 together,
// so that the dot product of two voices is their cosine similarity.
export async function embed(samples: Float32Array): Promise<Float32Array> {
  const features = fbank(samples);
  const input = new ort.Tensor("float32", features, [1, features.length / BINS, BINS]);
  const { embedding } = await (await load()).run({ x: input });
  const voice = Float32Array.from(embedding.data as Float32Array);
  const norm = Math.hypot(...voice);
  return voice.map((v) => v / norm);
}
