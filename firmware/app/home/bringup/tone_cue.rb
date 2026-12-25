# tone.rb with the nui saying when to play, and 40s for each part.
# Usage: stop the app with Ctrl-C on the serial console, then in irb: load "/home/bringup/tone_cue.mrb"
require "machine"
require "nui/board"
require "nui/device"
require "nui/voice"

mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, gain: Board::MIC_GAIN,
                 buffer_bytes: Board::MIC_BUFFER_BYTES).start

NAMES = %w[C C# D D# E F F# G G# A A# B]
DIAL = [[1, 2, 3], [4, 5, 6], [7, 8, 9], ["*", 0, "#"]]

def cue(kana)
  Voice.say(kana)
  sleep_ms(1000)
end

def listen_for(label, ms, every_ms)
  puts "tone: #{label} for #{ms / 1000}s"
  started = Machine.board_millis
  last_levels = started
  while Machine.board_millis - started < ms
    event = ToneListener.poll
    if event
      yield event
    elsif Machine.board_millis - last_levels >= every_ms
      puts "tone:   levels #{ToneListener.levels.inspect}"
      last_levels = Machine.board_millis
    else
      sleep_ms(20)
    end
  end
  stats = ToneListener.stats
  puts "tone: #{label}: dropped #{stats[0]} events, lost #{stats[1]} samples, longest window #{stats[2]}us"
  ToneListener.stop
end

cue("どれみを/ならしてください。")
ToneListener.start(notes: 48..84)
listen_for("notes", 40_000, 250) do |event|
  note = event[0]
  name = note ? "#{NAMES[note % 12]}#{note / 12 - 1} (#{note})" : "-"
  puts "tone:   #{name} #{event[1]}ms"
end

cue("だいやるを/ならしてください。")
ToneListener.start(freqs: [[697, 770, 852, 941], [1209, 1336, 1477]], min_ms: 40)
listen_for("touch tones", 40_000, 1000) do |event|
  key = event[0] ? DIAL[event[0][0]][event[0][1]] : "-"
  puts "tone:   #{key} #{event[1]}ms"
end

cue("おわりです。")
mic.stop
