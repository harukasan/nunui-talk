# Measures how much more a block costs than a while loop on the nui, for the
# array helpers that run in the conversation loop (Runner, DeviceLock).
# Usage: stop the app with Ctrl-C on the serial console, then in irb: load "/home/bringup/bench_block.mrb"
require "machine"

BENCH_N = 2000

class BenchTask
  def initialize(status)
    @status = status
  end

  attr_reader :status
end

def bench(label)
  started = Machine.board_millis
  yield
  ms = Machine.board_millis - started
  puts "bench: #{label}: #{ms}ms for #{BENCH_N}, #{ms * 1000 / BENCH_N}us each"
end

[1, 4].each do |size|
  list = []
  size.times { |i| list << BenchTask.new(i == size - 1 ? :READY : :DORMANT) }
  last = list[size - 1]
  puts "bench: -- #{size} tasks"
  bench("any? with a block") do
    i = 0
    while i < BENCH_N
      list.any? { |t| t.equal?(last) }
      i += 1
    end
  end
  bench("any? with while") do
    i = 0
    while i < BENCH_N
      j = 0
      while j < list.size
        break if list[j].equal?(last)
        j += 1
      end
      i += 1
    end
  end
  bench("select.size with a block") do
    i = 0
    while i < BENCH_N
      list.select { |t| t.status != :DORMANT }.size
      i += 1
    end
  end
  bench("count with while") do
    i = 0
    while i < BENCH_N
      j = 0
      n = 0
      while j < list.size
        n += 1 if list[j].status != :DORMANT
        j += 1
      end
      i += 1
    end
  end
  bench("find with a block") do
    i = 0
    while i < BENCH_N
      list.find { |t| t.status == :READY }
      i += 1
    end
  end
end

def bench_yield
  yield
end

def bench_plain
  nil
end

puts "bench: -- calls"
bench("a method that yields") do
  i = 0
  v = 0
  while i < BENCH_N
    bench_yield { v += 1 }
    i += 1
  end
end
bench("a method without a block") do
  i = 0
  v = 0
  while i < BENCH_N
    bench_plain
    v += 1
    i += 1
  end
end
bench("an empty while") do
  i = 0
  i += 1 while i < BENCH_N
end
