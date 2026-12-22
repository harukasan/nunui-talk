require_relative "../mrbgems/picoruby-nunui-mma8451q/mrblib/mma8451q"

# The sensor's registers. As on the sensor, most settings only take in standby,
# and reading a source register clears it.
class FakeMMA8451Q
  # The pulse thresholds can change while it measures (AN4072).
  WHILE_ACTIVE = [0x23, 0x24, 0x25, 0x2A]
  SOURCES = [0x22]

  attr_reader :registers
  attr_accessor :standbys

  def initialize
    @registers = Hash.new(0)
    @registers[0x0D] = 0x1A
    @standbys = 0
  end

  def active? = @registers[0x2A] & 1 == 1

  def write(address, reg, *values)
    raise "address #{address}" unless address == 0x1D
    values.each_with_index do |value, i|
      r = reg + i
      raise "0x#{r.to_s(16)} written while active" if active? && !WHILE_ACTIVE.include?(r)
      @standbys += 1 if r == 0x2A && value & 1 == 0
      raise "0x#{r.to_s(16)} does not take #{value}" unless value.between?(0, 255)
      @registers[r] = value
    end
  end

  def read(address, count, reg)
    raise "address #{address}" unless address == 0x1D && count == 1
    value = @registers[reg]
    @registers[reg] = 0 if SOURCES.include?(reg)
    value.chr
  end
end

# The level of an input pin.
class FakePin
  attr_accessor :level

  def initialize(level)
    @level = level
  end

  def high? = @level == 1
end
