require_relative "test_helper"
load File.join(APP, "nui/voice.rb")
load File.join(APP, "nui/device.rb")
load File.join(APP, "nui/runner.rb")

# A Sandbox whose task state the test sets. `compiles` is what compile returns.
class Sandbox
  class << self
    attr_accessor :last, :compiles
  end

  attr_accessor :state, :result
  attr_reader :stopped, :terminated

  def initialize(_name)
    @state = :SUSPENDED
    Sandbox.last = self
  end

  def compile(_script, filename:) = Sandbox.compiles
  def execute = (@state = :RUNNING)
  def stop = (@stopped = true)
  def terminate = (@terminated = true)
end

class RunnerTest < Minitest::Test
  def setup
    Machine.millis = 0
    Sandbox.compiles = true
    Runner.instance_variable_set(:@sandbox, nil)
    Chime.instance_variable_set(:@requested, 0)
    Chime.instance_variable_set(:@played, 0)
    Voice.instance_variable_set(:@uart, FakeUART.new)
    Voice.instance_variable_set(:@busy, false)
  end

  def test_start_returns_while_the_code_runs
    assert_nil Runner.start("sleep_ms(1000)", 1)
    assert Runner.running?
    assert_nil Runner.poll
    assert Runner.running?
  end

  def test_poll_reports_nothing_when_the_code_ends_well
    Runner.start("puts 1", 1)
    Sandbox.last.state = :DORMANT
    assert_nil Runner.poll
    refute Runner.running?
    assert Sandbox.last.terminated
  end

  def test_poll_reports_an_exception_from_the_code
    Runner.start("raise 'boom'", 1)
    Sandbox.last.state = :DORMANT
    Sandbox.last.result = RuntimeError.new("boom")
    assert_equal "boom (RuntimeError)", Runner.poll
    assert_equal "raise 'boom'", Runner.code
  end

  def test_the_code_may_run_half_again_as_long_as_the_estimate_and_10s
    Runner.start("sleep_ms(180_000)", 180)
    Machine.millis = 280_000
    assert_nil Runner.poll
    Machine.millis += 1
    assert_equal "Timeout: the code ran longer than 280s", Runner.poll
    assert Sandbox.last.stopped
    refute Runner.running?
  end

  def test_the_limit_without_an_estimate_and_at_most
    assert_equal 25, Runner.limit_seconds(nil)
    assert_equal 60 * 60, Runner.limit_seconds(10_000)
  end

  def test_starting_another_code_stops_the_running_one
    Runner.start("sleep_ms(60_000)", 60)
    first = Sandbox.last
    Runner.start("puts 1", 1)
    assert first.stopped
    refute_same first, Sandbox.last
  end

  def test_a_code_that_does_not_compile_does_not_start
    Sandbox.compiles = false
    assert_equal "SyntaxError: the code did not compile", Runner.start("def (", 1)
    refute Runner.running?
    assert_equal "def (", Runner.code
  end

  def test_the_loop_plays_a_requested_chime_once
    uart = Voice.uart
    Chime.instance_variable_set(:@requested, 1)
    assert Chime.requested?
    Chime.play_requested
    Chime.play_requested
    assert_equal ["#J0\n"], uart.written
    refute Chime.requested?
  end

  def test_stopping_the_code_forgets_its_chimes
    Runner.start("3.times { Chime.ring }", 3)
    Chime.instance_variable_set(:@requested, 2)
    Runner.stop
    refute Chime.requested?
  end
end
