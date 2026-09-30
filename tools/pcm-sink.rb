#!/usr/bin/env ruby
# A tiny HTTP server that saves POSTed audio/pcm (16-bit little-endian) as WAV files.
# Use it to check the M5Capsule microphone.
# Usage: tools/pcm-sink.rb [port]   # saves pcm-<time>.wav in the current directory
require "socket"

def read_body(client, headers)
  if headers["transfer-encoding"]&.include?("chunked")
    body = +""
    loop do
      size = client.gets.to_s.strip.split(";").first.to_i(16)
      break if size.zero?
      body << client.read(size)
      client.read(2) # CRLF after each chunk
    end
    client.gets # CRLF after the last chunk
    body
  else
    client.read(headers["content-length"].to_i)
  end
end

def wav(pcm, rate, channels)
  ["RIFF", 36 + pcm.bytesize, "WAVE", "fmt ", 16, 1, channels, rate,
   rate * channels * 2, channels * 2, 16, "data", pcm.bytesize]
    .pack("a4Va4a4VvvVVvva4V") + pcm
end

port = (ARGV[0] || 8788).to_i
server = TCPServer.new("0.0.0.0", port)
puts "Listening on 0.0.0.0:#{port}"
loop do
  client = server.accept
  request_line = client.gets.to_s
  headers = {}
  while (line = client.gets) && line != "\r\n"
    key, value = line.split(":", 2)
    headers[key.strip.downcase] = value.strip
  end
  params = headers["content-type"].to_s.scan(/(\w+)=(\d+)/).to_h
  pcm = read_body(client, headers)
  name = "pcm-#{Time.now.strftime('%H%M%S')}.wav"
  File.binwrite(name, wav(pcm, (params["rate"] || 16000).to_i, (params["channels"] || 1).to_i))
  samples = pcm.unpack("s<*")
  peak = samples.map(&:abs).max || 0
  puts "#{request_line.strip}: #{pcm.bytesize} bytes, #{samples.size / 16000.0}s, peak #{peak} -> #{name}"
  body = %({"saved":"#{name}"})
  client.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: #{body.bytesize}\r\nConnection: close\r\n\r\n#{body}")
  client.close
end
