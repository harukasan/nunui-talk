# Checks the tap detection of nui/imu.rb without touching the board: turning
# the self-test on and off moves the readings, which a low threshold sees as taps.
# Usage (on the device, in irb): load "/home/bringup/tap.mrb"
load "/home/nui/board.mrb"
load "/home/nui/imu.mrb"

imu = Imu.new(tap_threshold_mg: 63)
puts "tap: who_am_i=0x#{imu.who_am_i.to_s(16)} still=#{imu.acceleration} tapped=#{imu.tapped?}"
3.times do
  imu.self_test = true
  sleep_ms(100)
  on = imu.acceleration
  tapped_on = imu.tapped?
  imu.self_test = false
  sleep_ms(100)
  puts "tap: self-test on=#{on} tapped=#{tapped_on}, off=#{imu.acceleration} tapped=#{imu.tapped?}"
end
imu.tap_threshold_mg = Board::TAP_THRESHOLD_MG
imu.self_test = true
sleep_ms(100)
imu.self_test = false
sleep_ms(100)
puts "tap: at #{imu.tap_threshold_mg}mg the self-test is not a tap: tapped=#{imu.tapped?}"
puts "tap: now tap the head within 5s"
started = Machine.board_millis
taps = 0
while Machine.board_millis - started < 5000
  taps += 1 if imu.tapped?
  sleep_ms(10)
end
puts "tap: #{taps} taps"
