# The touch pad on the right hand (G2). It shares LINE_R with the lightstick,
# and Equip stops the touch while it powers LINE_R, so it reads only while no
# lightstick is on. Call poll often, every 20 to 100ms.
#
#   pad = TouchPad.new
#   loop { pad.poll(stick.mode == :none); sleep_ms(20) }
#   pad.touched?
class TouchPad
  def initialize(pin: Board::PAD_RIGHT)
    @pin = pin
    Pad.touch_start(pin)
    # The value without a hand on it, which drifts slowly.
    @baseline = nil
    @touched = false
    @available_at = nil
  end

  def touched?
    @touched
  end

  # Reads the pad, when it is `available`.
  def poll(available)
    now = Machine.board_millis
    unless available
      forget
      return false
    end
    # The touch starts again after the lightstick, and its filter settles.
    @available_at ||= now
    return false if now - @available_at < Board::TOUCH_SETTLE_MS
    value = Pad.touch(@pin)
    unless value && value > 0
      forget
      return false
    end
    @baseline = value if @baseline.nil? || value < @baseline
    @touched = value * 100 > @baseline * (100 + Board::TOUCH_RISE_PERCENT)
    @baseline += (value - @baseline) / 16 unless @touched
    @touched
  end

  private

  def forget
    @baseline = nil
    @touched = false
    @available_at = nil
  end
end
