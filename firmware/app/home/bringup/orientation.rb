# Measures how the accelerometer sits in the body, for Board::IMU_AXES, and
# shows MotionSensor's events.
# Usage: stop the app with Ctrl-C on the serial console, then in irb:
#   load "/home/bringup/orientation.mrb"
# Hold the nui still in each way when asked: the line shows the sensor's raw
# [x, y, z], the body's axes and the facing. Then shake, drop onto a cushion
# and swing it, and the events print. Last, tap the head 3 times to count.
require "machine"
require "nui/board"
require "nui/imu"
require "nui/device"

imu = Imu.new
MotionSensor.imu = imu

[
  ["head up (sitting)", :head_up],
  ["head down (upside down)", :head_down],
  ["face up (lying on its back)", :face_up],
  ["face down (lying on its front)", :face_down],
  ["right side up (lying on its left side)", :right_up],
  ["left side up (lying on its right side)", :left_up],
].each do |label, want|
  puts "orientation: hold it #{label}, 5s"
  sleep_ms(5000)
  raw = imu.acceleration
  body = MotionSensor.body(raw)
  got = MotionSensor.orientation
  puts "orientation: #{got == want ? 'ok' : 'NG'} #{label}: raw #{raw.inspect} body #{body.inspect} -> #{got}"
end

puts "orientation: now shake it, drop it onto a cushion, swing it; events for 30s"
MotionSensor.start
started = Machine.board_millis
while Machine.board_millis - started < 30_000
  event = MotionSensor.poll
  puts "orientation: event #{event.inspect}" if event
  sleep_ms(20)
end
MotionSensor.stop
# How long one sample takes, to know the cost of the sampling task.
tracker = MotionTracker.new
t0 = Machine.board_millis
100.times { MotionSensor.step(tracker) }
puts "orientation: one sample took #{(Machine.board_millis - t0) * 10}us on average"

# The loop's side of Tap.count.
puts "orientation: tap the head 3 times within 10s"
puts "orientation: #{Tap.count_on(imu, 10, 1500)} taps counted"
