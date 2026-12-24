# Runs on the nui, sent and started by record.py. Speaks the cue of a phase,
# streams the microphone as base64 "P:" lines and prints one "W" line a second.
# The phases with a model listen for the wake word (peaks in the "W" lines, a
# chime when heard); the others only record.
# Usage from the shell: /home/record.mrb PHASE SECONDS
# After a change, compile it again with the host mrbc of the firmware build:
#   mrbc -o record.mrb record.rb
require "machine"
require "nui/board"
require "nui/voice"

PHASES = {
  "A1" => ["nunui_kiite", "いっかいめ。ぬぬいきいて、を、にじゅっかい、いってね。", "いっかいめ、おしまい。"],
  "B" => ["nunui_kiite_pub", "にかいめ。ぬぬいきいて、を、にじゅっかい、いってね。", "にかいめ、おしまい。"],
  "A2" => ["nunui_kiite", "さんかいめ。ぬぬいきいて、を、にじゅっかい、いってね。", "さんかいめ、おしまい。ありがとう。"],
  "T" => ["nunui_kiite", "てすと。", "おわり。"],
  "TP" => ["nunui_kiite_pub", "てすと。", "おわり。"],
  # Recording only: no wake word, no chime.
  "TV" => [nil, "テレビのおとをとります。しばらく、しずかにしていてね。", "テレビのおと、おしまい。"],
  "KIITE" => [nil, "ぬぬいきいて、を、さんじゅっかい、いってね。ばしょや、むきを、かえてね。", "おしまい。"],
  "NEENEE" => [nil, "ねえねえきいて、を、じゅっかい、いってね。", "おしまい。"],
  "NEE" => [nil, "ねえきいて、を、じゅっかい、いってね。", "おしまい。"],
  "ONEGAI" => [nil, "おねがいきいて、を、じゅっかい、いってね。", "おしまい。ありがとう。"]
}
phase = PHASES[ARGV[0].to_s]
sec = ARGV[1].to_i
if phase.nil? || sec <= 0
  puts "usage: record PHASE SECONDS"
else
  model, say, bye = phase
  mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, gain: Board::MIC_GAIN, buffer_bytes: 160000).start
  if model
    m = WakeWord.load("/etc/wake_word/#{model}.json")
    WakeWord.load("/etc/wake_word/vad.json", WakeWord::VAD)
    WakeWord.enabled = false
  end
  Voice.start(say)
  Voice.wait
  if model
    WakeWord.enabled = true
    WakeWord.reset
    puts "READY #{model} #{m["micro"]["probability_cutoff"]}"
  else
    mic.read(160000)
    puts "READY record"
  end
  k = 0
  while k < sec
    k += 1
    n = 0
    while n < 32000
      c = mic.read(3200)
      if c.size == 0
        sleep_ms(5)
      else
        puts "P:" + [c].pack("m0")
        n += c.bytesize
      end
    end
    unless model
      puts "W #{k} 0 0 false 0 0"
      next
    end
    w = WakeWord.peak
    v = WakeWord.peak(WakeWord::VAD)
    h = WakeWord.heard?
    r = WakeWord.take_stats
    puts "W #{k} #{(w * 1000).round} #{(v * 1000).round} #{h} #{r[0]} #{r[2]}"
    if h
      WakeWord.enabled = false
      Voice.chime(1)
      WakeWord.enabled = true
    end
  end
  mic.stop
  WakeWord.enabled = false if model
  puts "FINISHED"
  Voice.start(bye)
  Voice.wait
  if model
    WakeWord.unload(WakeWord::WORD)
    WakeWord.unload(WakeWord::VAD)
  end
  puts "BYE"
end
