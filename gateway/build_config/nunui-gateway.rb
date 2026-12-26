# Host (POSIX) PicoRuby with the nunui-gateway executable.
gateway_root = File.expand_path("..", __dir__)
MRuby::Build.new("host", File.join(gateway_root, "build")) do |conf|
  conf.toolchain :gcc
  conf.cc.defines << "MRB_TICK_UNIT=4"
  conf.cc.defines << "MRB_TIMESLICE_TICK_COUNT=3"
  conf.cc.defines << "PICORB_PLATFORM_POSIX"
  conf.cc.defines << "MRB_INT64"
  conf.cc.defines << "MRB_NO_BOXING"
  conf.cc.defines << "MRB_UTF8_STRING"
  conf.picoruby
  conf.gembox "mruby-posix"
  conf.gembox "minimum"
  conf.gembox "core"
  # The same extensions of the core classes as the nui's firmware has
  # (String#<<, Array#-, Integer#even? and the like are not in the mruby core).
  mruby_gems = "#{MRUBY_ROOT}/mrbgems/picoruby-mruby/lib/mruby/mrbgems"
  %w[mruby-string-ext mruby-array-ext mruby-hash-ext mruby-numeric-ext mruby-kernel-ext mruby-sprintf mruby-pack].each do |name|
    conf.gem gemdir: "#{mruby_gems}/#{name}" if Dir.exist?("#{mruby_gems}/#{name}")
  end
  conf.gem core: "picoruby-json"
  conf.gem core: "picoruby-base64" # binary data in the console lines
  conf.gem core: "picoruby-env"
  conf.gem File.join(gateway_root, "mrbgems/nunui-gateway")
end
