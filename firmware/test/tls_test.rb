require_relative "test_helper"

# Stands in for picoruby-socket. Each open takes the next of outcomes: how long
# it takes, and the message of its error, or nil when it connects.
$LOADED_FEATURES << "socket.rb"
class SSLSocket
  class << self
    attr_accessor :outcomes, :opened
  end

  def self.open(host, port, context)
    @opened << [host, port, context]
    ms, error = @outcomes.shift
    Machine.millis += ms
    raise error if error
    new
  end
end

require "nui/tls"

class TLSTest < Minitest::Test
  RESET = "SSL connection failed: handshake: reset by the peer (-0x0050)"

  def setup
    Machine.millis = 0
    SSLSocket.opened = []
  end

  def open(*outcomes)
    SSLSocket.outcomes = outcomes
    TLS.open("nui.test", 443, :context)
  end

  def test_opens_once_when_it_connects
    assert_instance_of SSLSocket, open([1100, nil])
    assert_equal [["nui.test", 443, :context]], SSLSocket.opened
  end

  def test_tries_again_when_it_is_cut_at_once
    socket = nil
    out, = capture_io { socket = open([150, RESET], [1100, nil]) }
    assert_instance_of SSLSocket, socket
    assert_equal [["nui.test", 443, :context]] * 2, SSLSocket.opened
    assert_equal "nui: #{RESET}, connecting again\n", out
  end

  def test_tries_again_only_once
    error = nil
    capture_io { error = assert_raises(RuntimeError) { open([150, RESET], [150, "second"], [1100, nil]) } }
    assert_equal "second", error.message
    assert_equal 2, SSLSocket.opened.size
  end

  def test_does_not_try_again_after_a_slow_failure
    error = assert_raises(RuntimeError) { open([10_000, "timed out"], [1100, nil]) }
    assert_equal "timed out", error.message
    assert_equal 1, SSLSocket.opened.size
  end
end
