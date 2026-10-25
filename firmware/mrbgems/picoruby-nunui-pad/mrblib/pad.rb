# The palm pads: touch values and voltages of G1 (left) and G2 (right).
# The ADC1 unit belongs to Pad, so do not use the ADC class with it.
#
#   Pad.touch_start(1, 2)
#   Pad.touch(1)              # => smoothed touch value, larger when touched
#   Pad.read_mv(2)            # => mV with the internal pull-up
#   Pad.read_mv(2, :down)     # => mV with the internal pull-down
#   Pad.touch_stop
module Pad
  PULLS = { none: 0, up: 1, down: 2 }

  def self.touch_start(*pins)
    mask = 0
    pins.each { |pin| mask |= 1 << pin }
    _touch_start(mask)
  end

  def self.read_mv(pin, pull = :up)
    code = PULLS[pull]
    raise ArgumentError, "pull must be :none, :up or :down" unless code
    _read_mv(pin, code)
  end
end
