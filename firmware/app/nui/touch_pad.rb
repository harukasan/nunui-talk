# The touch pad on the hand (LINE_R, G2). It shares LINE_R with the lightstick,
# and Equip stops the touch while it powers LINE_R, so Pad.touch reads nil and
# it is not touched while a lightstick is on. Call poll often, every 20 to 100ms.
#
#   pad = TouchPad.new
#   loop { pad.poll; sleep_ms(20) }
#   pad.touched?
class TouchPad
  def initialize(pin: Board::PAD_RIGHT)
    @pin = pin
    Pad.touch_start(pin)
    # The value without a hand on it, which drifts slowly.
    @baseline = nil
    @touched = false
    @available_at = nil
    # Since when the value has been above the baseline.
    @above_at = nil
  end

  def touched?
    @touched
  end

  def poll
    value = Pad.touch(@pin)
    unless value && value > 0
      forget
      return false
    end
    # The touch starts again after the lightstick, and its filter settles.
    now = Machine.board_millis
    @available_at ||= now
    return false if now - @available_at < Board::TOUCH_SETTLE_MS
    @baseline = value if @baseline.nil? || value < @baseline
    # Lower once above, so that a value near the line does not flicker.
    rise = @above_at ? Board::TOUCH_RELEASE_PERCENT : Board::TOUCH_RISE_PERCENT
    above = value * 100 > @baseline * (100 + rise)
    # A lightstick put on the hand also raises it, until Lightstick finds it
    # and Equip takes the pad, so a touch has to last longer than that.
    @above_at = above ? (@above_at || now) : nil
    # The baseline does not move during a touch, so one taken too low, while
    # the filter was still settling, would hold the touch forever. One that
    # lasts too long starts over.
    if @above_at && now - @above_at >= Board::TOUCH_STUCK_MS
      forget
      return false
    end
    @touched = above && now - @above_at >= Board::TOUCH_HOLD_MS
    @baseline += (value - @baseline) / 16 unless above
    @touched
  end

  private

  def forget
    @baseline = nil
    @touched = false
    @available_at = nil
    @above_at = nil
  end
end
