# The lightstick on the hand (LINE_R). Call poll often, every 20 to 100ms.
# It finds a lightstick by the voltage of G2, powers it, shows the color, and
# notices when it is taken off. The C side (Equip) cuts LINE_R on a short.
# Once it has been dark for a while, its power is cut until the next color.
#
#   stick = Lightstick.new
#   stick.color = [255, 0, 128]
#   stick.level = 3  # 0 (off) to 7, Board::LIGHTSTICK_LEVELS
#   loop { stick.poll; sleep_ms(20) }
require "machine"

class Lightstick
  # :none (watching G2), :on (powered), :off (in the hand, dark, its power
  # cut), or :short (waiting before looking again)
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
    @high = 0
    @looked_at = nil
    # Since when it has shown black while powered.
    @dark_at = nil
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

  # Whether it is in the hand, lit or not.
  def attached?
    @mode == :on || @mode == :off
  end

  def poll
    now = Machine.board_millis
    case @mode
    when :none then look(now)
    when :on then keep(now)
    when :off then rest(now)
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
    dark?(shown) ? cut(now) : power(now)
    puts "lightstick: found, #{@mode}"
  end

  def power(now)
    if Equip.start == :on
      @mode = :on
      @checked_at = now
      @dark_at = nil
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
    # Not while it is dark: powering it again makes the LED flash.
    if @dark_at.nil? && now - @checked_at >= Board::LIGHTSTICK_CHECK_MS
      return unless still_attached?
      power(Machine.board_millis)
      return unless @mode == :on
    end
    if @dirty
      @dirty = false
      rgb = shown
      return shorted(now) if Equip.show(*rgb) == :short
      @dark_at = dark?(rgb) ? (@dark_at || now) : nil
    end
    cut(now) if @dark_at && now - @dark_at >= Board::LIGHTSTICK_DARK_MS
  end

  def dark?(rgb)
    rgb[0] == 0 && rgb[1] == 0 && rgb[2] == 0
  end

  # Cuts its power while it is dark. The touch stays off G2, as the lightstick
  # would read as a hand.
  def cut(now)
    Equip.stop(touch: false)
    @mode = :off
    @cut_at = now
    @high = 0
    @dirty = false
  end

  # Its power is cut. Powers it for a color, or notices when it is taken off.
  def rest(now)
    if @dirty
      @dirty = false
      unless dark?(shown)
        power(now)
        keep(now) if @mode == :on
        return
      end
    end
    return if now - @cut_at < Board::LIGHTSTICK_DRAIN_MS
    return if now - @looked_at < Board::LIGHTSTICK_LOOK_MS
    @looked_at = now
    mv = Pad.read_mv(Board::PAD_RIGHT, :up)
    @high = mv < Board::LIGHTSTICK_ATTACHED_MV ? 0 : @high + 1
    taken_off(mv) if @high >= Board::LIGHTSTICK_DETECT_COUNT
  end

  # Cuts LINE_R for a moment and reads G2 with the pull-up. The touch stays
  # off G2 meanwhile, so that it does not drive the pad.
  def still_attached?
    Equip.stop(touch: false)
    sleep_ms(Board::LIGHTSTICK_OFF_MS)
    mv = Pad.read_mv(Board::PAD_RIGHT, :up)
    return true if mv < Board::LIGHTSTICK_ATTACHED_MV
    taken_off(mv)
    false
  end

  # Gives G2 back to the touch.
  def taken_off(mv)
    puts "lightstick: taken off (#{mv}mV)"
    stop
  end
end
