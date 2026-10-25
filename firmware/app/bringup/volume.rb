# Speaks the same sentence at volume 5 to 8, to compare by ear, and goes back to 5.
# Usage (on the device, in irb): load "/home/bringup/volume.mrb"
require "machine"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"

(5..8).each do |level|
  Voice.volume = level
  puts "volume: #{level}"
  Voice.say("おんりょー/<NUM VAL=#{level}>。こんにちわ、ぬいぐるみの/ぬぬいです。")
  sleep_ms(1500)
end
Voice.volume = 5
puts "volume: back to 5"
