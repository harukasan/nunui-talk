# The MMA8451Q accelerometer in the head (I2C1 at 0x1D, INT1 on G3).
# It runs at 400Hz, +-2g, and reports single taps on any axis through INT1.
#
#   imu = Imu.new
#   imu.acceleration  # => [x, y, z] in mg
#   imu.tapped?       # => true once for each tap
require "i2c"
require "gpio"

class Imu
  ADDR = 0x1D
  WHO_AM_I = 0x1A

  OUT_X_MSB = 0x01
  REG_WHO_AM_I = 0x0D
  XYZ_DATA_CFG = 0x0E
  PULSE_CFG = 0x21
  PULSE_SRC = 0x22
  PULSE_THSX = 0x23
  PULSE_TMLT = 0x26
  PULSE_LTCY = 0x27
  CTRL_REG1 = 0x2A
  CTRL_REG2 = 0x2B
  CTRL_REG4 = 0x2D
  CTRL_REG5 = 0x2E

  CTRL_REG1_400HZ = 0x08
  ACTIVE = 0x01
  SELF_TEST = 0x80
  # Single pulse on X, Y and Z, latched until PULSE_SRC is read.
  PULSE_SINGLE_XYZ = 0x55
  PULSE_INT = 0x08
  THRESHOLD_STEP_MG = 63
  # At 400Hz in normal mode, TMLT counts 0.625ms and LTCY 1.25ms.
  TAP_LIMIT_MS = 50
  TAP_LATENCY_MS = 200

  attr_reader :tap_threshold_mg
  # PULSE_SRC of the last tap. Bits 4 to 6 tell the axis (X, Y, Z) and bits 0 to 2 the sign.
  attr_reader :pulse_source

  def initialize(tap_threshold_mg: Board::TAP_THRESHOLD_MG)
    @i2c = I2C.new(unit: :ESP32_I2C1, frequency: 400_000, sda_pin: Board::IMU_SDA, scl_pin: Board::IMU_SCL)
    @int1 = GPIO.new(Board::IMU_INT1, GPIO::IN)
    @tap_threshold_mg = tap_threshold_mg
    setup
  end

  def who_am_i
    read(REG_WHO_AM_I)
  end

  def setup
    write(CTRL_REG1, 0) # standby, so the settings can change
    write(XYZ_DATA_CFG, 0x00) # +-2g
    write(PULSE_CFG, PULSE_SINGLE_XYZ)
    threshold = [[@tap_threshold_mg / THRESHOLD_STEP_MG, 1].max, 127].min
    @i2c.write(ADDR, PULSE_THSX, threshold, threshold, threshold)
    write(PULSE_TMLT, TAP_LIMIT_MS * 8 / 5)
    write(PULSE_LTCY, TAP_LATENCY_MS * 4 / 5)
    write(CTRL_REG4, PULSE_INT)
    write(CTRL_REG5, PULSE_INT) # to INT1
    write(CTRL_REG1, CTRL_REG1_400HZ | ACTIVE)
    clear_taps
  end

  # Raise it while the speaker is playing, so that the sound does not count as a tap.
  def tap_threshold_mg=(mg)
    return if mg == @tap_threshold_mg
    @tap_threshold_mg = mg
    setup
  end

  # INT1 is active low. Reading PULSE_SRC clears it.
  def tapped?
    return false if @int1.high?
    source = read(PULSE_SRC)
    return false if source & 0x80 == 0
    @pulse_source = source
    true
  end

  def clear_taps
    read(PULSE_SRC)
    nil
  end

  # Returns [x, y, z] in mg.
  def acceleration
    data = @i2c.read(ADDR, 6, OUT_X_MSB).bytes
    # No block: MotionSensor reads it every 20ms.
    [mg(data[0], data[1]), mg(data[2], data[3]), mg(data[4], data[5])]
  end

  # One axis: 14 bits, left-justified, two's complement, 4096 counts per g.
  def mg(msb, lsb)
    v = (msb << 8 | lsb) >> 2
    v -= 0x4000 if v >= 0x2000
    v * 1000 / 4096
  end

  # Whether the nui stands on its head. In the nui, gravity is on -Y when it
  # sits (measured 2026-10-31: [-253, -949, 80] mg), so lying down is not.
  def upside_down?
    acceleration[1] > 500
  end

  # The self-test moves the readings a little, as if the head were pushed.
  def self_test=(on)
    write(CTRL_REG1, 0)
    write(CTRL_REG2, on ? SELF_TEST : 0)
    write(CTRL_REG1, CTRL_REG1_400HZ | ACTIVE)
  end

  private

  def read(reg)
    @i2c.read(ADDR, 1, reg).bytes[0]
  end

  def write(reg, value)
    @i2c.write(ADDR, reg, value)
  end
end
