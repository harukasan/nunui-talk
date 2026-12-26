# Loads the Ruby part of nunui-gateway into CRuby. What its C part does for it
# (NunuiGateway::Sys) is replaced by a stand-in that remembers what was written.
require "minitest/autorun"
require "json"

module NunuiGateway
  module Sys
    class << self
      attr_accessor :written, :writes, :incoming, :names

      def reset
        @written = Hash.new { |h, fd| h[fd] = +"" }
        @writes = Hash.new { |h, fd| h[fd] = [] }
        @incoming = Hash.new { |h, fd| h[fd] = [] }
        @names = []
      end

      def write(fd, data, _ms = 1000)
        @written[fd] << data
        @writes[fd] << data.bytesize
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
