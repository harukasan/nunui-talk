# Runs the device code in app/ on CRuby, with the hardware stubbed out.
require "minitest/autorun"

APP = File.expand_path("../app/lib", __dir__)
# app/lib/ is /lib/ on the device, which is on R2P2's $LOAD_PATH.
$LOAD_PATH.unshift APP

# Stand-ins for what PicoRuby provides on the device.
$LOADED_FEATURES << "uart.rb" << "i2c.rb" << "gpio.rb" << "machine.rb"

module Machine
  @millis = 0
  # The signals poll_signal gives, one a call, then nil (none pending).
  @signals = []
  class << self
    attr_accessor :millis, :signals
    def board_millis = @millis
    def poll_signal = @signals.shift
  end
end

def sleep_ms(ms)
  Machine.millis += ms
end

# The real pins and thresholds, so that the tests check what runs.
require "nui/board"

# Answers each line written to it with the next reply, as the ATMC071 would.
class FakeUART
  attr_reader :written

  def initialize(replies = {})
    @replies = replies
    @written = []
    @pending = +""
  end

  def write(data)
    @written << data
    @pending << (data == "$" ? "E255\n>" : @replies.fetch(data.chomp, ">"))
  end

  def bytes_available = @pending.bytesize

  def read(n)
    @pending.slice!(0, n)
  end
end
