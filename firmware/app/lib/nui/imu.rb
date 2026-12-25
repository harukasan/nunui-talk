# The accelerometer in the head: an MMA8451Q on I2C1, with INT1 on G3. See
# mrbgems/picoruby-nunui-mma8451q for what it reads and detects.
#
#   imu = Imu.new
#   imu.acceleration  # => [x, y, z] in mg
#   imu.tapped?       # => true once for each tap
#   imu.fell?         # => true if it fell since the last call
require "i2c"
require "gpio"

class Imu < MMA8451Q
  def initialize(tap_threshold_mg: Board::TAP_THRESHOLD_MG)
    i2c = I2C.new(unit: :ESP32_I2C1, frequency: 400_000, sda_pin: Board::IMU_SDA, scl_pin: Board::IMU_SCL)
    super(i2c, int1: GPIO.new(Board::IMU_INT1, GPIO::IN))
    start
    detect_taps(tap_threshold_mg)
    detect_falls(threshold_mg: Board::FALL_THRESHOLD_MG, ms: Board::FALL_MS)
  end

  # Whether the nui stands on its head. In the nui, gravity is on -Y when it
  # sits (measured 2026-10-31: [-253, -949, 80] mg), so lying down is not.
  def upside_down?
    acceleration[1] > 500
  end
end
