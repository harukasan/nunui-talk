# PicoRuby with the mruby VM, built for Cloudflare Workers, for the simulator
# that runs the code of a skill on the server without a nui.
# The VM and the gems that code can use are the firmware's
# (firmware/build_config/xtensa-esp-nunui.rb), less the hardware; the
# hardware is tools/stub/device.rb. Like mrbc-worker.rb, the program is an ES
# module that keeps its files in memory, and runs `picoruby /code.rb`.
MRuby::CrossBuild.new("sim-worker") do |conf|
  toolchain :clang
  # A CrossBuild selects no gem port by itself; Emscripten's libc is POSIX.
  conf.ports :posix

  conf.cc.command = "emcc"
  conf.linker.command = "emcc"
  conf.archiver.command = "emar"

  conf.cc.defines << "PICORB_PLATFORM_POSIX"
  # As on the device (xtensa-esp-nunui.rb).
  conf.cc.defines << "MRB_TICK_UNIT=10"
  conf.cc.defines << "MRB_TIMESLICE_TICK_COUNT=1"
  conf.cc.defines << "MRB_INT32"
  conf.cc.defines << "MRB_WORD_BOXING"
  conf.cc.defines << "MRB_32BIT"
  conf.cc.defines << "MRB_UTF8_STRING"
  conf.cc.defines << "MRBC_CONVERT_CRLF=1"

  # mruby's exceptions (setjmp/longjmp) as WebAssembly exceptions.
  conf.cc.flags << "-fwasm-exceptions"
  conf.cc.flags << "-O2"
  conf.linker.flags << "-fwasm-exceptions"
  conf.linker.flags << "-sSUPPORT_LONGJMP=wasm"
  conf.linker.flags << "-O2"
  conf.linker.flags << "-sASSERTIONS=0"
  conf.linker.flags << "-sWASM=1"
  conf.linker.flags << "-sMODULARIZE=1"
  conf.linker.flags << "-sEXPORT_ES6=1"
  conf.linker.flags << "-sENVIRONMENT=web"
  conf.linker.flags << "-sFILESYSTEM=1"
  conf.linker.flags << "-sINVOKE_RUN=0"
  conf.linker.flags << "-sEXIT_RUNTIME=1"
  conf.linker.flags << "-sALLOW_MEMORY_GROWTH=1"
  conf.linker.flags << '-sEXPORTED_RUNTIME_METHODS=["callMain","FS"]'
  conf.linker.flags << "-sEXPORT_NAME=createPicoruby"
  conf.exts.executable = ".mjs"

  conf.picoruby(alloc_estalloc: false)
  conf.gembox "minimum"
  conf.gembox "core"
  conf.gembox "mruby-posix"
  mruby = "#{MRUBY_ROOT}/mrbgems/picoruby-mruby/lib/mruby/mrbgems"
  %w[
    mruby-bigint mruby-kernel-ext mruby-string-ext mruby-array-ext mruby-enum-ext
    mruby-fiber mruby-enumerator mruby-numeric-ext mruby-compar-ext mruby-hash-ext
    mruby-range-ext mruby-object-ext mruby-proc-ext mruby-symbol-ext mruby-class-ext
    mruby-exception-ext mruby-objectspace mruby-metaprog mruby-error mruby-sprintf
    mruby-math mruby-pack
  ].each { |gem| conf.gem gemdir: "#{mruby}/#{gem}" }
  conf.gem core: "picoruby-rng"
  conf.gem core: "picoruby-base64"
  conf.gem core: "picoruby-yaml"
  conf.gem core: "picoruby-json"
  conf.gem core: "picoruby-regexp"
  conf.gem gemdir: "#{__dir__}/mrbgems/nunui-sim-clock"
end
