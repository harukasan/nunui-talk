require_relative "test_helper"
require "nui/voice"
require "nui/device"
require "nui/runner"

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
    DeviceRequest.instance_variable_set(:@asked, 0)
    DeviceRequest.instance_variable_set(:@done, 0)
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

  def test_stopping_the_code_forgets_what_it_asked
    Runner.start("Chime.ring", 3)
    DeviceRequest.instance_variable_set(:@asked, 1)
    Runner.stop
    refute DeviceRequest.pending?
  end

  def test_the_time_waiting_for_the_loop_does_not_count
    Runner.start("listen", 1)
    Machine.millis = 31_000
    Runner.waited(20_000)
    assert_nil Runner.poll
    Machine.millis += 1
    assert_equal "Timeout: the code ran longer than 11s", Runner.poll
  end

  def test_waiting_does_not_let_the_code_run_past_an_hour
    Runner.start("loop { listen }", 1)
    Machine.millis = 60 * 60 * 1000
    Runner.waited(60 * 60 * 1000 - 1000)
    assert_nil Runner.poll
    Machine.millis += 1
    Runner.waited(1)
    assert_equal "Timeout: the code ran longer than 3600s", Runner.poll
  end

  def test_the_code_task_may_not_use_files
    Task.current = Task.new(Runner::TASK_NAME)
    error = assert_raises(RuntimeError) { VFS.split("/etc/client.key") }
    assert_equal "the code may not use files", error.message
  ensure
    Task.current = nil
  end

  def test_other_tasks_may_use_files
    Task.current = Task.new("main")
    assert_equal "/etc/nui.json", VFS.split("/etc/nui.json")[1]
    Task.current = nil
    assert_equal "/etc/nui.json", VFS.split("/etc/nui.json")[1]
  end
end
