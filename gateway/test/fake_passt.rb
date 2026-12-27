#!/usr/bin/env ruby
# Stands in for passt in the tests: sends every frame back as it came. Its
# arguments go to the file $FAKE_PASST_LOG, one line for each start, and
# "quickack" when the library of nunui-gateway is loaded.
require "socket"

File.write(ENV.fetch("FAKE_PASST_LOG"), "#{[*ARGV, *File.read("/proc/self/maps")[/quickack/]].join(" ")}\n", mode: "a")
exit 3 if ENV["FAKE_PASST_BROKEN"]

socket =
  if (at = ARGV.index("--fd"))
    UNIXSocket.for_fd(ARGV[at + 1].to_i)
  else
    UNIXServer.new(ARGV[ARGV.index("--socket") + 1]).accept
  end
begin
  loop { socket.write(socket.readpartial(4096)) }
rescue EOFError, SystemCallError
  # nunui-gateway has closed its side: passt ends then too.
end
