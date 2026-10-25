# Powers LINE_R, shows a few colors on the lightstick and turns it off, then
# checks how G2 reads with the lightstick off. Without a lightstick it still
# shows whether LINE_R comes up to 5V (G2 near 3.3V) without a short.
# Usage (on the device, in irb): load "/home/bringup/lightstick.mrb"
require "machine"
load "/home/nui/board.mrb"

Equip.init(data: Board::EQUIP_DATA, oe: Board::EQUIP_OE_N, sense: Board::PAD_RIGHT)
Equip.max_brightness = Board::LIGHTSTICK_MAX_BRIGHTNESS
puts "lightstick: before, G2 pull-up=#{Pad.read_mv(Board::PAD_RIGHT, :up)}mV pull-down=#{Pad.read_mv(Board::PAD_RIGHT, :down)}mV"

started = Machine.board_millis
state = Equip.start
puts "lightstick: start -> #{state} in #{Machine.board_millis - started}ms, G2=#{Equip.sense_mv}mV"
if state == :on
  [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255], [255, 120, 0]].each do |rgb|
    puts "lightstick: show #{rgb.inspect} -> #{Equip.show(*rgb)}, G2=#{Equip.sense_mv}mV"
    sleep_ms(1000)
  end
end
Equip.stop
puts "lightstick: stopped, state #{Equip.state}"
stopped = Machine.board_millis
[0, 100, 300, 500, 1000].each do |at|
  sleep_ms(10) while Machine.board_millis - stopped < at
  puts "lightstick: #{at}ms after stop, G2 pull-up=#{Pad.read_mv(Board::PAD_RIGHT, :up)}mV"
end
