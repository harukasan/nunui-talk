# The device API that generated code may use. Keep it in sync with
# server/src/prompts/device-api.md and tools/stub/device.rb.

# The M5Capsule's buzzer is gone, and G2 is a palm contact on this board, so
# Buzzer only logs until device-api.md describes the new devices.
class Buzzer
  def self.tone(freq, ms)
    puts "[Buzzer.tone] #{freq}Hz #{ms}ms (no buzzer on this board)"
    sleep_ms(ms)
  end

  def self.off
  end
end
