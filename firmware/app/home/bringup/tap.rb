# Looks into the accelerometer: how long an I2C read takes by its size, and
# what each tap on the head looks like, to find why Tap.count counts too few
# or too many.
# Usage: stop the app with Ctrl-C on the serial console, then in irb:
#   load "/home/bringup/tap.mrb"
# When asked, tap the head 3 times, about a second apart. Each tap the sensor
# reports prints with its time and PULSE_SRC (axes and signs), and so does
# each reading that moved more than 150mg from the nui at rest.
require "machine"
require "nui/board"
require "nui/imu"

imu = Imu.new
i2c = imu.instance_variable_get(:@i2c)

# 1, 6 and 32 bytes: a cost that grows with the bytes is the bus, one that
# does not is the driver (or the Ruby call) around each read.
[1, 6, 32].each do |bytes|
  t0 = Machine.board_millis
  i = 0
  while i < 100
    i2c.read(Imu::ADDR, bytes, 0)
    i += 1
  end
  t1 = Machine.board_millis
  puts "tap: an I2C read of #{bytes} bytes took #{(t1 - t0) * 10}us on average"
end
t0 = Machine.board_millis
i = 0
while i < 100
  imu.acceleration
  i += 1
end
puts "tap: Imu#acceleration took #{(Machine.board_millis - t0) * 10}us on average"
# Its Ruby side alone, on bytes already read: what is left is the read.
raw = i2c.read(Imu::ADDR, 6, Imu::OUT_X_MSB)
t0 = Machine.board_millis
i = 0
while i < 100
  data = raw.bytes
  [imu.mg(data[0], data[1]), imu.mg(data[2], data[3]), imu.mg(data[4], data[5])]
  i += 1
end
puts "tap: turning 6 bytes into mg took #{(Machine.board_millis - t0) * 10}us on average"
# A call to a C method that does nothing on the bus, for what any call costs.
t0 = Machine.board_millis
i = 0
while i < 100
  Machine.board_millis
  i += 1
end
puts "tap: a call to Machine.board_millis took #{(Machine.board_millis - t0) * 10}us on average"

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
