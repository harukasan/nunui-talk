// Wrangler imports .wasm files as compiled modules.
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}

// The PicoRuby revision that the vendored tools were built from (wasm/build.sh).
declare module "*/PICORUBY_REVISION" {
  const revision: string;
  export default revision;
}
