# Shows what each tap on the head looks like to the accelerometer, to find why
# Tap.count counts too few or too many.
# Usage: stop the app with Ctrl-C on the serial console, then in irb:
#   load "/home/bringup/tap.mrb"
# When asked, tap the head 3 times, about a second apart. Each tap the sensor
# reports prints with its time and PULSE_SRC (axes and signs), and so does
# each reading that moved more than 150mg from the nui at rest.
require "machine"
require "nui/board"
require "nui/imu"

imu = Imu.new
rest = imu.acceleration
puts "tap: at rest #{rest.inspect} mg"
puts "tap: tap the head 3 times, about a second apart, within 10s"
imu.clear_taps
started = Machine.board_millis
lines = 0
while Machine.board_millis - started < 10_000 && lines < 300
  a = imu.acceleration
  now = Machine.board_millis - started
  moved = (a[0] - rest[0]).abs + (a[1] - rest[1]).abs + (a[2] - rest[2]).abs
  if moved > 150
    puts "tap:   #{now}ms #{a.inspect}"
    lines += 1
  end
  if imu.tapped?
    puts "tap: TAP #{now}ms PULSE_SRC 0x#{imu.pulse_source.to_s(16)}"
    lines += 1
  end
end
imu.clear_taps
puts "tap: done"
