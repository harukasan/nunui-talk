MRuby::Gem::Specification.new('picoruby-nunui-mma8451q') do |spec|
  spec.license = 'MIT'
  spec.author  = 'harukasan'
  spec.summary = 'The MMA8451Q accelerometer'

  spec.add_dependency 'picoruby-i2c'
  spec.add_dependency 'picoruby-machine'
end
