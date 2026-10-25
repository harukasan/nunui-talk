# Leaves a half line in the ATMC071 as a reset loop would, and sees what an
# empty line does to it.
# Usage (on the device, in irb): load "/home/bringup/voice_flush.mrb"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"

def raw(bytes, wait_ms = 300)
  Voice.uart.write(bytes)
  sleep_ms(wait_ms)
  answer = String.new
  while Voice.uart.bytes_available > 0
    answer << Voice.uart.read(Voice.uart.bytes_available)
  end
  puts "voice_flush: #{bytes.inspect} -> #{answer.inspect}"
end

raw("\n")
raw("#V\n")
raw("abc" * 400, 500)
raw("#G7\n")
raw("abc" * 400, 500)
raw("\n")
raw("#G7\n")

# What app.rb does at boot
raw("abc" * 400, 500)
puts "voice_flush: reset -> #{Voice.reset.inspect}"
Voice.volume = Board::VOICE_VOLUME
puts "voice_flush: volume #{Board::VOICE_VOLUME} is set"
