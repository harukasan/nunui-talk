# Stubs of the device API in server/src/prompts/device-api.md.
# They only print the calls so generated code can be checked on the host.

class Buzzer
  def self.tone(freq, ms)
    puts "[Buzzer.tone] #{freq}Hz #{ms}ms"
  end

  def self.off
    puts "[Buzzer.off]"
  end
end

class Imu
  def self.accel
    puts "[Imu.accel]"
    [0.0, 0.0, 1.0]
  end

  def self.gyro
    puts "[Imu.gyro]"
    [0.0, 0.0, 0.0]
  end
end
