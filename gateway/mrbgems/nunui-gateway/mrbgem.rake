MRuby::Gem::Specification.new("nunui-gateway") do |spec|
  spec.license = "MIT"
  spec.author  = "harukasan"
  spec.summary = "nunui-gateway: lets the nui use this computer's network through an AtomS3U, with passt"

  spec.add_dependency "picoruby-machine"
  spec.add_dependency "picoruby-json"

  # The library for passt is part of the executable, as an array of its bytes,
  # so that there is only one file to install.
  quickack_dir = "#{build_dir}/preload"
  directory quickack_dir
  quickack_so = "#{quickack_dir}/quickack.so"
  file quickack_so => [quickack_dir, "#{dir}/preload/quickack.c"] do |t|
    sh build.cc.command, "-shared", "-fPIC", "-Os", "-s", "-Wall", "-Wextra", "-Werror", "-o", t.name, "#{dir}/preload/quickack.c"
  end
  quickack_src = "#{quickack_dir}/quickack_so.c"
  file quickack_src => quickack_so do |t|
    bytes = File.binread(quickack_so).bytes
    File.write(t.name, "#include <stddef.h>\n" \
                       "const unsigned char nunui_quickack_so[] = {\n#{bytes.each_slice(20).map { |row| "#{row.join(",")},\n" }.join}};\n" \
                       "const size_t nunui_quickack_so_size = sizeof(nunui_quickack_so);\n")
  end
  quickack_obj = objfile("#{quickack_dir}/quickack_so")
  file quickack_obj => quickack_src do |t|
    build.cc.run t.name, quickack_src
  end
  spec.objs << quickack_obj

  # tools/mrblib/app.rb is compiled to bytecode and linked into the executable.
  # main.c only declares it, so that scanning main.c does not need the generated file.
  app_dir = "#{build_dir}/tools/mrblib"
  directory app_dir
  app_rb = "#{dir}/tools/mrblib/app.rb"
  app_src = "#{app_dir}/app.c"
  file app_src => [app_dir, app_rb] do |t|
    File.open(t.name, "w") do |f|
      mrbc.run f, app_rb, "nunui_gateway_app", cdump: false
    end
  end
  app_obj = objfile(app_src.pathmap("#{app_dir}/%n"))
  file app_obj => app_src do |t|
    build.cc.run t.name, app_src
  end

  exec = exefile("#{build.build_dir}/bin/nunui-gateway")
  main_src = "#{dir}/tools/nunui-gateway/main.c"
  main_obj = objfile(main_src.pathmap("#{build_dir}/tools/nunui-gateway/%n"))
  file main_obj => main_src do |t|
    build.cc.run t.name, main_src
  end
  file exec => [main_obj, app_obj, build.libmruby_static] do |f|
    build.linker.run f.name, f.prerequisites
  end
  build.bins << "nunui-gateway"
end
