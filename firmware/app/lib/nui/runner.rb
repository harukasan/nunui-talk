# Runs code from the server in a Sandbox, next to the conversation loop.
# One code runs at a time: starting another stops the one running. The code
# may start tasks of its own with Task.new (nui/device.rb), which end with it.
module Runner
  # When the server gives no estimate of how long the code takes.
  DEFAULT_SECONDS = 10
  MAX_SECONDS = 60 * 60
  # Tasks that one code may run at a time, besides its own.
  MAX_TASKS = 4
  # How long the code's tasks have to run their ensure clauses when stopped,
  # before they are terminated.
  STOP_WAIT_MS = 200
  # The end of the error of a task that the code started.
  IN_TASK = " in a task of the code"

  # Raised in the code's tasks to stop them. Not a StandardError, so that a
  # bare rescue in the code does not catch it, and their ensure clauses run,
  # giving back the locks they hold.
  class Stop < Exception; end

  @tasks = []

  # Starts the code and returns at once. Returns nil, or an error message to
  # send to fix.
  def self.start(code, seconds)
    stop
    @run_id = (@run_id || 0) + 1
    @code = code
    @main = nil
    @tasks = []
    @reserved = []
    @failed_in_skill = false
    @list_lock ||= DeviceLock.new("tasks")
    sandbox = Sandbox.new("nui")
    # Wrap the code so that an exception becomes the result instead of killing
    # the task. enter tells which task is the code's own.
    script = "Runner.enter\nbegin\n#{code}\nnil\nrescue Exception => e\ne\nend"
    unless sandbox.compile(script, filename: "(nui)")
      sandbox.terminate
      return "SyntaxError: the code did not compile"
    end
    # Set before execute: the code's task may run before execute returns.
    @sandbox = sandbox
    @begun = Machine.board_millis
    @started = @begun
    unless sandbox.execute
      @sandbox = nil
      sandbox.terminate
      return "the code could not start"
    end
    @limit_seconds = limit_seconds(seconds)
    nil
  end

  # Called by the code's own task as it starts.
  def self.enter
    @main = Task.current
    nil
  end

  # Whether the task is the code's, its own or one that it started.
  def self.code_task?(task)
    return false unless @sandbox && task
    return true if @main.equal?(task)
    includes_task?(@tasks, task)
  end

  # The helpers below loop with while, not blocks, which are slow in mruby
  # (about 0.2ms a call on the nui), as poll runs on every turn of the loop.
  def self.includes_task?(tasks, task)
    i = 0
    while i < tasks.size
      return true if tasks[i].equal?(task)
      i += 1
    end
    false
  end

  # A code may run up to MAX_TASKS tasks besides its own. The code's tasks may
  # be switched at any point, so the count is kept in two steps, each under
  # the lock of the list:
  # - Task.new keeps a place (reserve_task) before it makes the task, and
  #   gives it back (settle_task) once it has the task.
  # - The new task checks the count again as it starts (adopt_current),
  #   leaving out its own place, so the limit holds even when the task that
  #   made it was stopped before it could settle.
  # A place is [owner task, run id]. It stops counting when its owner ends.
  def self.reserve_task
    lock = @list_lock
    begin
      lock.lock
      raise Stop, "the code is being stopped" if @sandbox.nil? || @stopping
      if count_running(nil, nil) >= MAX_TASKS
        raise RuntimeError, "a code can run up to #{MAX_TASKS} tasks at once besides its own"
      end
      place = [Task.current, @run_id]
      @reserved << place
      place
    ensure
      lock.unlock
    end
  end

  # Gives back the place, and records the task, if it was made.
  def self.settle_task(task, place)
    lock = @list_lock
    begin
      lock.lock
      remove_place(place)
      add_task(task, place[1]) if task
    ensure
      lock.unlock
    end
    nil
  end

  # Called by a task of the code as it starts, before its block runs. A task
  # whose code was stopped or replaced in the meantime is stopped instead, and
  # one that would go over MAX_TASKS fails.
  def self.adopt_current(place)
    task = Task.current
    lock = @list_lock
    begin
      lock.lock
      check_run(place[1])
      if count_running(task, place) >= MAX_TASKS
        raise RuntimeError, "a code can run up to #{MAX_TASKS} tasks at once besides its own"
      end
      remove_place(place)
      add_task(task, place[1])
    ensure
      lock.unlock
    end
    nil
  end

  # The code's tasks, its own included, read under the lock of the list. A new
  # run id makes the tasks still starting stop themselves (adopt_current),
  # instead of joining the list after it was read.
  def self.tasks_of_code
    lock = @list_lock
    begin
      lock.lock
      @run_id += 1
      @reserved = []
      tasks = @tasks.dup
    ensure
      lock.unlock
    end
    tasks << @main if @main
    tasks
  end

  # The helpers below are called with the lock of the list held.

  # Running tasks and places, leaving out one task and one place.
  def self.count_running(task, place)
    running = 0
    i = 0
    while i < @tasks.size
      t = @tasks[i]
      running += 1 if t.status != :DORMANT && !t.equal?(task)
      i += 1
    end
    i = 0
    while i < @reserved.size
      r = @reserved[i]
      running += 1 if r[0].status != :DORMANT && !r.equal?(place)
      i += 1
    end
    running
  end

  def self.remove_place(place)
    kept = []
    i = 0
    while i < @reserved.size
      r = @reserved[i]
      kept << r unless r.equal?(place) || r[0].status == :DORMANT
      i += 1
    end
    @reserved = kept
  end

  def self.check_run(run)
    raise Stop, "the code was stopped" if @sandbox.nil? || @stopping || run != @run_id
  end

  # Records a task of the code started in run, or raises Stop when that code
  # was stopped or replaced. The list is rebuilt, so this must not be split by
  # another task changing it.
  def self.add_task(task, run)
    check_run(run)
    kept = []
    i = 0
    while i < @tasks.size
      t = @tasks[i]
      kept << t unless t.status == :DORMANT && !failed?(t)
      i += 1
    end
    kept << task unless includes_task?(kept, task)
    @tasks = kept
  end

  # The code that started last, to send to fix.
  def self.code
    @code
  end

  def self.running?
    !@sandbox.nil?
  end

  # Call this often. Returns an error message once when the code has failed or
  # run too long, and nil otherwise.
  def self.poll
    return nil unless @sandbox
    failed = nil
    i = 0
    while i < @tasks.size
      if failed?(@tasks[i])
        failed = @tasks[i]
        break
      end
      i += 1
    end
    if failed
      error = failed.value
      # A task that a skill started keeps the arguments of the skill.
      @failed_in_skill = from_skill?(failed, error) || !failed.__nui_skill_args.nil?
      stop
      return "#{error.message} (#{error.class})#{IN_TASK}"
    end
    if @sandbox.state == :DORMANT
      result = @sandbox.result
      @failed_in_skill = from_skill?(@main, result)
      finish
      return result.is_a?(Exception) && !result.is_a?(Stop) ? "#{result.message} (#{result.class})" : nil
    end
    now = Machine.board_millis
    # Waiting for say and listen does not count, but nothing runs past MAX_SECONDS.
    if now - @begun > MAX_SECONDS * 1000
      @failed_in_skill = skill_runs?
      stop
      return "Timeout: the code ran longer than #{MAX_SECONDS}s"
    end
    return nil if now - @started <= @limit_seconds * 1000
    @failed_in_skill = skill_runs?
    stop
    "Timeout: the code ran longer than #{@limit_seconds}s"
  end

  # Whether what poll told last came from a skill of the code: an exception of
  # the skill or of a task that it started, or a timeout while one ran.
  def self.failed_in_skill?
    @failed_in_skill
  end

  # Whether Skill.run raised this error in the task. The code may rescue the
  # exception of a skill, and fail by another one later.
  def self.from_skill?(task, error)
    return false unless task && error.is_a?(Exception)
    error.equal?(task.__nui_skill_error)
  end

  # Whether a task of the code runs a skill, or was started by one: only those
  # have the arguments of a skill.
  def self.skill_runs?
    return true if @main && !@main.__nui_skill_args.nil?
    i = 0
    while i < @tasks.size
      t = @tasks[i]
      return true if t.status != :DORMANT && !t.__nui_skill_args.nil?
      i += 1
    end
    false
  end

  # Leaves out the time the code waited for the loop to do what it asked, such
  # as listen, which the estimate cannot know.
  def self.waited(ms)
    @started += ms if @sandbox
  end

  # How long ago the code started, for elapsed_ms (nui/device.rb).
  def self.elapsed_ms
    @begun ? Machine.board_millis - @begun : 0
  end

  def self.stop
    return unless @sandbox
    stop_tasks
    @sandbox.stop
    finish
  end

  # The estimate is a guess, so allow half as long again and 10s more.
  def self.limit_seconds(seconds)
    s = seconds.to_i
    s = DEFAULT_SECONDS if s <= 0
    [s + s / 2 + 10, MAX_SECONDS].min
  end

  def self.failed?(task)
    return false unless task.status == :DORMANT
    value = task.value
    value.is_a?(Exception) && !value.is_a?(Stop)
  end

  # Stops the code's tasks, its own too, so that their ensure clauses run and
  # give back the locks.
  # While they stop, an ensure clause that starts a task gets Stop instead, as
  # the task would be started after the list of tasks to stop was made.
  def self.stop_tasks
      @stopping = true
    begin
      tasks = tasks_of_code
      stop_tasks_of_code(tasks)
    ensure
      @stopping = false
    end
    @tasks = []
    @main = nil
  end

  # Raises Stop in the tasks, and terminates those still running after
  # STOP_WAIT_MS, giving back the locks they hold.
  def self.stop_tasks_of_code(tasks)
    running = []
    i = 0
    while i < tasks.size
      t = tasks[i]
      if t.status != :DORMANT
        t.raise(Stop, "the code was stopped")
        running << t
      end
      i += 1
    end
    waited = 0
    while waited < STOP_WAIT_MS && any_running?(running)
      sleep_ms(10)
      waited += 10
    end
    i = 0
    while i < running.size
      t = running[i]
      t.__nui_terminate if t.status != :DORMANT
      i += 1
    end
    DeviceLock.free(tasks)
  end

  def self.any_running?(tasks)
    i = 0
    while i < tasks.size
      return true if tasks[i].status != :DORMANT
      i += 1
    end
    false
  end

  def self.finish
    stop_tasks
    MotionSensor.stop
    ToneListener.stop
    ESPNow.close
    @sandbox.terminate
    @sandbox = nil
    DeviceRequest.cancel
  end
end
