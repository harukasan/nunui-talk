# Sends each line to the ATMC071 and prints the raw answer. Typing kana into
# irb over the serial console does not work, so the lines are here.
# Usage (on the device, in irb): load "/home/bringup/voice_try.mrb"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"

[
  "これわ、とちゅうで/とめる/ながい/おはなしです。",
  "まだまだ/つづきます。",
  "<NUM VAL=12>じ。",
  "<NUMK VAL=12 COUNTER=じ>。",
  "<ALPHA VAL=PicoRuby>。",
  "<ALPHA VAL=abc>。",
  "ぴこるびー。",
].each do |line|
  started = Machine.board_millis
  Voice.send_line(line)
  sleep_ms(10) while Voice.speaking? && Machine.board_millis - started < 20_000
  puts "voice_try: #{line.inspect} -> #{Voice.instance_variable_get(:@answer).inspect} in #{Machine.board_millis - started}ms"
end
