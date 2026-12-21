# Records 16-bit little-endian mono PCM from a PDM microphone.
#
#   mic = PDMMic.new(clk: 7, data: 6, gain: 4)
#   mic.start
#   pcm = mic.read(3200)                 # up to 100ms at 16kHz, "" if nothing yet
#   mic.stop
#
# Above 16kHz (such as rate: 48000) the PDM clock oversamples 64x instead of
# 128x, and the wake word does not listen. `probe` measures the power of up to
# 12 frequencies over each 100ms, for checking what the microphone hears:
#
#   mic.probe([18500, 19000, 19500])
#   mic.probe_levels                     # => [-123, 456, -98] (0.1dB), nil until the next 100ms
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
