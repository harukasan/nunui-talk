require_relative "test_helper"
require "nui/motion"

class MotionTrackerTest < Minitest::Test
  STEP_MS = 20

  def setup
    @tracker = MotionTracker.new
    @ms = 0
  end

  # Feeds the sample for each step of `ms`, from the block given the time
  # since the start of this call.
  def feed_for(ms)
    t = 0
    while t < ms
      x, y, z = yield(t)
      @tracker.feed(@ms, x.round, y.round, z.round)
      @ms += STEP_MS
      t += STEP_MS
    end
  end

  def still(ms, x: 0, y: 1000, z: 0)
    feed_for(ms) { [x, y, z] }
  end

  def events
    list = []
    while (event = @tracker.next_event)
      list << event
    end
    list
  end

  def test_holding_still_head_up_makes_no_event
    still(5000)
    assert_equal [], events
    assert_equal :head_up, @tracker.facing
  end

  def test_turning_over_tells_the_new_facing_and_how_long_the_old_lasted
    still(2000)
    still(1000, y: 0, z: 1000)
    assert_equal [[:face_up, 2000]], events
    assert_equal :face_up, @tracker.facing
  end

  def test_each_facing_has_its_name
    [[[1000, 0, 0], :right_up], [[-1000, 0, 0], :left_up], [[0, -1000, 0], :head_down],
     [[0, 0, 1000], :face_up], [[0, 0, -1000], :face_down], [[0, 1000, 0], :head_up]].each do |(x, y, z), name|
      still(1000, x: x, y: y, z: z)
      assert_equal name, @tracker.facing
    end
  end

  # At 50 degrees from up the old facing holds; at 60 the new one counts.
  def test_a_tilt_near_the_edge_keeps_the_facing
    still(1000)
    still(1000, x: 766, y: 643)
    assert_equal :head_up, @tracker.facing
    still(1000, x: 866, y: 500)
    assert_equal :right_up, @tracker.facing
  end

  def test_a_short_turn_is_not_a_new_facing
    still(1000)
    still(200, y: 0, z: 1000)
    still(1000)
    assert_equal [], events
  end

  # Two lone samples of a facing, with motion between them, are not 300ms of it.
  def test_a_facing_must_be_held_without_moving_between
    still(1000)
    still(20, y: 0, z: 1000)
    still(2000, y: 0, z: 0)
    still(20, y: 0, z: 1000)
    assert_equal [], events.select { |e| e[0] == :face_up }
    assert_equal :head_up, @tracker.facing
  end

  def test_shaking_tells_how_long_it_lasted_once_it_ends
    still(1000)
    feed_for(1500) { |t| [0, (t / 100).even? ? 2000 : 1000, 0] }
    still(1500)
    list = events
    assert_equal 1, list.size
    kind, ms = list[0]
    assert_equal :shaking, kind
    assert_in_delta 1400, ms, 200
  end

  def test_one_bump_is_no_shaking
    still(1000)
    still(40, y: 2000)
    still(2000)
    assert_equal [], events
  end

  def test_falling_tells_how_long_it_fell
    still(1000)
    still(200, y: 0)
    still(500)
    assert_includes events, [:falling, 200]
  end

  def test_a_dip_shorter_than_60ms_is_no_fall
    still(1000)
    still(40, y: 100)
    still(500)
    refute events.any? { |kind, _| kind == :falling }
  end

  [500, 1000].each do |period|
    define_method("test_swinging_every_#{period}ms_tells_the_period") do
      still(1000)
      feed_for(period * 6) { |t| [400 * Math.sin(2 * Math::PI * t / period), 1000, 0] }
      swings = events.select { |kind, _| kind == :swinging }
      refute_empty swings
      swings.each { |_, ms| assert_in_delta period, ms, period * 0.1 }
    end
  end

  def test_swinging_back_and_forth_counts_too
    still(1000)
    feed_for(6000) { |t| [0, 1000, 300 * Math.sin(2 * Math::PI * t / 1000)] }
    assert events.any? { |kind, ms| kind == :swinging && (ms - 1000).abs <= 100 }
  end

  def test_old_events_give_way_to_new_ones
    still(1000)
    (MotionTracker::MAX_EVENTS + 3).times do
      still(400, y: 0, z: 1000)
      still(400)
    end
    assert_equal MotionTracker::MAX_EVENTS, events.size
    assert_operator @tracker.dropped, :>, 0
  end
end
