# Records 16-bit little-endian mono PCM from a PDM microphone.
#
#   mic = PDMMic.new(clk: 7, data: 6, gain: 4)
#   mic.start
#   pcm = mic.read(3200)                 # up to 100ms at 16kHz, "" if nothing yet
#   mic.stop
class PDMMic
  # The DC offset is always removed. `gain` multiplies the samples, and clips them.
  def initialize(clk:, data:, rate: 16000, buffer_bytes: 16384, gain: 1)
    @clk = clk
    @data = data
    @rate = rate
    @buffer_bytes = buffer_bytes
    @gain = gain
  end

  attr_reader :rate

  def start
    _start(@clk, @data, @rate, @buffer_bytes, @gain)
    self
  end
end
