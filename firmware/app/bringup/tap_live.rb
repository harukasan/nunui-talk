# Records taps for about a minute at Board::TAP_THRESHOLD_MG, with the peak
# change of acceleration around each one, to tune the threshold by hand.
# The nui tells what to do by voice, so that it can be done away from the screen.
# Usage (on the device, in irb): load "/home/bringup/tap_live.mrb"
require "machine"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"
load "/home/nui/imu.mrb"

PHASES = [
  ["よわく、あたまを/たたいてください。", "weak"],
  ["ふつーに、あたまを/たたいてください。", "normal"],
  ["からだを/なでたり、つくえに/おいたりしてください。", "handle"],
]
PHASE_MS = 20_000

imu = Imu.new
Voice.volume = Board::VOICE_VOLUME
puts "tap: threshold=#{imu.tap_threshold_mg}mg"
base = imu.acceleration
PHASES.each do |text, label|
  Voice.say(text)
  sleep_ms(300) # the speaker shakes the head
  imu.clear_taps
  puts "tap: phase #{label}"
  started = Machine.board_millis
  peak = 0
  last_report = started
  taps = 0
  while Machine.board_millis - started < PHASE_MS
    a = imu.acceleration
    dev = 0
    3.times do |i|
      d = (a[i] - base[i]).abs
      dev = d if d > dev
      base[i] += (a[i] - base[i]) / 16
    end
    peak = dev if dev > peak
    if imu.tapped?
      taps += 1
      src = imu.pulse_source
      axes = ""
      axes << "x" if src & 0x10 != 0
      axes << "y" if src & 0x20 != 0
      axes << "z" if src & 0x40 != 0
      puts "tap: TAP #{label} t=#{Machine.board_millis - started}ms axes=#{axes} src=0x#{src.to_s(16)} peak=#{peak}mg"
      peak = 0
    elsif Machine.board_millis - last_report > 500
      puts "tap: move #{label} t=#{Machine.board_millis - started}ms peak=#{peak}mg" if peak > 150
      peak = 0
      last_report = Machine.board_millis
    end
  end
  puts "tap: phase #{label} done, #{taps} taps"
end
Voice.say("おわりです。ありがとう。")
