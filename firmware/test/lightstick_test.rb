require_relative "test_helper"

module Board
  EQUIP_DATA = 4
  EQUIP_OE_N = 5
  PAD_RIGHT = 2
  LIGHTSTICK_LOOK_MS = 50
  LIGHTSTICK_DETECT_MV = 200
  LIGHTSTICK_DETECT_COUNT = 3
  LIGHTSTICK_CHECK_MS = 10_000
  LIGHTSTICK_OFF_MS = 500
  LIGHTSTICK_ATTACHED_MV = 2000
  LIGHTSTICK_SHORT_RETRY_MS = 10_000
  LIGHTSTICK_MAX_BRIGHTNESS = 77
  LIGHTSTICK_LEVELS = [[0, 0, 0], [2, 3, 1], [10, 12, 5], [24, 30, 12], [45, 56, 23], [74, 92, 37], [110, 137, 55], [155, 193, 77]]
  LIGHTSTICK_LEVEL = 4
end

# G2 reads the next value of `mvs`, and the last one after that.
module Pad
  class << self
    attr_accessor :mvs, :reads

    def read_mv(pin, pull = :up)
      (@reads ||= []) << [pin, pull]
      @mvs.size > 1 ? @mvs.shift : @mvs.first
    end
  end
end

# Records the calls. `start_result` is what the next start returns.
module Equip
  class << self
    attr_accessor :calls, :start_result, :state, :max_brightness

    def init(data:, oe:, sense:) = (@calls << [:init, data, oe, sense])
    def sense_mv = 0

    def start
      @calls << :start
      @state = @start_result
    end

    def show(*rgb)
      @calls << [:show, rgb]
      @state
    end

    # :cut for a moment's cut that keeps the touch off the pad.
    def stop(touch: true)
      @calls << (touch ? :stop : :cut)
      @state = :off unless @state == :short
    end
  end
end

load File.join(APP, "nui/lightstick.rb")

class LightstickTest < Minitest::Test
  def setup
    Machine.millis = 0
    Pad.mvs = [3300]
    Pad.reads = []
    Equip.calls = []
    Equip.start_result = :on
    Equip.state = :off
    @stick = Lightstick.new(color: [255, 0, 0])
  end

  def poll_for(ms, step = 50)
    (ms / step).times do
      @stick.poll
      Machine.millis += step
    end
  end

  def test_nothing_on_the_hand_leaves_line_r_off
    poll_for(1000)
    assert_equal :none, @stick.mode
    refute_includes Equip.calls, :start
    assert_equal [2, :up], Pad.reads.first
    assert_equal 255, Equip.max_brightness
  end

  def test_three_low_readings_power_the_lightstick_and_show_the_color
    Pad.mvs = [100, 100, 100]
    poll_for(200)
    assert_equal :on, @stick.mode
    assert_includes Equip.calls, :start
    # Red at level 4 is at most 45.
    assert_equal [:show, [45, 0, 0]], Equip.calls.last
  end

  def test_the_level_scales_each_color_by_the_table
    Pad.mvs = [100]
    poll_for(200)
    @stick.color = [255, 255, 255]
    @stick.level = 7
    @stick.poll
    assert_equal [:show, [155, 193, 77]], Equip.calls.last
    @stick.color = [128, 255, 0]
    @stick.level = 1
    @stick.poll
    assert_equal [:show, [1, 3, 0]], Equip.calls.last
    # 0 is off.
    @stick.level = 0
    @stick.poll
    assert_equal [:show, [0, 0, 0]], Equip.calls.last
  end

  def test_the_level_must_be_zero_to_seven
    [-1, 8, nil, 2.5].each do |level|
      assert_raises(ArgumentError) { @stick.level = level }
    end
  end

  def test_one_low_reading_is_not_enough
    Pad.mvs = [100, 3300]
    poll_for(500)
    assert_equal :none, @stick.mode
  end

  def test_the_color_is_sent_only_when_it_changes
    Pad.mvs = [100]
    poll_for(500)
    shows = Equip.calls.count { |c| c.is_a?(Array) && c[0] == :show }
    assert_equal 1, shows
    @stick.color = [0, 0, 255]
    @stick.poll
    assert_equal [:show, [0, 0, 23]], Equip.calls.last
  end

  def test_a_short_at_start_waits_before_looking_again
    Pad.mvs = [100]
    Equip.start_result = :short
    poll_for(200)
    assert_equal :short, @stick.mode
    starts = Equip.calls.count(:start)
    poll_for(5000)
    assert_equal starts, Equip.calls.count(:start)
    poll_for(6000)
    assert_operator Equip.calls.count(:start), :>, starts
  end

  def test_a_short_found_by_the_monitor_stops_line_r
    Pad.mvs = [100]
    poll_for(200)
    Equip.state = :short
    @stick.poll
    assert_equal :short, @stick.mode
    assert_equal :stop, Equip.calls.last
  end

  def test_a_lightstick_still_on_the_hand_is_powered_again_after_the_check
    Pad.mvs = [100]
    poll_for(200)
    poll_for(10_000)
    assert_equal :on, @stick.mode
    # The touch stays off the pad, as the lightstick takes it again.
    assert_includes Equip.calls, :cut
    refute_includes Equip.calls, :stop
    assert_equal [:show, [45, 0, 0]], Equip.calls.last
  end

  def test_the_check_finds_that_it_was_taken_off
    Pad.mvs = [100, 100, 100, 3300]
    poll_for(200)
    assert_equal :on, @stick.mode
    poll_for(10_000)
    assert_equal :none, @stick.mode
    # The pad goes back to the touch.
    assert_equal [:cut, :stop], Equip.calls.last(2)
  end
end
