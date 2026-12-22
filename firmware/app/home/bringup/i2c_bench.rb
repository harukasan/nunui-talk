# Splits the time of an accelerometer read (6 bytes at 400kHz) into ESP-IDF's
# driver, PicoRuby's I2C port and the Ruby call, with the driver's own data in
# the PSRAM (as built) and in the internal RAM.
# Usage: stop the app with Ctrl-C on the serial console, then in irb:
#   load "/home/bringup/i2c_bench.mrb"
# It takes about 15s and makes no sound. The times are in us.
require "nui/board"
require "nui/imu"

module I2CBenchRun
  DIRECT = 0
  PORT = 1
  COUNT = 300

  def self.report(name)
    count, errors, min, median, p90, max, mean = I2CBench.result
    puts "bench: #{name}: median #{us(median)} min #{us(min)} p90 #{us(p90)} max #{us(max)} mean #{us(mean)} (n=#{count}, errors=#{errors})"
    I2CBench.reset
  end

  # The CPU runs at 240MHz.
  def self.us(cycles)
    "#{cycles / 240}.#{cycles % 240 * 10 / 240}"
  end

  def self.c_loop(name, path)
    I2CBench.loop(path, 10) # to warm up the caches
    I2CBench.reset
    I2CBench.loop(path, COUNT)
    report(name)
  end

  # One read for each turn of a Ruby loop; only the C part is timed.
  def self.from_ruby(name, path)
    i = 0
    while i < COUNT
      I2CBench.once(path)
      i += 1
    end
    report(name)
  end

  # The same, after the arithmetic that Imu#acceleration does.
  def self.after_mg(name, path, imu)
    i = 0
    while i < COUNT
      imu.mg(3, 132)
      imu.mg(240, 20)
      imu.mg(5, 64)
      I2CBench.once(path)
      i += 1
    end
    report(name)
  end

  def self.ruby_read(imu)
    i2c = imu.instance_variable_get(:@i2c)
    i = 0
    while i < COUNT
      I2CBench.start
      i2c.read(0x1D, 6, 0x01)
      I2CBench.stop
      i += 1
    end
    report("7 Ruby I2C#read")
  end

  def self.ruby_acceleration(imu)
    i = 0
    while i < COUNT
      I2CBench.start
      imu.acceleration
      I2CBench.stop
      i += 1
    end
    report("8 Ruby Imu#acceleration")
  end

  def self.nothing
    i = 0
    while i < COUNT
      I2CBench.start
      I2CBench.stop
      i += 1
    end
    report("0 nothing (the cost of timing in Ruby)")
  end

  def self.round(internal, imu)
    unless I2CBench.setup(internal, Board::IMU_SDA, Board::IMU_SCL)
      puts "bench: could not create the bus"
      return
    end
    external_blocks, internal_blocks = I2CBench.placement
    puts "bench: --- asked for #{internal ? "internal RAM" : "the default"}: #{external_blocks} blocks in PSRAM, #{internal_blocks} in internal RAM"
    nothing
    c_loop("1 driver, C loop", DIRECT)
    c_loop("2 port, C loop", PORT)
    from_ruby("3 driver, from Ruby", DIRECT)
    from_ruby("4 port, from Ruby", PORT)
    after_mg("5 driver, after mg", DIRECT, imu)
    after_mg("6 port, after mg", PORT, imu)
    ruby_read(imu)
    ruby_acceleration(imu)
  end
end

imu = Imu.new
puts "bench: who_am_i 0x#{imu.who_am_i.to_s(16)}, at rest #{imu.acceleration.inspect} mg"
# Twice each, to tell a difference from a drift.
I2CBenchRun.round(false, imu)
I2CBenchRun.round(true, imu)
I2CBenchRun.round(false, imu)
I2CBenchRun.round(true, imu)
# Leave the bus as the app would have it.
I2CBench.setup(false, Board::IMU_SDA, Board::IMU_SCL)
puts "bench: at rest #{imu.acceleration.inspect} mg"
puts "bench: done"
