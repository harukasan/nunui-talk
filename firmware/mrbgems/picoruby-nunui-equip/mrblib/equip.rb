# The lightstick on LINE_R (the nui's left hand). While it is on, LINE_R idles at 5V
# to charge the lightstick, and C code cuts it within a few ms on a short.
#
#   Equip.init(data: 4, oe: 5, sense: 2)
#   Equip.start             # => :on, or :short
#   Equip.show(255, 0, 64)  # one SK6812, limited to max_brightness
#   Equip.stop
#   Equip.stop(touch: false) # keeps the touch off the pad, to read it
#   Equip.state             # => :off, :on or :short
module Equip
  STATES = [:off, :on, :short]

  def self.init(data:, oe:, sense:)
    _init(data, oe, sense)
  end

  def self.start
    STATES[_start]
  end

  # Takes r, g, b for one LED, or an Array of [r, g, b] for several.
  def self.show(*colors)
    colors = [colors] if colors[0].is_a?(Integer)
    rgb = String.new
    colors.each do |color|
      color.each { |v| rgb << ([[v.to_i, 0].max, 255].min).chr }
    end
    STATES[_show(rgb)]
  end

  # With touch: false, the touch on the pad stays stopped, so that a moment's
  # cut reads the pad as the lightstick leaves it.
  def self.stop(touch: true)
    _stop(touch)
  end

  def self.state
    STATES[_state]
  end
end
