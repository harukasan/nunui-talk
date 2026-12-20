require_relative "test_helper"
require "nui/console"

# Gives each chunk once from read_nonblock, then nil, as the serial port does.
class FakeConsoleIO
  attr_reader :raw_calls

  def initialize(chunks)
    @chunks = chunks
    @raw_calls = 0
  end

  def raw
    @raw_calls += 1
    yield self
  end

  def read_nonblock(_maxlen) = @chunks.shift
end

class ConsoleTest < Minitest::Test
  def lines(console)
    got = []
    console.poll { |line| got << line }
    got
  end

  def test_yields_whole_lines_with_cr_or_lf
    io = FakeConsoleIO.new(["self", "test\r\n foo \n", "bar"])
    console = Console.new(io)
    assert_equal %w[selftest foo], lines(console)
    assert_operator io.raw_calls, :>=, 1
  end

  def test_keeps_a_half_line_until_its_end_comes
    io = FakeConsoleIO.new(["self"])
    console = Console.new(io)
    assert_empty lines(console)
    io.instance_variable_set(:@chunks, ["test\r"])
    assert_equal ["selftest"], lines(console)
  end

  def test_drops_what_goes_past_the_limit
    io = FakeConsoleIO.new(["x" * 100 + "\n"])
    assert_equal ["x" * Console::MAX_BYTES], lines(Console.new(io))
  end

  def test_an_empty_read_is_nothing_more_to_read
    io = FakeConsoleIO.new(["selftest\n", "", "never read\n"])
    assert_equal ["selftest"], lines(Console.new(io))
  end

  def test_a_console_that_raises_is_left_alone
    io = FakeConsoleIO.new([])
    io.define_singleton_method(:read_nonblock) { |_| raise IOError, "gone" }
    console = Console.new(io)
    assert_output(/console: gone \(IOError\), no longer read/) { assert_empty lines(console) }
    assert_output("") { assert_empty lines(console) }
  end

  def test_a_ctrl_c_drops_the_half_line_and_is_told_once
    io = FakeConsoleIO.new(["self\x03selftest\n"])
    console = Console.new(io)
    refute console.interrupted?
    assert_equal ["selftest"], lines(console)
    assert console.interrupted?
    refute console.interrupted?
  end
end
