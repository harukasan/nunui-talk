# Counts false taps while the nui speaks at the default volume, and for a moment
# after it stops, at the normal and the speaking thresholds. Do not touch the board.
# Usage (on the device, in irb): load "/home/bringup/tap_self.mrb"
require "machine"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"
load "/home/nui/imu.mrb"

TEXT = "あーーーーーーーーー、ぬいぐるみの/ぬぬいです。おーきな/こえで/はなしています。"
SPEAK_MS = 8000
TAIL_MS = 1500

def watch(imu, label, ms)
  taps = 0
  peak = 0
  base = imu.acceleration
  started = Machine.board_millis
  while Machine.board_millis - started < ms
    yield if block_given?
    a = imu.acceleration
    3.times do |i|
      d = (a[i] - base[i]).abs
      peak = d if d > peak
      base[i] += (a[i] - base[i]) / 16
    end
    if imu.tapped?
      taps += 1
      puts "tap_self: #{label} TAP t=#{Machine.board_millis - started}ms src=0x#{imu.pulse_source.to_s(16)}"
    end
  end
  puts "tap_self: #{label} #{taps} taps, peak=#{peak}mg"
end

imu = Imu.new
Voice.volume = Board::VOICE_VOLUME
[Board::TAP_THRESHOLD_MG, Board::TAP_THRESHOLD_SPEAKING_MG].each do |mg|
  imu.tap_threshold_mg = mg
  sleep_ms(200)
  watch(imu, "#{mg}mg quiet", 2000)
  watch(imu, "#{mg}mg speaking", SPEAK_MS) { Voice.start(TEXT) unless Voice.speaking? }
  Voice.wait
  watch(imu, "#{mg}mg after", TAIL_MS)
end
