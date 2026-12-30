#!/usr/bin/env ruby
# Stands in for the voice program in the tests: takes 0.1 seconds for a line,
# and writes what it does to the file $FAKE_VOICE_LOG.
$stdout.sync = true
log = File.open(ENV.fetch("FAKE_VOICE_LOG"), "a")
log.sync = true
log.puts "start #{ARGV.join(" ")}"
buffer = +""
begin
  loop do
    buffer << $stdin.readpartial(4096)
    while (line = buffer.slice!(/\A[^\n]*\n/))
      line.chomp!
      log.puts line
      sleep 0.1 unless line.start_with?("#")
      print line == "だめ" ? "E105>" : ">"
    end
  end
rescue EOFError
  log.puts "end"
end
