# Checks nui/voice.rb on the ATMC071.
# Usage (on the device, in irb): load "/home/bringup/voice.mrb"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"

puts "voice: version #{Voice.version}"
Voice.volume = 5
Voice.speed = 5
started = Machine.board_millis
Voice.say("こんにちわ。")
puts "voice: said in #{Machine.board_millis - started}ms"

Voice.start("これわ、とちゅうで/とめる/ながい/おはなしです。まだまだ/つづきます。")
puts "voice: started, speaking? #{Voice.speaking?}"
sleep_ms(500)
puts "voice: speaking? #{Voice.speaking?}"
Voice.stop
puts "voice: stopped, speaking? #{Voice.speaking?}"

begin
  Voice.say("かんじ漢字")
rescue Voice::Error => e
  puts "voice: kanji -> #{e.message}"
end
# <ALPHA VAL=...> is E106 on this ATMC071, and <NUM> and <NUMK> work.
Voice.say("いまわ、<NUMK VAL=12 COUNTER=じ>です。")
puts "voice: done"
