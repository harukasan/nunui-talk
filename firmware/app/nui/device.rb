# The device API that generated code may use. Keep it in sync with
# server/src/prompts/device-api.md and tools/stub/device.rb.
require "pwm"

class Buzzer
  PIN = 2

  def self.pwm
    @pwm ||= PWM.new(PIN, frequency: 0, duty: 50)
  end

  def self.tone(freq, ms)
    pwm.frequency(freq)
    pwm.duty(50)
    sleep_ms(ms)
    pwm.frequency(0)
  end

  def self.off
    pwm.frequency(0)
  end
end
