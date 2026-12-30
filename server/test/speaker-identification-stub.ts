// Stands in for the Worker of speaker-identification/, which a binding of
// wrangler.jsonc needs. The voice is the first sample of the speech, and a
// speech under 0.5 s is too short.
export const speakerIdentificationStub = {
  name: "nunui-talk-speaker-identification",
  modules: true,
  compatibilityDate: "2026-08-15",
  script: `import { WorkerEntrypoint } from "cloudflare:workers";
    export default class extends WorkerEntrypoint {
      voice(pcm) {
        return pcm.byteLength < 16000 ? null : new Float32Array(192).fill(new DataView(pcm.buffer, pcm.byteOffset).getInt16(0, true));
      }
    }`,
};
