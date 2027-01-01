require_relative "test_helper"

# The gem's client as far as nui/live_socket.rb uses it. close is the gem's: it
# sends a close frame and waits for the answer, unless the socket is closed.
module Net
  module WebSocket
    class ConnectionClosed < StandardError; end

    class Client
      OPCODE_TEXT = 0x1
      OPCODE_BINARY = 0x2
      OPCODE_CLOSE = 0x8
      OPCODE_PING = 0x9
      OPCODE_PONG = 0xA

      attr_reader :frames

      def initialize(socket, frame, failing: false)
        @socket = socket
        @frame = frame
        @failing = failing
        @frames = []
      end

      def close
        return if @socket.closed?
        send_frame(OPCODE_CLOSE, "")
        Machine.millis += 1000
        @socket.close
      end

      private

      def receive_frame(_byte0) = @frame
      def handle_close_frame(payload) = send_frame(OPCODE_CLOSE, payload)

      def send_frame(opcode, payload)
        raise "reset by the peer" if @failing
        @frames << [opcode, payload]
      end
    end
  end
end
$LOADED_FEATURES << "net/websocket.rb" << "nui/tls.rb"
require "nui/live_socket"

class LiveSocketTest < Minitest::Test
  Client = Net::WebSocket::Client

  class FakeSocket
    def initialize = (@closed = false)
    def closed? = @closed
    def close = (@closed = true)
    def read_nonblock(_bytes) = "\x88"
  end

  def setup
    Machine.millis = 0
    @socket = FakeSocket.new
  end

  def test_answers_the_servers_close_once_and_closes_at_once
    client = Client.new(@socket, [Client::OPCODE_CLOSE, "why"])
    assert_raises(Net::WebSocket::ConnectionClosed) { client.poll_frame }
    client.finish
    assert_equal [[Client::OPCODE_CLOSE, "why"]], client.frames
    assert @socket.closed?
    assert_equal 0, Machine.millis
  end

  def test_closes_also_when_the_close_cannot_be_answered
    client = Client.new(@socket, [Client::OPCODE_CLOSE, "why"], failing: true)
    assert_raises(RuntimeError) { client.poll_frame }
    client.finish
    assert @socket.closed?
    assert_equal 0, Machine.millis
  end
end
