MRuby::Gem::Specification.new('picoruby-nunui-mma8451q') do |spec|
  spec.license = 'MIT'
  spec.author  = 'harukasan'
  spec.summary = 'Reads the acceleration from an MMA8451Q in one call'

  spec.add_dependency 'picoruby-i2c'
end
