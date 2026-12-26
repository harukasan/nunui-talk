# For the hardware check only (not for main): counts how often the wake word
# is heard with the microphone read at 48kHz and at 16kHz, in turn. The nui
# says when to start; after each one heard it rings the chime.
# Usage: stop the app with Ctrl-C on the serial console, then in irb: load "/home/bringup/wake48k.mrb"
require "machine"
require "json"
require "nui/board"
require "nui/device"
require "nui/voice"

WORD = "/etc/wake_word/nunui_kiite.json"
TONES = [18_500, 18_750, 19_000, 19_250, 19_500]
PART_MS = 40_000

mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, gain: Board::MIC_GAIN,
                 buffer_bytes: Board::MIC_BUFFER_BYTES).start
WakeWord.load(WORD)
WakeWord.enabled = false

def part(mic, label, high)
  if high
    puts "wake48k: started #{ToneListener.start(freqs: TONES).inspect}"
  else
    ToneListener.stop
  end
  sleep_ms(500)
  Voice.say("じゅっかい/よんでね。")
  sleep_ms(500)
  WakeWord.enabled = true
  WakeWord.reset
  WakeWord.peak
  WakeWord.take_stats
  heard = 0
  started = Machine.board_millis
  printed = started
  while Machine.board_millis - started < PART_MS && heard < 10
    if WakeWord.heard?
      heard += 1
      puts "wake48k: #{label}: #{heard} at #{Machine.board_millis - started}ms"
      WakeWord.enabled = false # the chime is not the word
      Voice.chime(1)
      WakeWord.enabled = true
      WakeWord.reset
    end
    if Machine.board_millis - printed >= 1000
      printed = Machine.board_millis
      runs, average_us, max_us = WakeWord.take_stats
      puts "wake48k: #{label}: peak=#{(WakeWord.peak * 100).round / 100.0} runs=#{runs} avg=#{average_us}us max=#{max_us}us"
    end
    mic.clear
    sleep_ms(20)
  end
  WakeWord.enabled = false
  puts "wake48k: #{label}: heard #{heard}, stats #{ToneListener.stats.inspect}, overflowed=#{mic.overflowed?}"
end

part(mic, "48kHz", true)
part(mic, "16kHz", false)
Voice.say("おわりです。")
WakeWord.unload(WakeWord::WORD)
mic.stop
