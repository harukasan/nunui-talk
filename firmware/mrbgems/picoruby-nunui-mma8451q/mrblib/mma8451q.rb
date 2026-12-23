# The MMA8451Q accelerometer at 0x1D, measuring +-2g at 400Hz. It finds taps
# and falls by itself, so that none is missed while Ruby is busy.
#
#   sensor = MMA8451Q.new(i2c, int1: GPIO.new(3, GPIO::IN))
#   sensor.start
#   sensor.acceleration       # => [x, y, z] in mg (src/mruby/mma8451q.c)
#   sensor.detect_taps(1000)  # taps over 1000mg
#   sensor.tapped?            # => true once for each tap
#   sensor.detect_falls(threshold_mg: 315, ms: 120)
#   sensor.fell?              # => true if it fell since the last call
class MMA8451Q
  ADDRESS = 0x1D
  WHO_AM_I = 0x1A

  REG_WHO_AM_I = 0x0D
  XYZ_DATA_CFG = 0x0E
  FF_MT_CFG = 0x15
  FF_MT_SRC = 0x16
  FF_MT_THS = 0x17
  FF_MT_COUNT = 0x18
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
  # The interrupts in CTRL_REG4 (on) and CTRL_REG5 (to INT1).
  FF_MT_INT = 0x04
  PULSE_INT = 0x08
  # Freefall on X, Y and Z, latched until FF_MT_SRC is read.
  FREEFALL_XYZ = 0xB8
  # The bit of PULSE_SRC and FF_MT_SRC that tells an event.
  EVENT = 0x80
  THRESHOLD_STEP_MG = 63
  # At 400Hz in normal mode, TMLT counts 0.625ms and LTCY 1.25ms.
  TAP_LIMIT_MS = 50
  TAP_LATENCY_MS = 200
  # The landing of a fall is no tap. Dropped on a cushion, a nui may roll off
  # it, and the second landing came up to 820ms after the last sign of the fall.
  LANDING_MS = 1000

  attr_reader :tap_threshold_mg
  # PULSE_SRC of the last tap. Bits 4 to 6 tell the axis (X, Y, Z) and bits 0
  # to 2 the sign.
  attr_reader :pulse_source

  # Without INT1, tapped? and fell? read the sensor each time.
  def initialize(i2c, int1: nil)
    @i2c = i2c
    @int1 = int1
    @interrupts = 0
    @tap = nil
    @tap_at = nil
    @fall = false
    @fall_at = nil
  end

  def who_am_i
    read(REG_WHO_AM_I)
  end

  def start
    standby
    write(XYZ_DATA_CFG, 0x00) # +-2g
    activate
  end

  # Finds single taps on any axis from now on.
  def detect_taps(threshold_mg)
    standby
    write(PULSE_CFG, PULSE_SINGLE_XYZ)
    write(PULSE_TMLT, TAP_LIMIT_MS * 8 / 5)
    write(PULSE_LTCY, TAP_LATENCY_MS * 4 / 5)
    enable_interrupt(PULSE_INT)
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

  def tapped?
    read_events
    return false unless @tap
    @pulse_source = @tap
    @tap = nil
    true
  end

  def clear_taps
    read_events
    @tap = nil
  end

  # Finds falls from now on: every axis within the threshold for `ms` (up to
  # 637). AN4070 has under 350mg for 120ms or more, a fall of 7cm.
  def detect_falls(threshold_mg:, ms:)
    count = ms * 2 / 5 # 2.5ms each at 400Hz
    raise ArgumentError, "a fall takes 3 to 637ms: #{ms}" if count < 1 || count > 255
    standby
    write(FF_MT_CFG, FREEFALL_XYZ)
    write(FF_MT_THS, threshold_steps(threshold_mg))
    write(FF_MT_COUNT, count)
    enable_interrupt(FF_MT_INT)
    activate
    fell?
    nil
  end

  # Tells each fall once, but a long one again after each `ms` of it.
  def fell?
    read_events
    fell = @fall
    @fall = false
    fell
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

  # Only in standby.
  def enable_interrupt(bit)
    @interrupts |= bit
    write(CTRL_REG4, @interrupts)
    write(CTRL_REG5, @interrupts) # to INT1
  end

  # Taps and falls share INT1, which is active low and quicker to look at than
  # the sensor. It stays low until the sources of both are read, so an event
  # that the caller did not ask for is kept for the one who does. One read takes
  # both, as another task may ask too: between two reads, it would find the tap
  # of a landing without the fall.
  def read_events
    return if @int1 && @int1.high?
    sources = @i2c.read(ADDRESS, PULSE_SRC - FF_MT_SRC + 1, FF_MT_SRC).bytes
    now = Machine.board_millis
    if sources[0] & EVENT != 0
      @fall = true
      @fall_at = now
    end
    source = sources[-1]
    return if source & EVENT == 0
    return if @fall_at && now - @fall_at < LANDING_MS
    # One tap can end on another axis a little later, as a second event.
    return if @tap_at && now - @tap_at < TAP_LATENCY_MS
    @tap = source
    @tap_at = now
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
