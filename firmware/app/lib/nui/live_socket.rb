require "net/websocket"
require "nui/tls"

# Fits the WebSocket client of picoruby-net-websocket for streaming the
# microphone while waiting for the reply.
module Net
  module WebSocket
    class Client
      # SSLSocket.open has done the TLS handshake already, and the gem's second
      # socket.connect fails with "SSL handshake failed".
      def connect
        @socket = @use_ssl ? TLS.open(@host, @port, @ssl_context) : TCPSocket.new(@host, @port)
        perform_handshake
        true
      end

      # Returns a text or binary message if one has arrived, or nil at once.
      # receive(timeout:) measures the time with Time.now, which is too coarse.
      def poll
        byte0 = @socket.read_nonblock(1)
        return nil if byte0.nil? || byte0.empty?
        opcode, payload = receive_frame(byte0)
        case opcode
        when OPCODE_TEXT, OPCODE_BINARY
          payload
        when OPCODE_CLOSE
          handle_close_frame(payload)
          raise ConnectionClosed.new("Connection closed by server")
        end
      end

      # Returns [:text, payload] or [:binary, payload] if a message has
      # arrived, or nil at once. Answers a ping with a pong, which the gem does
      # not (its receive answers with another ping).
      def poll_frame
        byte0 = @socket.read_nonblock(1)
        return nil if byte0.nil? || byte0.empty?
        opcode, payload = receive_frame(byte0)
        case opcode
        when OPCODE_TEXT then [:text, payload]
        when OPCODE_BINARY then [:binary, payload]
        when OPCODE_PING
          send_frame(OPCODE_PONG, payload)
          nil
        when OPCODE_CLOSE
          handle_close_frame(payload)
          raise ConnectionClosed.new("Connection closed by server")
        end
      end

      # Closes without raising, also when the server has closed already.
      def finish
        close
      rescue => e
        puts "nui: closing the WebSocket: #{e.message}"
        @socket.close rescue nil
      end

      private

      # The gem masks byte by byte in Ruby, 1.7s for 100ms of audio.
      def mask_data(data, mask_key)
        WebSocketMask.apply(data, mask_key)
      end
    end
  end
end

module LiveSocket
  def self.open(host, port, path, ssl_context)
    ws = Net::WebSocket::Client.new("#{ssl_context ? 'wss' : 'ws'}://#{host}:#{port}#{path}")
    ws.ssl_context = ssl_context if ssl_context
    ws.connect
    ws
  end
end
