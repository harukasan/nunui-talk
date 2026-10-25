# Records the PDM microphone and prints the level every 100ms, first in silence
# and then while the ATMC071 speaks. A working microphone shows a larger level
# while it speaks. A stuck DATA line shows the same value in every sample.
# Usage (on the device, in irb): load "/home/bringup/mic.mrb"
require "gpio"
require "machine"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"

data = GPIO.new(Board::MIC_DATA, GPIO::IN | GPIO::PULL_DOWN)
low = data.read
data = GPIO.new(Board::MIC_DATA, GPIO::IN | GPIO::PULL_UP)
puts "mic: data with the clock stopped, pull-down=#{low} pull-up=#{data.read}"

# Prints min, max, mean and the mean distance from the mean of each 100ms.
def mic_levels(mic, label, count)
  chunk = String.new
  count.times do
    while chunk.bytesize < 3200
      part = mic.read(3200 - chunk.bytesize)
      part.empty? ? sleep_ms(5) : chunk << part
    end
    bytes = chunk.bytes
    chunk = String.new
    samples = []
    i = 0
    while i < bytes.size
      v = bytes[i] | bytes[i + 1] << 8
      v -= 0x10000 if v >= 0x8000
      samples << v
      i += 2
    end
    sum = 0
    samples.each { |v| sum += v }
    mean = sum / samples.size
    dev = 0
    samples.each { |v| dev += (v - mean).abs }
    puts "mic: #{label} min=#{samples.min} max=#{samples.max} mean=#{mean} dev=#{dev / samples.size}"
  end
end

mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA).start
sleep_ms(300) # the filter settles
while mic.read(3200).bytesize > 0
end
mic_levels(mic, "quiet", 10)
Voice.start("あーーーーーーーーーーーーーーーーーーーーー。")
sleep_ms(200)
mic_levels(mic, "voice", 10)
Voice.wait
puts "mic: overflowed=#{mic.overflowed?}"
mic.stop
