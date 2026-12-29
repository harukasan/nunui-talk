require_relative "test_helper"
require "nui/voice"
require "nui/device"
require "nui/runner"

# A Sandbox whose task state the test sets. `compiles` is what compile returns.
class Sandbox
  class << self
    # on_execute runs inside execute, as the code's task may start before
    # execute returns.
    attr_accessor :last, :compiles, :on_execute
  end

  attr_accessor :state, :result
  attr_reader :stopped, :terminated

  def initialize(_name)
    @state = :SUSPENDED
    Sandbox.last = self
  end

  def compile(_script, filename:) = Sandbox.compiles
  def execute
    @state = :RUNNING
    Sandbox.on_execute&.call
    true
  end
  def stop = (@stopped = true)
  def terminate = (@terminated = true)
end

class RunnerTest < Minitest::Test
  def setup
    Machine.millis = 0
    Sandbox.compiles = true
    Sandbox.on_execute = nil
    Task.current = nil
    Runner.instance_variable_set(:@sandbox, nil)
    Runner.instance_variable_set(:@tasks, [])
    Runner.instance_variable_set(:@main, nil)
    DeviceRequest.instance_variable_set(:@asked, 0)
    DeviceRequest.instance_variable_set(:@done, 0)
  end

  def test_start_returns_while_the_code_runs
    assert_nil Runner.start("sleep_ms(1000)", 1)
    assert Runner.running?
    assert_nil Runner.poll
    assert Runner.running?
  end

  def test_elapsed_ms_is_the_time_since_the_code_started
    Machine.millis = 5000
    # The code's task may ask before execute returns.
    Sandbox.on_execute = -> { @first = elapsed_ms }
    Runner.start("elapsed_ms", 60)
    assert_equal 0, @first
    Machine.millis += 1500
    Runner.waited(1000)
    assert_equal 1500, elapsed_ms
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

  # Starts a code and makes its own task the current one, as the code does.
  def start_code
    Runner.start("loop { sleep_ms(100) }", 60)
    main = Task.allocate
    main.status = :RUNNING
    Task.current = main
    Runner.enter
    main
  end

  def test_tasks_the_code_starts_are_the_codes
    main = start_code
    task = Task.new { }
    assert Runner.code_task?(main)
    assert Runner.code_task?(task)
    Task.current = nil
    refute Runner.code_task?(Task.new { })
  end

  def test_a_code_runs_up_to_four_tasks_at_once
    start_code
    tasks = Array.new(Runner::MAX_TASKS) { Task.new { } }
    assert_raises(RuntimeError) { Task.new { } }
    tasks[0].status = :DORMANT
    Task.new { }
  end

  # Another task may run between the count and the new task being recorded;
  # the place kept for the new task counts for it.
  def test_a_place_kept_for_a_task_counts_until_the_task_is_recorded
    main = start_code
    children = Array.new(Runner::MAX_TASKS - 1) { Task.new { } }
    place = Runner.reserve_task
    Task.current = children[0]
    assert_raises(RuntimeError) { Task.new { } }
    Task.current = main
    Runner.settle_task(nil, place)
    Task.new { }
  end

  # A task terminated after keeping a place, before it could give it back,
  # holds the place no longer.
  def test_a_place_kept_by_a_task_that_ended_no_longer_counts
    start_code
    children = Array.new(Runner::MAX_TASKS - 1) { Task.new { } }
    Task.current = children[0]
    Runner.reserve_task
    children[0].status = :DORMANT
    Task.current = children[1]
    2.times { Task.new { } }
  end

  # The task that made it may be stopped before it records the new task; the
  # new task then checks the limit itself as it starts.
  def test_a_task_whose_maker_was_stopped_still_keeps_to_the_limit
    start_code
    place = Runner.reserve_task
    orphan = Task.__nui_new { Runner.adopt_current(place) }
    Runner.settle_task(nil, place)
    Runner::MAX_TASKS.times { Task.new { } }
    Task.current = orphan
    assert_raises(RuntimeError) { orphan.block.call }
    refute Runner.code_task?(orphan)
  end

  def test_a_place_is_given_back_when_making_the_task_fails
    start_code
    Task.stub(:__nui_new, ->(*) { raise ArgumentError, "bad" }) do
      Runner::MAX_TASKS.times { assert_raises(ArgumentError) { Task.new { } } }
    end
    Runner::MAX_TASKS.times { Task.new { } }
  end

  def test_a_task_that_fails_fails_the_code
    start_code
    task = Task.new { raise "boom" }
    task.status = :DORMANT
    task.value = RuntimeError.new("boom")
    assert_equal "boom (RuntimeError) in a task of the code", Runner.poll
    refute Runner.running?
  end

  def test_stopping_the_code_stops_its_tasks_and_gives_back_their_locks
    main = start_code
    stubborn = Task.new { }
    Light::LOCK.send(:take, stubborn)
    Task.current = nil
    Runner.stop
    assert_equal Runner::Stop, main.raised
    assert_equal Runner::Stop, stubborn.raised
    # Neither took the exception within STOP_WAIT_MS, so they were terminated.
    assert stubborn.terminated
    assert_nil Light::LOCK.owner
    refute Runner.code_task?(stubborn)
  end

  def test_tasks_end_with_the_code
    main = start_code
    task = Task.new { }
    Task.current = nil
    main.status = :DORMANT
    Sandbox.last.state = :DORMANT
    assert_nil Runner.poll
    assert_equal Runner::Stop, task.raised
    refute main.raised
  end

  def test_the_end_of_the_code_ends_its_espnow_but_not_the_firmwares
    ESPNow.reset
    ESPNow.start
    ESPNow.add_own_peer("02:00:00:00:00:01")
    Runner.start("sleep_ms(1000)", 5)
    ESPNow.add_peer("02:00:00:00:00:02")
    ESPNow.inbox << ["02:00:00:00:00:02", "hello", false, -50]
    Runner.stop
    assert_equal [:own], ESPNow.running
    assert_empty ESPNow.peers
    assert_empty ESPNow.inbox
    assert_equal ["02:00:00:00:00:01"], ESPNow.own_peers.keys
  end

  def test_the_stop_is_no_failure
    start_code
    Task.current = nil
    Sandbox.last.state = :DORMANT
    Sandbox.last.result = Runner::Stop.new("the code was stopped")
    assert_nil Runner.poll
  end

  def test_terminate_on_a_task_of_the_code_stops_it_as_runner_does
    start_code
    blink = Task.new { }
    Light::LOCK.send(:take, blink)
    blink.terminate
    assert_equal Runner::Stop, blink.raised
    assert blink.terminated
    assert_nil Light::LOCK.owner
    assert Runner.running?
  end

  # A task that starts another in its ensure while the code stops: the new one
  # would not be in the list of tasks to stop, so it is refused.
  def test_a_task_started_while_the_code_stops_is_refused
    start_code
    spawner = Task.new { }
    refused = nil
    spawner.define_singleton_method(:raise) do |error, message = nil|
      super(error, message)
      before = Task.current
      Task.current = self
      begin
        Task.new { }
      rescue Runner::Stop => e
        refused = e
      ensure
        Task.current = before
      end
    end
    Task.current = nil
    Runner.stop
    assert_kind_of Runner::Stop, refused
    refute Runner.running?
  end

  # A task may run before Task.new returns in the code's task; it records
  # itself first, so that the tasks it starts are the code's too.
  def test_a_task_that_runs_before_task_new_returns_is_still_the_codes
    main = start_code
    grandchild = nil
    child = Task.new { grandchild = Task.new { } }
    Runner.instance_variable_set(:@tasks, [])
    Task.current = child
    child.block.call
    assert Runner.code_task?(child)
    assert Runner.code_task?(grandchild)
    Task.current = main
    Runner.settle_task(child, Runner.reserve_task)
    assert_equal 2, Runner.instance_variable_get(:@tasks).size
  end

  def test_a_task_that_a_skill_starts_has_the_arguments_of_the_skill
    main = start_code
    main.__nui_skill_args = { count: 3 }
    seen = nil
    child = Task.new(name: "blink") { seen = Skill.args }
    # The skill ended before the task ran.
    main.__nui_skill_args = nil
    Task.current = child
    child.block.call
    assert_equal({ count: 3 }, seen)
    Task.current = main
    assert_equal({}, Skill.args)
  end

  def test_an_exception_of_a_skill_is_known_from_one_of_the_code
    error = RuntimeError.new("だめ")
    [
      [error, error, true],
      # The code rescued the exception of the skill, and failed by itself.
      [error, RuntimeError.new("だめ"), false],
      [nil, error, false],
    ].each do |skills, codes, in_skill|
      start_code.__nui_skill_error = skills
      Sandbox.last.state = :DORMANT
      Sandbox.last.result = codes
      assert_equal "だめ (RuntimeError)", Runner.poll
      assert_equal in_skill, Runner.failed_in_skill?
    end
  end

  def test_an_exception_in_a_task_is_the_skills_when_the_skill_started_the_task
    error = RuntimeError.new("だめ")
    [
      [{}, nil, true],
      # The code's own task failed while a skill ran in another.
      [nil, nil, false],
      # The code's own task ran the skill.
      [nil, error, true],
    ].each do |args, skills, in_skill|
      main = start_code
      main.__nui_skill_args = args
      child = Task.new { raise error }
      Task.current = child
      assert_raises(RuntimeError) { child.block.call }
      Task.current = main
      child.__nui_skill_error = skills
      child.status = :DORMANT
      child.value = error
      assert_equal "だめ (RuntimeError)#{Runner::IN_TASK}", Runner.poll
      assert_equal in_skill, Runner.failed_in_skill?
    end
  end

  def test_skills_that_fail_in_two_tasks_at_once_are_both_known
    start_code
    2.times do |i|
      child = Task.new { }
      child.status = :DORMANT
      child.value = child.__nui_skill_error = RuntimeError.new("だめ#{i}")
    end
    assert_equal "だめ0 (RuntimeError)#{Runner::IN_TASK}", Runner.poll
    assert Runner.failed_in_skill?
  end

  def test_a_timeout_is_the_skills_when_one_runs
    [
      [{}, nil, true],
      # Run in a task of the code.
      [nil, {}, true],
      [nil, nil, false],
    ].each do |mains, childs, in_skill|
      Machine.millis = 0
      main = start_code
      child = Task.new { }
      child.status = :RUNNING
      main.__nui_skill_args = mains
      child.__nui_skill_args = childs
      # A skill failed before, and the code rescued it.
      main.__nui_skill_error = RuntimeError.new("だめ")
      Machine.millis = 101_000
      assert_match(/^Timeout:/, Runner.poll)
      assert_equal in_skill, Runner.failed_in_skill?
    end
  end

  def test_a_task_of_a_code_that_was_replaced_is_stopped_as_it_starts
    start_code
    child = Task.new { flunk "the block must not run" }
    Task.current = nil
    Runner.start("nil", 3)
    Task.current = child
    assert_raises(Runner::Stop) { child.block.call }
    refute Runner.code_task?(child)
  end

  def test_the_codes_task_is_known_even_before_execute_returns
    main = Task.allocate
    main.status = :RUNNING
    known = nil
    Sandbox.on_execute = lambda do
      Task.current = main
      Runner.enter
      known = Runner.code_task?(main)
    end
    assert_nil Runner.start("nil", 3)
    assert known
  end

  def test_a_task_that_starts_after_the_list_was_read_for_stopping_is_stopped
    start_code
    child = Task.new { flunk "the block must not run" }
    Runner.tasks_of_code
    Task.current = child
    assert_raises(Runner::Stop) { child.block.call }
    assert_nil Runner.instance_variable_get(:@list_lock).instance_variable_get(:@owner)
  end
end
