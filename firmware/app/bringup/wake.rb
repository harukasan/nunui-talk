# Listens for the wake word and prints, every second, the highest probability
# of the word (and of a voice, with the VAD), the model runs and their time.
# Rings the chime each time the word is heard. Use it to see that the model
# runs, how much CPU it takes, and to choose probability_cutoff: say the word
# from where people will, and talk, play music and stay quiet in between.
# Usage (on the device, in irb): load "/home/bringup/wake.mrb"
# Change WORD and VAD below to try another model (VAD = nil goes without it).
require "machine"
require "json"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"

WORD = "/etc/wake_word/nunui_kiite.json"
VAD = "/etc/wake_word/vad.json"
SECONDS = 60

mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, gain: Board::MIC_GAIN,
                 buffer_bytes: 32000).start
manifest = WakeWord.load(WORD)
cutoff = manifest["micro"]["probability_cutoff"]
WakeWord.load(VAD, WakeWord::VAD) if VAD
WakeWord.reset
puts "wake: say #{manifest['wake_word'].inspect} (cutoff #{cutoff}) for #{SECONDS}s"
heard = 0
SECONDS.times do |i|
  # The reader keeps recording into the ring buffer, which nobody reads here.
  10.times do
    mic.clear
    sleep_ms(100)
  end
  word = WakeWord.peak
  line = "wake: #{i + 1}s word=#{(word * 100).round / 100.0}"
  line << " voice=#{(WakeWord.peak(WakeWord::VAD) * 100).round / 100.0}" if VAD
  runs, average_us, max_us = WakeWord.take_stats
  line << " runs=#{runs} avg=#{average_us}us max=#{max_us}us"
  if WakeWord.heard?
    heard += 1
    line << " HEARD"
    WakeWord.enabled = false # the chime is not the word
    Voice.chime(1)
    WakeWord.enabled = true
  end
  puts line
end
puts "wake: heard #{heard} times, mic overflowed=#{mic.overflowed?}"
WakeWord.unload(WakeWord::VAD)
WakeWord.unload(WakeWord::WORD)
mic.stop
