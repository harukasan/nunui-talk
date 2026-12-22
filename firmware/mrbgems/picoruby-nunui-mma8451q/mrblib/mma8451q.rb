# The MMA8451Q accelerometer at 0x1D, measuring +-2g at 400Hz. It finds taps
# by itself, so that none is missed while Ruby is busy.
#
#   sensor = MMA8451Q.new(i2c, int1: GPIO.new(3, GPIO::IN))
#   sensor.start
#   sensor.acceleration       # => [x, y, z] in mg (src/mruby/mma8451q.c)
#   sensor.detect_taps(1000)  # taps over 1000mg
#   sensor.tapped?            # => true once for each tap
class MMA8451Q
  ADDRESS = 0x1D
  WHO_AM_I = 0x1A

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
  # The bit of PULSE_SRC that tells an event.
  EVENT = 0x80
  THRESHOLD_STEP_MG = 63
  # At 400Hz in normal mode, TMLT counts 0.625ms and LTCY 1.25ms.
  TAP_LIMIT_MS = 50
  TAP_LATENCY_MS = 200

  attr_reader :tap_threshold_mg
  # PULSE_SRC of the last tap. Bits 4 to 6 tell the axis (X, Y, Z) and bits 0
  # to 2 the sign.
  attr_reader :pulse_source

  # Without INT1, tapped? reads the sensor each time.
  def initialize(i2c, int1: nil)
    @i2c = i2c
    @int1 = int1
  end

  def who_am_i
    read(REG_WHO_AM_I)
  end

  def start
    standby
    write(XYZ_DATA_CFG, 0x00) # +-2g
    activate
  end

  # Finds single taps on any axis from now on. INT1 stays low from a tap until
  # tapped? or clear_taps.
  def detect_taps(threshold_mg)
    standby
    write(PULSE_CFG, PULSE_SINGLE_XYZ)
    write(PULSE_TMLT, TAP_LIMIT_MS * 8 / 5)
    write(PULSE_LTCY, TAP_LATENCY_MS * 4 / 5)
    write(CTRL_REG4, PULSE_INT)
    write(CTRL_REG5, PULSE_INT) # to INT1
    write_tap_threshold(threshold_mg)
    activate
    clear_taps
  end

  # Drops the taps so far, which were not at the new threshold. The sensor goes
  # on measuring, as the threshold can change without a standby (AN4072).
  def tap_threshold_mg=(mg)
    return if mg == @tap_threshold_mg
    write_tap_threshold(mg)
    clear_taps
  end

  # INT1 is active low, and quicker to look at than the sensor. Reading
  # PULSE_SRC lets go of it.
  def tapped?
    return false if @int1 && @int1.high?
    source = read(PULSE_SRC)
    return false if source & EVENT == 0
    @pulse_source = source
    true
  end

  def clear_taps
    read(PULSE_SRC)
    nil
  end

  # The self-test moves the readings a little, as if the sensor were pushed.
  def self_test=(on)
    standby
    write(CTRL_REG2, on ? SELF_TEST : 0)
    activate
  end

  private

  # Most settings can only change in standby. They are kept through it.
  def standby
    write(CTRL_REG1, 0)
  end

  def activate
    write(CTRL_REG1, CTRL_REG1_400HZ | ACTIVE)
  end

  def write_tap_threshold(mg)
    steps = threshold_steps(mg)
    @i2c.write(ADDRESS, PULSE_THSX, steps, steps, steps) # and Y, Z
    @tap_threshold_mg = mg
  end

  def threshold_steps(mg)
    steps = mg / THRESHOLD_STEP_MG
    return 1 if steps < 1
    return 127 if steps > 127
    steps
  end

  def read(reg)
    @i2c.read(ADDRESS, 1, reg).bytes[0]
  end

  def write(reg, value)
    @i2c.write(ADDRESS, reg, value)
  end
end
