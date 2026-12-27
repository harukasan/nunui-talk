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

// Ruby files imported as text, such as tools/stub/device.rb for the simulator.
declare module "*.rb" {
  const source: string;
  export default source;
}
