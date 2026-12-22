# Turns accelerometer samples into the events of MotionSensor (nui/device.rb):
# which way the body faces, shaking, falling and swinging. It only gets
# samples, so the tests feed it made-up ones.
#
#   tracker = MotionTracker.new
#   tracker.feed(ms, x, y, z)  # mg on the body's axes: x right, y up, z front
#   tracker.next_event         # => [:shaking, 1200] or nil
#
# feed runs on every sample (50 a second), so it loops with while, not blocks.
class MotionTracker
  # Facing names by axis (x, y, z), for the side of that axis that is up.
  FACINGS = [[:right_up, :left_up], [:head_up, :head_down], [:face_up, :face_down]]
  MAX_EVENTS = 64

  # A new way to face counts once its axis is this much over the old one's
  # (55 degrees from the old axis, not 45, so that it does not flicker at the
  # edge), and has stayed so for FACING_MS.
  FACING_MARGIN_PERCENT = 143
  FACING_MS = 300
  # Facing is only judged while the body holds still enough to show gravity:
  # the size of the acceleration within 700 to 1300mg, as squares.
  STILL_MIN_SQ = 700 * 700
  STILL_MAX_SQ = 1300 * 1300

  # Shaking: the size leaves 1g by 700mg or more SHAKE_COUNT times in
  # SHAKE_WINDOW_MS, and ends after SHAKE_WINDOW_MS without one.
  SHAKE_HIGH_SQ = 1700 * 1700
  SHAKE_LOW_SQ = 300 * 300
  SHAKE_COUNT = 3
  SHAKE_WINDOW_MS = 1000

  # Falling: the size under 300mg for FALL_MS or more.
  FALL_SQ = 300 * 300
  FALL_MS = 60

  attr_reader :dropped, :facing

  def initialize
    @events = []
    @dropped = 0
    @facing = nil
    @facing_since = nil
    @candidate = nil
    @candidate_since = nil
    @shakes = []
    @shaking_since = nil
    @last_shake = nil
    @shake_out = false
    @falling_since = nil
    @swing_x = Swing.new
    @swing_z = Swing.new
    @swinging = nil
  end

  # The facing of one sample, without the margin and the wait.
  def self.facing_of(x, y, z)
    ax = x.abs
    ay = y.abs
    az = z.abs
    if ax >= ay && ax >= az
      x >= 0 ? :right_up : :left_up
    elsif ay >= az
      y >= 0 ? :head_up : :head_down
    else
      z >= 0 ? :face_up : :face_down
    end
  end

  def feed(ms, x, y, z)
    sq = x * x + y * y + z * z
    track_facing(ms, x, y, z, sq)
    track_shaking(ms, sq)
    track_falling(ms, sq)
    track_swinging(ms, x, z)
    nil
  end

  def next_event
    @events.shift
  end

  private

  def push(event)
    if @events.size >= MAX_EVENTS
      @events.shift
      @dropped += 1
    end
    @events << event
  end

  # The event says the new facing, with how long the old one lasted.
  def track_facing(ms, x, y, z, sq)
    if sq < STILL_MIN_SQ || sq > STILL_MAX_SQ
      # Moving or falling: a facing seen before it does not count as held.
      @candidate = nil
      return
    end
    seen = MotionTracker.facing_of(x, y, z)
    if seen == @facing
      @candidate = nil
      return
    end
    if @facing
      # Over the margin: the new axis against how far the old one still points up.
      held = up_value(@facing, x, y, z)
      held = 0 if held < 0
      new_value = up_value(seen, x, y, z)
      if new_value * 100 < held * FACING_MARGIN_PERCENT
        @candidate = nil
        return
      end
    end
    unless seen == @candidate
      @candidate = seen
      @candidate_since = ms
      return
    end
    return if ms - @candidate_since < FACING_MS
    push([seen, @candidate_since - @facing_since]) if @facing
    @facing = seen
    @facing_since = @candidate_since
    @candidate = nil
  end

  def up_value(facing, x, y, z)
    case facing
    when :right_up then x
    when :left_up then -x
    when :head_up then y
    when :head_down then -y
    when :face_up then z
    else -z
    end
  end

  # The event comes when the shaking has ended, with how long it lasted.
  def track_shaking(ms, sq)
    out = sq >= SHAKE_HIGH_SQ || sq <= SHAKE_LOW_SQ
    if out && !@shake_out
      @shakes << ms
      @last_shake = ms
    end
    @shake_out = out
    @shakes.shift while !@shakes.empty? && ms - @shakes[0] > SHAKE_WINDOW_MS
    if @shaking_since.nil?
      @shaking_since = @shakes[0] if @shakes.size >= SHAKE_COUNT
    elsif ms - @last_shake > SHAKE_WINDOW_MS
      push([:shaking, @last_shake - @shaking_since])
      @shaking_since = nil
    end
  end

  # The event comes when the fall has ended, with how long it lasted.
  def track_falling(ms, sq)
    if sq < FALL_SQ
      @falling_since ||= ms
      return
    end
    return unless @falling_since
    took = ms - @falling_since
    push([:falling, took]) if took >= FALL_MS
    @falling_since = nil
  end

  # The event comes when a swing starts, and again when its period changes
  # by more than a fifth.
  def track_swinging(ms, x, z)
    px = @swing_x.feed(ms, x)
    pz = @swing_z.feed(ms, z)
    period = px || pz
    if period.nil?
      @swinging = nil
      return
    end
    return if @swinging && (period - @swinging).abs * 5 <= @swinging
    @swinging = period
    push([:swinging, period])
  end

  # The swing on one axis: the times the value crosses its slow average by
  # SWING_MG on alternate sides. Three round trips with half swings of about
  # the same length make a swing, with the round trip as its period.
  class Swing
    SWING_MG = 150
    MIN_MS = 400
    MAX_MS = 2000
    HALVES = 6
    SPREAD_PERCENT = 25
    # The average follows the value with this time constant in samples, slow
    # beside a swing of up to 2 seconds (100 samples).
    AVERAGE_SAMPLES = 64

    def initialize
      @average = nil
      @side = 0
      @crossed = nil
      @halves = []
    end

    # Returns the period in ms while swinging, or nil.
    def feed(ms, v)
      if @average.nil?
        @average = v * AVERAGE_SAMPLES
        return nil
      end
      @average += v - @average / AVERAGE_SAMPLES
      d = v - @average / AVERAGE_SAMPLES
      side = 0
      side = 1 if d > SWING_MG
      side = -1 if d < -SWING_MG
      if side != 0 && side != @side
        @halves << ms - @crossed if @side != 0
        @halves.shift if @halves.size > HALVES
        @side = side
        @crossed = ms
      end
      if @crossed && ms - @crossed > MAX_MS / 2 + MAX_MS / 4
        # Stopped swinging.
        @halves = []
        @side = 0
        @crossed = nil
      end
      period
    end

    private

    def period
      return nil if @halves.size < HALVES
      sum = 0
      i = 0
      while i < HALVES
        sum += @halves[i]
        i += 1
      end
      half = sum / HALVES
      return nil if half * 2 < MIN_MS || half * 2 > MAX_MS
      i = 0
      while i < HALVES
        return nil if (@halves[i] - half).abs * 100 > half * SPREAD_PERCENT
        i += 1
      end
      half * 2
    end
  end
end
