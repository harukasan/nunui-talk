require_relative "test_helper"
require_relative "fake_mma8451q"

class MMA8451QTest < Minitest::Test
  def setup
    @i2c = FakeMMA8451Q.new
    @sensor = MMA8451Q.new(@i2c)
    @sensor.start
  end

  def registers = @i2c.registers

  def test_start_measures_2g_at_400hz
    assert_equal 0x09, registers[0x2A]
    assert_equal 0x00, registers[0x0E]
    assert_equal MMA8451Q::WHO_AM_I, @sensor.who_am_i
  end

  # The settings of AN4072's single tap example, but for the thresholds and a
  # latency of 200ms.
  def test_detect_taps_sets_a_single_pulse_on_int1
    @sensor.detect_taps(1000)
    assert_equal 0x55, registers[0x21]
    assert_equal [15, 15, 15], [registers[0x23], registers[0x24], registers[0x25]]
    assert_equal 80, registers[0x26] # 50ms of 0.625ms
    assert_equal 160, registers[0x27] # 200ms of 1.25ms
    assert_equal 0x08, registers[0x2D]
    assert_equal 0x08, registers[0x2E]
    assert @i2c.active?
  end

  def test_the_threshold_changes_without_a_standby
    @sensor.detect_taps(1000)
    @i2c.standbys = 0
    @sensor.tap_threshold_mg = 2000
    assert_equal [31, 31, 31], [registers[0x23], registers[0x24], registers[0x25]]
    assert_equal 0, @i2c.standbys
  end

  def test_the_threshold_stays_within_the_register
    @sensor.detect_taps(10)
    assert_equal 1, registers[0x23]
    @sensor.tap_threshold_mg = 9000
    assert_equal 127, registers[0x23]
  end

  # A tap from before the change is not one at the new threshold.
  def test_a_new_threshold_drops_the_taps_so_far
    @sensor.detect_taps(1000)
    registers[0x22] = 0xC4
    @sensor.tap_threshold_mg = 1000
    assert_equal 0xC4, registers[0x22]
    @sensor.tap_threshold_mg = 2000
    refute @sensor.tapped?
    assert_equal 2000, @sensor.tap_threshold_mg
  end

  def test_tapped_tells_each_tap_once
    registers[0x22] = 0xC4 # from before detect_taps
    @sensor.detect_taps(1000)
    refute @sensor.tapped?
    sleep_ms(200)
    registers[0x22] = 0xC4
    assert @sensor.tapped?
    assert_equal 0xC4, @sensor.pulse_source
    refute @sensor.tapped?
    registers[0x22] = 0x44 # no event
    refute @sensor.tapped?
    assert_equal 0xC4, @sensor.pulse_source
  end

  # Tapping a nui by hand, X ended first and Y 20ms later.
  def test_a_tap_on_two_axes_is_one
    @sensor.detect_taps(1000)
    registers[0x22] = 0x90
    assert @sensor.tapped?
    sleep_ms(20)
    registers[0x22] = 0xA0
    refute @sensor.tapped?
    assert_equal 0x90, @sensor.pulse_source
    sleep_ms(180)
    registers[0x22] = 0xA0
    assert @sensor.tapped?
  end

  # Dropping a nui on a cushion, taps came 60 to 820ms after the fall.
  def test_a_landing_is_no_tap
    @sensor.detect_taps(1000)
    @sensor.detect_falls(threshold_mg: 315, ms: 120)
    registers[0x16] = 0x80
    refute @sensor.tapped?
    [60, 40, 720].each do |ms|
      sleep_ms(ms)
      registers[0x22] = 0xC0
      refute @sensor.tapped?
    end
    assert @sensor.fell?
    sleep_ms(180)
    registers[0x22] = 0xC0
    assert @sensor.tapped?
  end

  def test_the_sensor_is_read_only_while_int1_is_low
    sensor = MMA8451Q.new(@i2c, int1: FakeInt1.new(@i2c))
    sensor.start
    sensor.detect_taps(1000)
    sensor.detect_falls(threshold_mg: 315, ms: 120)
    @i2c.reads = 0
    refute sensor.tapped?
    refute sensor.fell?
    assert_equal 0, @i2c.reads
    registers[0x22] = 0xC4
    assert sensor.tapped?
    assert_equal 1, @i2c.reads # both sources at once
  end

  # The settings of AN4070's freefall example, at 400Hz.
  def test_detect_falls_sets_a_latched_freefall_on_int1
    @sensor.detect_taps(1000)
    @sensor.detect_falls(threshold_mg: 315, ms: 120)
    assert_equal 0xB8, registers[0x15]
    assert_equal 5, registers[0x17]
    assert_equal 48, registers[0x18] # 120ms of 2.5ms
    assert_equal [0x0C, 0x0C], [registers[0x2D], registers[0x2E]] # with the taps
    @sensor.detect_taps(1000)
    assert_equal [0x0C, 0x0C], [registers[0x2D], registers[0x2E]]
    assert @i2c.active?
    assert_raises(ArgumentError) { @sensor.detect_falls(threshold_mg: 315, ms: 1000) }
    assert_raises(ArgumentError) { @sensor.detect_falls(threshold_mg: 315, ms: 0) }
  end

  def test_fell_tells_a_fall_once
    registers[0x16] = 0x80 # from before detect_falls
    @sensor.detect_falls(threshold_mg: 315, ms: 120)
    refute @sensor.fell?
    registers[0x16] = 0x80
    assert @sensor.fell?
    refute @sensor.fell?
    registers[0x16] = 0x15 # directions, but no event
    refute @sensor.fell?
  end

  # INT1 stays low until both are read, whichever was asked for.
  def test_a_tap_and_a_fall_share_int1
    sensor = MMA8451Q.new(@i2c, int1: FakeInt1.new(@i2c))
    sensor.start
    sensor.detect_taps(1000)
    sensor.detect_falls(threshold_mg: 315, ms: 120)
    registers[0x16] = 0x80
    refute sensor.tapped?
    assert_equal 0, registers[0x16]
    sleep_ms(1000)
    registers[0x22] = 0xC4
    assert sensor.fell?
    refute sensor.fell?
    assert_equal 0, registers[0x22]
    assert sensor.tapped?
    assert_equal 0xC4, sensor.pulse_source
    refute sensor.tapped?
  end

  def test_clear_taps_keeps_a_fall
    registers[0x22] = 0xC4
    registers[0x16] = 0x80
    @sensor.clear_taps
    refute @sensor.tapped?
    assert @sensor.fell?
  end

  def test_the_self_test_keeps_measuring
    @sensor.self_test = true
    assert_equal 0x80, registers[0x2B]
    @sensor.self_test = false
    assert_equal 0x00, registers[0x2B]
    assert @i2c.active?
  end
end
