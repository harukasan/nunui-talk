# The lightstick on the right hand (LINE_R). Call poll often, every 20 to 100ms.
# It finds a lightstick by the voltage of G2, powers it, shows the color, and
# notices when it is taken off. The C side (Equip) cuts LINE_R on a short.
#
#   stick = Lightstick.new
#   stick.color = [255, 0, 128]
#   stick.level = 3  # 0 (off) to 7, Board::LIGHTSTICK_LEVELS
#   loop { stick.poll; sleep_ms(20) }
require "machine"

class Lightstick
  # :none (watching G2), :on, or :short (waiting before looking again)
  attr_reader :mode
  attr_reader :color
  # 0 (off) to 7: how bright, by Board::LIGHTSTICK_LEVELS.
  attr_reader :level

  def initialize(color: [255, 255, 255], level: Board::LIGHTSTICK_LEVEL)
    Equip.init(data: Board::EQUIP_DATA, oe: Board::EQUIP_OE_N, sense: Board::PAD_RIGHT)
    # The levels cap each color, so Equip sends the values as they are.
    Equip.max_brightness = 255
    @mode = :none
    @color = color
    @level = level
    @dirty = true
    @low = 0
    @looked_at = nil
  end

  def color=(rgb)
    @color = rgb
    @dirty = true
  end

  def level=(level)
    max = Board::LIGHTSTICK_LEVELS.size - 1
    raise ArgumentError, "level must be 0 to #{max}: #{level.inspect}" unless level.is_a?(Integer) && level >= 0 && level <= max
    @level = level
    @dirty = true
  end

  # The color scaled to the full R, G and B of the level.
  def shown
    full = Board::LIGHTSTICK_LEVELS[@level]
    [(@color[0] * full[0] + 127) / 255, (@color[1] * full[1] + 127) / 255, (@color[2] * full[2] + 127) / 255]
  end

  def on?
    @mode == :on
  end

  def poll
    now = Machine.board_millis
    case @mode
    when :none then look(now)
    when :on then keep(now)
    when :short then @mode = :none if now - @short_at >= Board::LIGHTSTICK_SHORT_RETRY_MS
    end
    @mode
  end

  def stop
    Equip.stop
    @mode = :none
    @low = 0
  end

  private

  def look(now)
    return if @looked_at && now - @looked_at < Board::LIGHTSTICK_LOOK_MS
    @looked_at = now
    mv = Pad.read_mv(Board::PAD_RIGHT, :up)
    @low = mv < Board::LIGHTSTICK_DETECT_MV ? @low + 1 : 0
    return if @low < Board::LIGHTSTICK_DETECT_COUNT
    @low = 0
    power(now)
    puts "lightstick: found, #{@mode}"
  end

  def power(now)
    if Equip.start == :on
      @mode = :on
      @checked_at = now
      @dirty = true
    else
      shorted(now)
    end
  end

  def shorted(now)
    Equip.stop
    @mode = :short
    @short_at = now
    puts "lightstick: short on LINE_R (#{Equip.sense_mv}mV), trying again in #{Board::LIGHTSTICK_SHORT_RETRY_MS}ms"
  end

  def keep(now)
    return shorted(now) if Equip.state == :short
    if now - @checked_at >= Board::LIGHTSTICK_CHECK_MS
      return unless attached?
      power(Machine.board_millis)
      return unless on?
    end
    return unless @dirty
    shorted(now) if Equip.show(*shown) == :short
    @dirty = false
  end

  # Cuts LINE_R for a moment and reads G2 with the pull-up. The touch stays
  # off G2 meanwhile, so that it does not drive the pad.
  def attached?
    Equip.stop(touch: false)
    sleep_ms(Board::LIGHTSTICK_OFF_MS)
    mv = Pad.read_mv(Board::PAD_RIGHT, :up)
    return true if mv < Board::LIGHTSTICK_ATTACHED_MV
    puts "lightstick: taken off (#{mv}mV)"
    Equip.stop
    @mode = :none
    @low = 0
    false
  end
end
