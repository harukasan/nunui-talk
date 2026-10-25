# Keeps speaking at the default volume for about 15 seconds, to measure J1.3 (+5V)
# with a tester while the speaker is loud.
# Usage (on the device, in irb): load "/home/bringup/loud.mrb"
require "machine"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"

Voice.volume = Board::VOICE_VOLUME
started = Machine.board_millis
count = 0
while Machine.board_millis - started < 15_000
  Voice.say("あーーーーーーーーー、ぬいぐるみの/ぬぬいです。おーきな/こえで/はなしています。")
  count += 1
end
puts "loud: spoke #{count} times in #{Machine.board_millis - started}ms at volume #{Board::VOICE_VOLUME}"
