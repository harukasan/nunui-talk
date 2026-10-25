# Prints the touch values and the voltages of both palm pads for about 10 seconds.
# Touch, grip or hold the hands while it runs, and compare the numbers.
# Usage (on the device, in irb): load "/home/bringup/pads.mrb"
load "/home/nui/board.mrb"

pins = [Board::PAD_LEFT, Board::PAD_RIGHT]
Pad.touch_start(*pins)
sleep_ms(200) # the filter settles
20.times do
  touch = pins.map { |pin| "G#{pin}=#{Pad.touch(pin)}" }.join(" ")
  up = pins.map { |pin| "G#{pin}=#{Pad.read_mv(pin, :up)}" }.join(" ")
  down = pins.map { |pin| "G#{pin}=#{Pad.read_mv(pin, :down)}" }.join(" ")
  puts "pads: touch #{touch}  pull-up #{up}mV  pull-down #{down}mV"
  sleep_ms(500)
end
Pad.touch_stop
