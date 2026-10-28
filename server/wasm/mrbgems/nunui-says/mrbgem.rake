# says: finds the strings of say in Ruby code with Prism (see tools/says/says.c).
# It takes Prism from mruby-compiler, which also generates Prism's headers and
# sources, but compiles it again with the default allocator: mruby-compiler's
# build gives Prism an arena that belongs to the compiler.
MRuby::Gem::Specification.new('nunui-says') do |spec|
  spec.license = 'MIT'
  spec.author  = 'harukasan'
  spec.summary = 'Finds the strings of say in Ruby code with Prism'

  spec.add_dependency 'mruby-compiler', core: 'mruby-compiler'

  exe_name = 'says'
  build.bins << exe_name

  build_settings do
    prism_dir = "#{build.gems['mruby-compiler'].dir}/lib/prism"
    prism_gen_dir = "#{build.build_root}/prism"

    spec.cc.include_paths << "#{prism_gen_dir}/include"
    spec.cc.include_paths << "#{prism_dir}/include"
    spec.cc.defines << 'PRISM_BUILD_MINIMAL'

    objs = Dir.glob("#{dir}/tools/says/*.c").map { |f| objfile(f.pathmap("#{build_dir}/tools/says/%n")) }
    [["#{prism_dir}/src", "#{build_dir}/prism"], ["#{prism_gen_dir}/src", "#{build_dir}/prism-gen"]].each do |src_dir, obj_dir|
      spec.cc.define_rules(obj_dir, src_dir)
      Dir.glob("#{src_dir}/**/*.c").each do |src|
        objs << objfile(src.relative_path_from(src_dir).pathmap("#{obj_dir}/%X"))
      end
    end

    # The flag after the build's -sEXPORT_NAME=createMrbc wins, for Workers.
    flags = build.linker.command.include?("emcc") ? ["-sEXPORT_NAME=createSays"] : []
    file exefile("#{build.build_dir}/bin/#{exe_name}") => objs do |t|
      build.linker.run t.name, t.prerequisites, [], [], flags
    end
  end
end
