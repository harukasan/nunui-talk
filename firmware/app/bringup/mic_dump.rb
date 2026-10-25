# Records 4 seconds while the ATMC071 speaks and prints the PCM as hex lines
# ("pcm: " and 64 bytes), so that the host can save it as a WAV file.
# Usage (on the device, in irb): load "/home/bringup/mic_dump.mrb"
require "machine"
load "/home/nui/board.mrb"
load "/home/nui/voice.mrb"

mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, buffer_bytes: 32768, gain: Board::MIC_GAIN).start
sleep_ms(300)
while mic.read(3200).bytesize > 0
end
pcm = String.new
Voice.start("こんにちわ。ぬいぐるみの、ぬぬいです。")
while pcm.bytesize < 16000 * 2 * 4
  part = mic.read(3200)
  part.empty? ? sleep_ms(5) : pcm << part
end
Voice.wait
puts "pcm: begin #{pcm.bytesize} bytes, overflowed=#{mic.overflowed?}"
mic.stop
i = 0
while i < pcm.bytesize
  line = "pcm: "
  pcm[i, 64].bytes.each { |b| line << (b < 16 ? "0" : "") << b.to_s(16) }
  puts line
  i += 64
end
puts "pcm: end"
