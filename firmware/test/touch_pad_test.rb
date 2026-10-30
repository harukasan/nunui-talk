require_relative "test_helper"

module Board
  PAD_RIGHT = 2
  TOUCH_RISE_PERCENT = 20
  TOUCH_RELEASE_PERCENT = 10
  TOUCH_SETTLE_MS = 300
  TOUCH_HOLD_MS = 250
  TOUCH_STUCK_MS = 30_000
end

# G2's touch reads the next value of `values`, and the last one after that.
module Pad
  class << self
    attr_accessor :values, :started

    def touch_start(*pins) = (@started = pins)

    def touch(_pin)
      @values.size > 1 ? @values.shift : @values.first
    end
  end
end

load File.join(APP, "nui/touch_pad.rb")

class TouchPadTest < Minitest::Test
  def setup
    Machine.millis = 0
    Pad.values = [123_000]
    @pad = TouchPad.new
  end

  # Polls every 20ms for `ms`.
  def poll_for(ms)
    (ms / 20).times do
      @pad.poll
      sleep_ms(20)
    end
  end

  def test_starts_the_touch_on_the_right_hand
    assert_equal [2], Pad.started
  end

  def test_a_hand_on_it_is_a_touch
    poll_for(400)
    refute @pad.touched?
    Pad.values = [180_000]
    poll_for(300)
    assert @pad.touched?
    Pad.values = [123_000]
    refute @pad.poll
  end

  # Until Lightstick finds a lightstick put on the hand and Equip takes the pad.
  def test_a_short_rise_is_not_a_touch
    poll_for(400)
    Pad.values = [180_000]
    poll_for(160)
    Pad.values = [nil]
    poll_for(100)
    refute @pad.touched?
  end

  def test_a_touch_holds_until_it_falls_well_below
    poll_for(400)
    Pad.values = [180_000]
    poll_for(300)
    Pad.values = [140_000]
    poll_for(200)
    assert @pad.touched?
    Pad.values = [130_000]
    refute @pad.poll
  end

  def test_starts_over_after_a_touch_that_does_not_end
    # The filter was still settling, and the baseline was taken too low.
    Pad.values = [100_000]
    poll_for(400)
    Pad.values = [123_000]
    poll_for(1000)
    assert @pad.touched?
    poll_for(30_000)
    refute @pad.touched?
    poll_for(1000)
    refute @pad.touched?
  end

  def test_a_small_rise_is_not_a_touch
    poll_for(400)
    Pad.values = [140_000]
    refute @pad.poll
  end

  def test_waits_for_the_touch_to_settle
    Pad.values = [180_000]
    poll_for(200)
    refute @pad.touched?
  end

  def test_the_baseline_follows_a_slow_drift
    poll_for(400)
    # Up 1% every poll, never 20% above the last.
    50.times do |i|
      Pad.values = [123_000 + 1230 * (i + 1)]
      refute @pad.poll, "poll #{i}"
    end
  end

  # Equip stops the touch while the lightstick is on, and Pad.touch reads nil.
  def test_never_touched_while_the_lightstick_is_on
    poll_for(400)
    Pad.values = [180_000]
    poll_for(300)
    assert @pad.touched?
    Pad.values = [nil]
    refute @pad.poll
    refute @pad.touched?
  end

  def test_settles_again_after_the_lightstick
    poll_for(400)
    Pad.values = [nil]
    poll_for(100)
    Pad.values = [180_000]
    poll_for(200)
    refute @pad.touched?
  end

  def test_a_failed_read_is_not_a_touch
    poll_for(400)
    Pad.values = [nil]
    refute @pad.poll
  end
end
