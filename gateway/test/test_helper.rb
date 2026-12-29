# Loads the Ruby part of nunui-gateway into CRuby. What its C part does for it
# (NunuiGateway::Sys) is replaced by a stand-in that remembers what was written.
require "minitest/autorun"
require "json"

module NunuiGateway
  module Sys
    class << self
      attr_accessor :written, :incoming, :names, :spawned, :killed, :statuses

      def reset
        @written = Hash.new { |h, fd| h[fd] = +"" }
        @incoming = Hash.new { |h, fd| h[fd] = [] }
        @names = []
        @spawned = []
        @killed = []
        @statuses = {}
      end

      # The first program is process 100 on fd 50, the next one 101 on 51.
      def spawn(argv, _fd_index)
        raise "fork: no memory" if argv == ["no memory"]
        @spawned << argv
        [99 + @spawned.size, 49 + @spawned.size]
      end

      def kill(pid)
        @killed << pid
        @statuses[pid] = 143
      end

      def exited?(pid) = @statuses[pid]

      def close(_fd) = nil

      def write(fd, data, _ms = 1000)
        @written[fd] << data
        true
      end

      def read(fd, _max)
        @incoming[fd].shift
      end

      def poll(fds, _ms) = fds

      def now = Process.clock_gettime(Process::CLOCK_MONOTONIC, :millisecond)

      def entries(_dir)
        @names
      end

      def uid
        1000
      end
    end
  end
end

Dir[File.expand_path("../mrbgems/nunui-gateway/mrblib/*.rb", __dir__)].sort.each { |file| require file }
