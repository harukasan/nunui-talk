# Reads the MMA8451Q accelerometer. Lying still, one axis shows about 1g.
# Usage (on the device, in irb): load "/home/bringup/imu.mrb"
require "i2c"
load "/home/nui/board.mrb"

ADDR = 0x1D
imu = I2C.new(unit: :ESP32_I2C1, frequency: 100_000, sda_pin: Board::IMU_SDA, scl_pin: Board::IMU_SCL)
reg = ->(r) { imu.read(ADDR, 1, r).bytes[0] }

puts "imu: who_am_i=0x#{reg.call(0x0D).to_s(16)} (expect 0x1a)"
imu.write(ADDR, 0x2A, 0x00)      # CTRL_REG1: standby, so the settings can change
imu.write(ADDR, 0x0E, 0x00)      # XYZ_DATA_CFG: +-2g, 4096 counts/g
imu.write(ADDR, 0x2A, 0x19)      # CTRL_REG1: 100Hz, active
puts "imu: ctrl_reg1=0x#{reg.call(0x2A).to_s(16)} sysmod=#{reg.call(0x0B)}"
sleep_ms(50)
5.times do
  data = imu.read(ADDR, 7, 0x00).bytes
  xyz = [1, 3, 5].map do |i|
    v = (data[i] << 8 | data[i + 1]) >> 2
    v -= 0x4000 if v >= 0x2000
    (v * 1000 / 4096)
  end
  puts "imu: status=0x#{data[0].to_s(16)} x=#{xyz[0]}mg y=#{xyz[1]}mg z=#{xyz[2]}mg"
  sleep_ms(200)
end
imu.write(ADDR, 0x2A, 0x00)
