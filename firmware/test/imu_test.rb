require_relative "test_helper"
require "nui/imu"

class ImuTest < Minitest::Test
  # Answers the read of the six output registers.
  class FakeI2C
    def initialize(bytes)
      @bytes = bytes
    end

    def read(addr, count, reg)
      raise "unexpected read" unless addr == Imu::ADDR && count == 6 && reg == Imu::OUT_X_MSB
      @bytes.pack("C*")
    end
  end

  def imu_reading(bytes)
    imu = Imu.allocate
    imu.instance_variable_set(:@i2c, FakeI2C.new(bytes))
    imu.acceleration
  end

  def test_acceleration_is_in_mg_on_each_axis
    # 1g = 4096 counts, left-justified in 14 bits: 4096 << 2 = 0x4000.
    assert_equal [1000, 0, 0], imu_reading([0x40, 0x00, 0x00, 0x00, 0x00, 0x00])
    # -1g = -4096 counts = 0x3000 in 14 bits = 0xC000 left-justified.
    assert_equal [0, -1000, 0], imu_reading([0x00, 0x00, 0xC0, 0x00, 0x00, 0x00])
    # 0.5g on z, and the lowest bits shifted out.
    assert_equal [0, 0, 500], imu_reading([0x00, 0x00, 0x00, 0x00, 0x20, 0x03])
  end
end
