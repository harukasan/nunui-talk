# Records 16-bit little-endian mono PCM from a PDM microphone.
#
#   mic = PDMMic.new(clk: 40, data: 41)  # M5Capsule
#   mic.start
#   pcm = mic.read(3200)                 # up to 100ms at 16kHz, "" if nothing yet
#   mic.stop
class PDMMic
  def initialize(clk:, data:, rate: 16000, buffer_bytes: 16384)
    @clk = clk
    @data = data
    @rate = rate
    @buffer_bytes = buffer_bytes
  end

  attr_reader :rate

  def start
    _start(@clk, @data, @rate, @buffer_bytes)
    self
  end
end
