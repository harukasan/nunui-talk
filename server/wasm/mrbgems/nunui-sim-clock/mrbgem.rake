MRuby::Gem::Specification.new("nunui-sim-clock") do |spec|
  spec.license = "MIT"
  spec.author = "harukasan"
  spec.summary = "A virtual clock for the simulator: the scheduler's idle wait ticks at once"
  spec.add_dependency "mruby-task", gemdir: "#{MRUBY_ROOT}/mrbgems/picoruby-mruby/lib/mruby/mrbgems/mruby-task"
end
