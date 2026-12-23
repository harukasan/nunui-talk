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

# The sensor's fall detection, without a drop: at 8g it takes lying still for a
# fall, and at the real threshold it does not.
imu.detect_falls(threshold_mg: 8000, ms: Board::FALL_MS)
sleep_ms(Board::FALL_MS * 2)
fell = imu.fell?
imu.detect_falls(threshold_mg: Board::FALL_THRESHOLD_MG, ms: Board::FALL_MS)
sleep_ms(Board::FALL_MS * 2)
still = imu.fell?
puts "orientation: #{fell && !still ? 'ok' : 'NG'} fall detection: at 8000mg #{fell}, at #{Board::FALL_THRESHOLD_MG}mg #{still}"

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
# How long one sample takes, to know the cost of the sampling task, and of
# which part: the readings, whether it fell, the turn to the body's axes, the
# tracker.
tracker = MotionTracker.new
raw = imu.acceleration
t0 = Machine.board_millis
i = 0
while i < 100
  MotionSensor.step(tracker)
  i += 1
end
t1 = Machine.board_millis
i = 0
while i < 100
  imu.acceleration
  i += 1
end
t2 = Machine.board_millis
i = 0
while i < 100
  imu.fell?
  i += 1
end
t3 = Machine.board_millis
i = 0
while i < 100
  MotionSensor.body(raw)
  i += 1
end
t4 = Machine.board_millis
i = 0
while i < 100
  tracker.feed(t4 + i * 20, 0, 1000, 0, false)
  i += 1
end
t5 = Machine.board_millis
puts "orientation: one sample took #{(t1 - t0) * 10}us on average: read #{(t2 - t1) * 10}us, fell? #{(t3 - t2) * 10}us, body #{(t4 - t3) * 10}us, tracker #{(t5 - t4) * 10}us"

# The loop's side of Tap.count.
puts "orientation: tap the head 3 times within 10s"
puts "orientation: #{Tap.count_on(imu, 10, 1500)} taps counted"
