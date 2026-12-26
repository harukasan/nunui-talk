# Checks that the nui hears tones near 19kHz, such as those of an acoustic
# penlight, and that the recording stays the same while the microphone is read
# at 48kHz for them. It records a moment at 16kHz, listens for 30s, printing
# each event and every second how many dB each tone stood above the noise at
# most, and records a moment during that and after it.
# Usage: stop the app with Ctrl-C on the serial console, then in irb: load "/home/bringup/mic48k.mrb"
# Play tones of 18.5 to 19.5kHz from 1m. With a steady 1kHz tone beside them,
# the three recordings should be about as loud.
require "machine"
require "nui/board"
require "nui/device"

TONES = [18_500, 18_750, 19_000, 19_250, 19_500]
LISTEN_MS = 30_000

mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, gain: Board::MIC_GAIN,
                 buffer_bytes: Board::MIC_BUFFER_BYTES).start

# Prints how loud 250ms of the recording is (the RMS of its samples).
def print_loudness(mic, label)
  mic.clear
  sleep_ms(300)
  samples = mic.read(8000).unpack("v*")
  sum = 0.0
  i = 0
  while i < samples.size
    v = samples[i]
    v -= 0x10000 if v >= 0x8000
    sum += v * v
    i += 1
  end
  puts "mic48k: #{label}: #{samples.size} samples, RMS #{samples.empty? ? 0 : Math.sqrt(sum / samples.size).to_i}"
end

sleep_ms(1000)
print_loudness(mic, "recorded while read at 16kHz")
began = Machine.board_millis
ToneListener.start(freqs: TONES)
puts "mic48k: started in #{Machine.board_millis - began}ms"
sleep_ms(1000)
print_loudness(mic, "recorded while read at 48kHz")

puts "mic48k: listening for #{TONES.inspect}"
started = Machine.board_millis
last_print = started
top = Array.new(TONES.size, -100.0)
while Machine.board_millis - started < LISTEN_MS
  while (event = ToneListener.poll)
    puts "mic48k:   #{event[0] ? TONES[event[0]] : '-'} #{event[1]}ms"
  end
  levels = ToneListener.levels
  i = 0
  while i < levels.size
    top[i] = levels[i] if levels[i] > top[i]
    i += 1
  end
  if Machine.board_millis - last_print >= 1000
    puts "mic48k:   dB #{top.inspect}"
    top = Array.new(TONES.size, -100.0)
    last_print = Machine.board_millis
  end
  sleep_ms(10)
end
stats = ToneListener.stats
puts "mic48k: dropped #{stats[0]} events, lost #{stats[1]} samples, longest window #{stats[2]}us, overflowed=#{mic.overflowed?}"
ToneListener.stop
sleep_ms(1000)
print_loudness(mic, "recorded while read at 16kHz again")
mic.stop
