# PicoRuby's mrbc built for Cloudflare Workers.
# Based on build_config/mrbc-wasm.rb in PicoRuby, but emits an ES module that
# keeps its files in memory instead of using Node's file system.
MRuby::CrossBuild.new("mrbc-worker") do |conf|
  toolchain :clang

  conf.set_build_info

  conf.cc.defines << "PICORB_PLATFORM_WASM"
  conf.cc.defines << "PICORB_PLATFORM_POSIX"

  conf.cc.command = "emcc"
  conf.linker.command = "emcc"
  conf.archiver.command = "emar"

  conf.cc.flags << "-O2"
  conf.linker.flags << "-O2"
  conf.linker.flags << "-sASSERTIONS=0"
  conf.linker.flags << "-sWASM=1"
  conf.linker.flags << "-sMODULARIZE=1"
  conf.linker.flags << "-sEXPORT_ES6=1"
  conf.linker.flags << "-sENVIRONMENT=web"
  conf.linker.flags << "-sFILESYSTEM=1"
  conf.linker.flags << "-sINVOKE_RUN=0"
  conf.linker.flags << "-sALLOW_MEMORY_GROWTH=1"
  conf.linker.flags << '-sEXPORTED_RUNTIME_METHODS=["callMain","FS"]'
  conf.linker.flags << "-sEXPORT_NAME=createMrbc"

  conf.exts.executable = ".mjs"

  conf.gem core: "mruby-compiler"
  conf.gem core: "mruby-bin-mrbc"
  # say-strings, which finds the strings given to say for server/src/aquestalk/code.ts.
  conf.gem gemdir: "#{__dir__}/mrbgems/nunui-say-strings"

  conf.instance_variable_set :@mrbcfile, "bin/mrbc.wasm"
  conf.disable_libmruby
end
