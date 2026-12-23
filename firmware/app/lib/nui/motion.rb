# Turns accelerometer samples into the events of MotionSensor (nui/device.rb):
# which way the body faces, shaking, falling and swinging. It only gets
# samples, so the tests feed it made-up ones.
#
#   tracker = MotionTracker.new
#   tracker.feed(ms, x, y, z, fell)  # mg on the body's axes: x right, y up,
#                                    # z front, and Imu#fell?
#   tracker.next_event               # => [:shaking, 1200] or nil
#
# feed runs on every sample (50 a second), so it loops with while, not blocks.
require "nui/board"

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

  # The average of each axis follows it with this time constant in samples, slow
  # beside half a swing of up to 3 seconds (75 samples). It is the gravity that
  # shaking and swinging are measured from.
  AVERAGE_SAMPLES = 64

  # Shaking: jolts of 700mg or more off the average, SHAKE_COUNT of them in
  # SHAKE_WINDOW_MS, and ends after SHAKE_WINDOW_MS without one. A back and
  # forth is two jolts, in any direction. A tap or a bump rings on for a few
  # samples, so a jolt counts only SHAKE_GAP_MS after the last (shaken by hand,
  # they came 80 to 220ms apart).
  SHAKE_SQ = 700 * 700
  SHAKE_COUNT = 5
  SHAKE_GAP_MS = 80
  # The landing of a fall, and rolling on from there, are not shaking.
  LANDING_MS = 1000
  SHAKE_WINDOW_MS = 1000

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
    @jolt_x = 0
    @jolt_y = 0
    @jolt_z = 0
    @low_since = nil
    @fell = false
    @landed = nil
    @average_x = nil
    @average_y = nil
    @average_z = nil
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

  def feed(ms, x, y, z, fell)
    track_facing(ms, x, y, z, x * x + y * y + z * z)
    track_falling(ms, x, y, z, fell)
    if @average_x.nil?
      @average_x = x * AVERAGE_SAMPLES
      @average_y = y * AVERAGE_SAMPLES
      @average_z = z * AVERAGE_SAMPLES
      return nil
    end
    @average_x += x - @average_x / AVERAGE_SAMPLES
    @average_y += y - @average_y / AVERAGE_SAMPLES
    @average_z += z - @average_z / AVERAGE_SAMPLES
    dx = x - @average_x / AVERAGE_SAMPLES
    dy = y - @average_y / AVERAGE_SAMPLES
    dz = z - @average_z / AVERAGE_SAMPLES
    track_shaking(ms, dx, dy, dz)
    track_swinging(ms, dx, dz)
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

  # The event comes when the shaking has ended, with how long it lasted. A
  # jolt the other way counts even if no sample caught the middle.
  def track_shaking(ms, dx, dy, dz)
    @landed = nil if @landed && ms - @landed >= LANDING_MS
    out = @landed.nil? && dx * dx + dy * dy + dz * dz >= SHAKE_SQ
    if out && (!@shake_out || dx * @jolt_x + dy * @jolt_y + dz * @jolt_z < 0) && (@last_shake.nil? || ms - @last_shake >= SHAKE_GAP_MS)
      @shakes << ms
      @last_shake = ms
      @jolt_x = dx
      @jolt_y = dy
      @jolt_z = dz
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

  # The sensor tells that it fell, and the samples how long: the event comes at
  # the first one that is not falling. If the samples came too late to see the
  # fall, it lasted at least FALL_MS, which the sensor waits for.
  def track_falling(ms, x, y, z, fell)
    @fell = true if fell
    max = Board::FALL_THRESHOLD_MG
    if x.abs <= max && y.abs <= max && z.abs <= max
      @low_since ||= ms
      return
    end
    if @fell
      took = @low_since ? ms - @low_since : 0
      took = Board::FALL_MS if took < Board::FALL_MS
      push([:falling, took])
      @fell = false
      @shakes = [] # nor is the fall shaking
      @landed = ms
    end
    @low_since = nil
  end

  # The event comes when a swing starts, and again when its period changes
  # by more than a fifth.
  def track_swinging(ms, dx, dz)
    px = @swing_x.feed(ms, dx)
    pz = @swing_z.feed(ms, dz)
    period = px || pz
    if period.nil?
      @swinging = nil
      return
    end
    return if @swinging && (period - @swinging).abs * 5 <= @swinging
    @swinging = period
    push([:swinging, period])
  end

  # The swing on one axis: the times the value leaves its average by
  # SWING_MG on alternate sides. Three round trips of about the same length
  # make a swing. The way there and the way back may differ: by hand, one took
  # about twice the other. A light swung slowly at a concert took 1.9 to 2.4s.
  class Swing
    SWING_MG = 150
    MIN_MS = 400
    MAX_MS = 3000
    HALVES = 6
    SPREAD_PERCENT = 25

    def initialize
      @side = 0
      @crossed = nil
      @halves = []
    end

    # Takes the value's distance from its average. Returns the period in ms
    # while swinging, or nil.
    def feed(ms, d)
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
      # Each half with the next is one round trip.
      i = 1
      while i < HALVES
        return nil if (@halves[i - 1] + @halves[i] - half * 2).abs * 100 > half * 2 * SPREAD_PERCENT
        i += 1
      end
      half * 2
    end
  end
end
