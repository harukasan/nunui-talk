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

# A stand-in for ToneListener's C side in picoruby-pdm-mic: records how it
# was started, and gives the events a test puts in.
class PDMMic
  class << self
    attr_accessor :tone_started, :tone_events, :tone_current, :tone_levels, :tone_stats, :tone_running

    def tone_reset
      @tone_started = nil
      @tone_events = []
      @tone_current = [nil, 0]
      @tone_levels = []
      @tone_stats = [0, 0, 0]
      @tone_running = true
    end

    def tone_start(freqs, sizes, min_ms)
      @tone_started = [:tone, freqs, sizes, min_ms]
      @tone_running
    end

    def pitch_start(lo, hi, min_ms, cents)
      @tone_started = [:pitch, lo, hi, min_ms, cents]
      @tone_running
    end

    def tone_poll = @tone_events.shift

    def tone_stop
      @tone_started = nil
    end
  end
  tone_reset
end

require_relative "fake_espnow"

# A stand-in for mruby-task. Tasks do not run on CRuby: a test sets their
# status and value, and which task is current.
class Task
  class Error < StandardError; end

  class Queue
    def initialize
      @items = []
    end

    def push(item)
      @items.push(item)
      self
    end

    # Only the non-blocking pop, as nothing else would push while it waits.
    def pop(non_block = false)
      Kernel.raise Error, "queue empty" if @items.empty?
      @items.shift
    end
  end

  class << self
    attr_writer :current

    def current
      @current ||= Task.allocate.tap { |t| t.status = :RUNNING }
    end

    # Records the modes set while a lock is taken; nil as on the root context
    # unless a test sets it.
    attr_accessor :__raise_mode

    def raise_modes
      @raise_modes ||= []
    end

    alias_method :__set_raise_mode, :__raise_mode=
    def __raise_mode=(mode)
      raise_modes << mode
      __set_raise_mode(mode)
    end
  end

  attr_accessor :status, :value
  attr_reader :block, :raised, :terminated

  def initialize(name: nil, priority: 128, &block)
    @status = :READY
    @block = block
  end

  # Records the exception. A test that lets the task take it sets the status.
  def raise(error, message = nil)
    @raised = error
  end

  def terminate
    @terminated = true
    @status = :DORMANT
  end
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
