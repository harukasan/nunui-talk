require_relative "test_helper"
require_relative "fake_mma8451q"
require "nui/board"

# Imu makes its own I2C and GPIO: they are the fake sensor and its INT1.
class I2C
  class << self
    attr_accessor :pins, :sensor
  end

  def self.new(unit:, frequency:, sda_pin:, scl_pin:)
    self.pins = [unit, sda_pin, scl_pin]
    self.sensor = FakeMMA8451Q.new
  end
end

class GPIO
  IN = 1

  class << self
    attr_accessor :pins
  end

  def self.new(pin, mode)
    self.pins = [pin, mode]
    FakeInt1.new(I2C.sensor)
  end
end

require "nui/imu"

class ImuTest < Minitest::Test
  def setup
    @imu = Imu.new
    @registers = I2C.sensor.registers
  end

  def test_it_is_wired_as_on_the_board
    assert_equal [:ESP32_I2C1, 11, 10], I2C.pins
    assert_equal [3, GPIO::IN], GPIO.pins
  end

  def test_it_measures_and_detects_from_the_start
    assert_equal 0x09, @registers[0x2A]
    assert_equal Board::TAP_THRESHOLD_MG, @imu.tap_threshold_mg
    assert_equal 0x55, @registers[0x21]
    assert_equal 0xB8, @registers[0x15]
    assert_equal [5, 48], [@registers[0x17], @registers[0x18]] # 315mg, 120ms
    assert_equal 0x0C, @registers[0x2E] # both on INT1
  end

  def test_upside_down_is_gravity_on_plus_y
    @imu.define_singleton_method(:acceleration) { [0, 950, 0] }
    assert @imu.upside_down?
    @imu.define_singleton_method(:acceleration) { [-253, -949, 80] }
    refute @imu.upside_down?
  end
end
