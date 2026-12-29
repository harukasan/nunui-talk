require_relative "test_helper"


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

require "nui/lightstick"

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
    refute @stick.attached?
  end

  # Lights it, turns it off and waits until its power is cut.
  def turn_off
    Pad.mvs = [100]
    poll_for(200)
    @stick.color = [0, 0, 0]
    @stick.poll
    assert_equal [:show, [0, 0, 0]], Equip.calls.last
    poll_for(1100)
  end

  def test_dark_for_a_while_cuts_the_power_and_never_powers_it_again
    turn_off
    assert_equal :off, @stick.mode
    # Black goes first, and the touch stays off the pad.
    assert_equal [[:show, [0, 0, 0]], :cut], Equip.calls.last(2)
    assert @stick.attached?
    Equip.calls = []
    # The 100uF still holds G2 up for a while.
    Pad.mvs = [2400] * 20 + [650]
    poll_for(60_000)
    assert_empty Equip.calls
    assert_equal :off, @stick.mode
  end

  def test_level_zero_cuts_the_power_too
    Pad.mvs = [100]
    poll_for(200)
    @stick.level = 0
    poll_for(1100)
    assert_equal :off, @stick.mode
    @stick.color = [0, 255, 0]
    poll_for(100)
    assert_equal :off, @stick.mode
  end

  def test_a_color_after_the_cut_is_shown_at_once
    turn_off
    Equip.calls = []
    @stick.color = [0, 0, 255]
    @stick.poll
    assert_equal [:start, [:show, [0, 0, 23]]], Equip.calls
    assert_equal :on, @stick.mode
    poll_for(5000)
    assert_equal :on, @stick.mode
  end

  def test_a_short_when_lit_again_waits
    turn_off
    Equip.start_result = :short
    @stick.color = [0, 0, 255]
    @stick.poll
    assert_equal :short, @stick.mode
    refute @stick.attached?
  end

  def test_blinking_keeps_the_power
    Pad.mvs = [100]
    poll_for(200)
    Equip.calls = []
    10.times do |i|
      @stick.color = i.even? ? [0, 0, 0] : [255, 0, 0]
      poll_for(500)
    end
    assert_equal :on, @stick.mode
    refute_includes Equip.calls, :start
    refute_includes Equip.calls, :cut
  end

  # The check powers it again, which makes the LED flash.
  def test_no_check_while_it_is_dark
    Pad.mvs = [100]
    poll_for(200)
    poll_for(9500)
    Equip.calls = []
    @stick.color = [0, 0, 0]
    poll_for(3000)
    assert_equal [[:show, [0, 0, 0]], :cut], Equip.calls
  end

  def test_g2_is_left_alone_right_after_the_cut
    turn_off
    Pad.reads = []
    poll_for(800)
    assert_empty Pad.reads
    poll_for(500)
    refute_empty Pad.reads
  end

  def test_taken_off_while_its_power_is_cut
    turn_off
    # One high reading is not enough.
    Pad.mvs = [3200, 650]
    poll_for(2000)
    assert_equal :off, @stick.mode
    Equip.calls = []
    Pad.mvs = [3200]
    poll_for(300)
    assert_equal :none, @stick.mode
    refute @stick.attached?
    # The pad goes back to the touch.
    assert_equal [:stop], Equip.calls
  end

  def test_put_on_while_off_is_found_without_power
    @stick.color = [0, 0, 0]
    Pad.mvs = [650]
    poll_for(20_000)
    assert_equal :off, @stick.mode
    assert @stick.attached?
    assert_equal [:cut], Equip.calls.drop(1)
  end
end
