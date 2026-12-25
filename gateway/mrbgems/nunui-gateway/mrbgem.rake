MRuby::Gem::Specification.new("nunui-gateway") do |spec|
  spec.license = "MIT"
  spec.author  = "harukasan"
  spec.summary = "nunui-gateway: lets the nui use this computer's network through an AtomS3U, with passt"

  spec.add_dependency "picoruby-machine"
  spec.add_dependency "picoruby-json"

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
