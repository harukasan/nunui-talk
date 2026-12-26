require_relative "test_helper"

# Stands in for picoruby-socket. Each open takes the next of outcomes: the
# message of its error, or nil when it connects.
$LOADED_FEATURES << "socket.rb"
class SSLSocket
  class << self
    attr_accessor :outcomes, :opened
  end

  def self.open(host, port, context)
    @opened << [host, port, context]
    error = @outcomes.shift
    raise error if error
    new
  end
end

require "nui/tls"

class TLSTest < Minitest::Test
  RESET = "SSL connection failed: handshake: reset by the peer (-0x0050)"

  def setup
    SSLSocket.opened = []
  end

  def open(*outcomes)
    SSLSocket.outcomes = outcomes
    TLS.open("nui.test", 443, :context)
  end

  def test_opens_once_when_it_connects
    assert_instance_of SSLSocket, open(nil)
    assert_equal [["nui.test", 443, :context]], SSLSocket.opened
  end

  def test_tries_again_when_it_is_cut_at_once
    socket = nil
    out, = capture_io { socket = open(RESET, nil) }
    assert_instance_of SSLSocket, socket
    assert_equal [["nui.test", 443, :context]] * 2, SSLSocket.opened
    assert_equal "nui: #{RESET}, connecting again\n", out
  end

  def test_tries_again_only_once
    error = nil
    capture_io { error = assert_raises(RuntimeError) { open(RESET, "second", nil) } }
    assert_equal "second", error.message
    assert_equal 2, SSLSocket.opened.size
  end

  # However soon they come.
  def test_does_not_try_again_after_other_failures
    [
      "SSL connection failed: handshake: X509 - Certificate verification failed, e.g. CRL, CA or signature check failed (-0x2700)",
      "SSL connection failed: handshake: SSL - The operation timed out (-0x6800)",
      "SSL connection failed: setup: SSL - Memory allocation failed (-0x7f00)",
      "SSL connection failed: connect: unknown host (-0x0052)"
    ].each do |message|
      SSLSocket.opened = []
      error = assert_raises(RuntimeError) { open(message, nil) }
      assert_equal message, error.message
      assert_equal 1, SSLSocket.opened.size
    end
  end
end
