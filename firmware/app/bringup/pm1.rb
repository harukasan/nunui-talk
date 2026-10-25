# Reads the M5PM1 a few times to see how steady the voltages are.
# Usage (on the device, in irb): load "/home/bringup/pm1.mrb"
require "i2c"
load "/home/nui/board.mrb"

pm1 = I2C.new(unit: :ESP32_I2C0, frequency: 100_000, sda_pin: Board::PM1_SDA, scl_pin: Board::PM1_SCL)
read_mv = ->(reg) { v = pm1.read(0x6E, 2, reg).unpack("v")[0]; sleep_ms(1); v }

puts "pm1: id=#{pm1.read(0x6E, 2, 0x00).bytes.map { |b| b.to_s(16) }}"
10.times do
  puts "pm1: vbat=#{read_mv.call(0x22)}mV usb=#{read_mv.call(0x26)}mV 5v_in=#{read_mv.call(0x24)}mV"
  sleep_ms(200)
end
