# Checks whether tones near 19kHz (such as those of an acoustic penlight) reach
# the microphone through the fabric. Records at 48kHz, measures the first 3s as
# the quiet level, and then prints every 0.5s how many dB each frequency rose
# above it (the most within that 0.5s). 1000Hz is there to compare with a sound
# anyone can hear.
# Usage: stop the app with Ctrl-C on the serial console (the app's microphone
# at 16kHz stops with it), then in irb: load "/home/bringup/mic48k.mrb"
# Keep quiet for the first 3s, then play tones of 18.5-19.5kHz from 1m away.
require "nui/board"

FREQS = [1000, 17000, 18000, 18500, 18750, 19000, 19250, 19500, 20000]
SECONDS = 60

mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, rate: 48000, gain: Board::MIC_GAIN).start
sleep_ms(300) # the filter settles
mic.probe(FREQS)

# Waits for the next 100ms block. Levels are in tenths of a dB. The recorded
# PCM itself is not used, so it is dropped to keep the buffer from overflowing.
def next_levels(mic)
  loop do
    mic.clear
    levels = mic.probe_levels
    return levels if levels
    sleep_ms(10)
  end
end

def row(values)
  values.map { |v| (v / 10).to_s.rjust(6) }.join
end

next_levels(mic) # the block that was running when the probe started
quiet = Array.new(FREQS.size, 0)
30.times do
  levels = next_levels(mic)
  i = 0
  while i < FREQS.size
    quiet[i] += levels[i]
    i += 1
  end
end
quiet = quiet.map { |v| v / 30 }

puts "mic48k: Hz      #{row(FREQS.map { |f| f * 10 })}"
puts "mic48k: quiet dB#{row(quiet)}"
puts "mic48k: play the tones now (#{SECONDS}s). Rise above quiet in dB:"

peak = Array.new(FREQS.size, -9999)
(SECONDS * 2).times do
  rise = Array.new(FREQS.size, -9999)
  5.times do
    levels = next_levels(mic)
    i = 0
    while i < FREQS.size
      r = levels[i] - quiet[i]
      rise[i] = r if r > rise[i]
      peak[i] = r if r > peak[i]
      i += 1
    end
  end
  puts "mic48k: rise    #{row(rise)}"
end
puts "mic48k: peak    #{row(peak)}"
puts "mic48k: overflowed=#{mic.overflowed?} (the PCM is dropped, so true is fine)"
mic.stop
