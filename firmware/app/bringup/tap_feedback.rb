# Chimes at each tap, at a few thresholds in turn, so that the threshold can be
# chosen by ear. The nui says each threshold before it starts.
# Usage (on the device, in irb): load "/home/bringup/tap_feedback.mrb"
require "machine"
require "gpio"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"
load "/home/nui/imu.mrb"

THRESHOLDS_MG = [500, 750, 1000]
ROUND_MS = 20_000

imu = Imu.new
Voice.volume = Board::VOICE_VOLUME
THRESHOLDS_MG.each do |mg|
  imu.tap_threshold_mg = Board::TAP_THRESHOLD_SPEAKING_MG
  Voice.say("<NUMK VAL=#{mg}>。たたいてください。")
  sleep_ms(500)
  imu.tap_threshold_mg = mg
  imu.clear_taps
  taps = 0
  started = Machine.board_millis
  last_report = started
  base = imu.acceleration
  peak = 0
  while Machine.board_millis - started < ROUND_MS
    a = imu.acceleration
    3.times do |i|
      d = (a[i] - base[i]).abs
      peak = d if d > peak
      base[i] += (a[i] - base[i]) / 16
    end
    if Machine.board_millis - last_report >= 1000
      int1 = GPIO.read_at(Board::IMU_INT1)
      puts "tap: #{mg}mg t=#{Machine.board_millis - started}ms int1=#{int1} peak=#{peak}mg z=#{a[2]}mg"
      peak = 0
      last_report = Machine.board_millis
    end
    if imu.tapped?
      taps += 1
      puts "tap: #{mg}mg t=#{Machine.board_millis - started}ms src=0x#{imu.pulse_source.to_s(16)}"
      imu.tap_threshold_mg = Board::TAP_THRESHOLD_SPEAKING_MG
      Voice.chime(1)
      sleep_ms(300)
      imu.tap_threshold_mg = mg
      imu.clear_taps
    end
    sleep_ms(5)
  end
  puts "tap: #{mg}mg done, #{taps} taps"
end
imu.tap_threshold_mg = Board::TAP_THRESHOLD_SPEAKING_MG
Voice.say("おわりです。")
