# say-strings: finds the strings given to say in Ruby code with Prism (see
# tools/say-strings/say-strings.c).
# It takes Prism from mruby-compiler, which also generates Prism's headers and
# sources, but compiles it again with the default allocator: mruby-compiler's
# build gives Prism an arena that belongs to the compiler.
MRuby::Gem::Specification.new('nunui-say-strings') do |spec|
  spec.license = 'MIT'
  spec.author  = 'harukasan'
  spec.summary = 'Finds the strings given to say in Ruby code with Prism'

  spec.add_dependency 'mruby-compiler', core: 'mruby-compiler'

  exe_name = 'say-strings'
  build.bins << exe_name

  build_settings do
    # Prism is vendored in mruby-compiler since Prism 2 (lib/prism before).
    compiler_dir = build.gems['mruby-compiler'].dir
    prism_dir = ["#{compiler_dir}/vendor/prism", "#{compiler_dir}/lib/prism"].find { |d| File.directory?("#{d}/src") } or
      raise "nunui-say-strings: Prism not found in #{compiler_dir} (vendor/prism or lib/prism)"
    prism_gen_dir = "#{build.build_root}/prism"

    spec.cc.include_paths << "#{prism_gen_dir}/include"
    spec.cc.include_paths << "#{prism_dir}/include"
    spec.cc.defines << 'PRISM_BUILD_MINIMAL'
    # Prism's encoding.c does not include prism/excludes.h, so PRISM_BUILD_MINIMAL
    # alone leaves every encoding table in (as in mruby-compiler's mrbgem.rake).
    spec.cc.defines << 'PRISM_ENCODING_EXCLUDE_FULL='

    objs = Dir.glob("#{dir}/tools/say-strings/*.c").map { |f| objfile(f.pathmap("#{build_dir}/tools/say-strings/%n")) }
    [["#{prism_dir}/src", "#{build_dir}/prism"], ["#{prism_gen_dir}/src", "#{build_dir}/prism-gen"]].each do |src_dir, obj_dir|
      spec.cc.define_rules(obj_dir, src_dir)
      # A checkout that once ran Prism's own make holds stale generated sources
      # in prism_dir; the ones in prism_gen_dir win.
      srcs = Dir.glob("#{src_dir}/**/*.c")
      srcs -= Dir.glob("#{prism_gen_dir}/src/**/*.c").map { |f| f.sub(prism_gen_dir, prism_dir) } if src_dir == "#{prism_dir}/src"
      srcs.each do |src|
        objs << objfile(src.relative_path_from(src_dir).pathmap("#{obj_dir}/%X"))
      end
    end

    # The flag after the build's -sEXPORT_NAME=createMrbc wins, for Workers.
    flags = build.linker.command.include?("emcc") ? ["-sEXPORT_NAME=createSayStrings"] : []
    file exefile("#{build.build_dir}/bin/#{exe_name}") => objs do |t|
      build.linker.run t.name, t.prerequisites, [], [], flags
    end
  end
end
