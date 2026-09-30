require "socket"

# POSTs a body with chunked transfer encoding, so the body does not have to fit in RAM.
#
#   post = StreamPost.new("192.168.0.10", 8787, "/v1/talk", "audio/pcm; rate=16000; channels=1")
#   post.write(pcm) # as many times as needed
#   status, body = post.finish
class StreamPost
  def initialize(host, port, path, content_type, ssl_context: nil)
    @socket = if ssl_context
      SSLSocket.open(host, port, ssl_context)
    else
      TCPSocket.new(host, port)
    end
    @socket.write(
      "POST #{path} HTTP/1.1\r\n" \
      "Host: #{host}\r\n" \
      "Content-Type: #{content_type}\r\n" \
      "Transfer-Encoding: chunked\r\n" \
      "Connection: close\r\n\r\n"
    )
  end

  def write(data)
    return if data.empty?
    @socket.write("#{data.bytesize.to_s(16)}\r\n", data, "\r\n")
  end

  # Ends the body and returns [status, body] of the response.
  # The response must have Content-Length (Cloudflare Workers sets it for JSON).
  def finish
    @socket.write("0\r\n\r\n")
    status = @socket.gets.to_s.split(" ")[1].to_i
    length = 0
    while (line = @socket.gets) && line != "\r\n"
      name, value = line.split(":", 2)
      length = value.strip.to_i if name.downcase == "content-length"
    end
    body = length > 0 ? @socket.read(length).to_s : ""
    [status, body]
  ensure
    @socket.close
  end
end
