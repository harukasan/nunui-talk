require_relative "../mrbgems/picoruby-nunui-mma8451q/mrblib/mma8451q"

# The sensor's registers. As on the sensor, most settings only take in standby,
# and reading a source register clears it.
class FakeMMA8451Q
  # The pulse thresholds can change while it measures (AN4072).
  WHILE_ACTIVE = [0x23, 0x24, 0x25, 0x2A]
  SOURCES = [0x16, 0x22]

  attr_reader :registers
  attr_accessor :standbys, :reads

  def initialize
    @registers = Hash.new(0)
    @registers[0x0D] = 0x1A
    @standbys = 0
    @reads = 0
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
    raise "address #{address}" unless address == 0x1D
    @reads += 1
    values = (reg...reg + count).map { |r| SOURCES.include?(r) ? @registers.delete(r) || 0 : @registers[r] }
    values.pack("C*")
  end
end

# INT1: low while an interrupt that goes there has an event.
class FakeInt1
  INTERRUPTS = { 0x04 => 0x16, 0x08 => 0x22 }

  def initialize(sensor)
    @registers = sensor.registers
  end

  def high?
    on = @registers[0x2D] & @registers[0x2E]
    INTERRUPTS.none? { |bit, source| on & bit != 0 && @registers[source] & 0x80 != 0 }
  end
end
