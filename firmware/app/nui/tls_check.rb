# Checks that TLS (and mTLS) works within the device's memory.
# Usage (on the device, in irb):
#   load "/home/nui/tls_check.mrb"; tls_check("nunui-talk.example.com")
# It uses the TLS settings in /etc/nui.json, or only /etc/ca.pem if there are none.
require "json"
load "/home/nui/tls.mrb"

def tls_check(host, path = "/healthz")
  config = File.exist?("/etc/nui.json") ? JSON.parse(File.open("/etc/nui.json", "r") { |f| f.read }) : {}
  config["tls"] = true
  puts "before: #{PicoRubyVM.memory_statistics}"
  started = Machine.board_millis
  socket = SSLSocket.open(host, 443, TLS.context(config))
  puts "handshake: #{Machine.board_millis - started}ms, #{socket.ssl_version} #{socket.cipher}"
  puts "during: #{PicoRubyVM.memory_statistics}"
  socket.write("GET #{path} HTTP/1.1\r\nHost: #{host}\r\nConnection: close\r\n\r\n")
  puts "response: #{socket.gets.to_s.strip}"
  socket.close
  GC.start
  puts "after: #{PicoRubyVM.memory_statistics}"
end
