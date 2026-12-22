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

  # Raised in the code's tasks to stop them. Not a StandardError, so that a
  # bare rescue in the code does not catch it, and their ensure clauses run,
  # giving back the locks they hold.
  class Stop < Exception; end

  @tasks = []

  # Starts the code and returns at once. Returns nil, or an error message to
  # send to /v1/fix.
  def self.start(code, seconds)
    stop
    @run_id = (@run_id || 0) + 1
    @code = code
    @main = nil
    @tasks = []
    @reserved = []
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
    unless sandbox.execute
      @sandbox = nil
      sandbox.terminate
      return "the code could not start"
    end
    @begun = Machine.board_millis
    @started = @begun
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

  # Keeps a place for a task that the code is about to start, and returns the
  # run id to start it with. Raises when the code would run more than
  # MAX_TASKS tasks at once. Counting and keeping the place are one step under
  # the lock of the list, or two tasks could both see the last place free.
  # The place is kept in the name of the calling task: settle_task gives it
  # back, and it stops counting if that task ends first (say, terminated
  # before it could settle).
  def self.reserve_task
    lock = @list_lock
    begin
      lock.lock
      raise Stop, "the code is being stopped" if @sandbox.nil? || @stopping
      running = 0
      i = 0
      while i < @tasks.size
        running += 1 if @tasks[i].status != :DORMANT
        i += 1
      end
      i = 0
      while i < @reserved.size
        running += 1 if @reserved[i].status != :DORMANT
        i += 1
      end
      if running >= MAX_TASKS
        raise RuntimeError, "a code can run up to #{MAX_TASKS} tasks at once besides its own"
      end
      @reserved << Task.current
      @run_id
    ensure
      lock.unlock
    end
  end

  # Gives back the place that the calling task kept with reserve_task, and
  # records the task, if it was made. A task that has already recorded itself
  # counts twice until then.
  def self.settle_task(task, run)
    lock = @list_lock
    begin
      lock.lock
      give_back_place(Task.current) if run == @run_id
      add_task(task, run) if task
    ensure
      lock.unlock
    end
    nil
  end

  # Which start of a code is running, so that a task started by an earlier
  # one does not join a later one.
  def self.run_id
    @run_id
  end

  # Called by a task of the code as it starts, before its block runs. A task
  # whose code was stopped or replaced in the meantime is stopped instead.
  def self.adopt_current(run)
    adopt(Task.current, run)
    nil
  end

  # The code's tasks, its own included, read under the lock of the list. A new
  # run id makes the tasks still starting stop themselves (adopt), instead of
  # joining the list after it was read.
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

  # Records a task of the code started in run, or raises Stop when that code
  # was stopped or replaced. The code's tasks may be switched at any point, so
  # the list is rebuilt under a lock, or one task could write back a list
  # without the task that another has just added.
  def self.adopt(task, run)
    lock = @list_lock
    begin
      lock.lock
      add_task(task, run)
    ensure
      lock.unlock
    end
    nil
  end

  # Called with the lock of the list held.
  def self.give_back_place(owner)
    kept = []
    found = false
    i = 0
    while i < @reserved.size
      t = @reserved[i]
      if !found && t.equal?(owner)
        found = true
      elsif t.status != :DORMANT
        kept << t
      end
      i += 1
    end
    @reserved = kept
  end

  # Called with the lock of the list held.
  def self.add_task(task, run)
    raise Stop, "the code was stopped" if @sandbox.nil? || @stopping || run != @run_id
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

  # The code that started last, to send to /v1/fix.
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
      stop
      return "#{error.message} (#{error.class}) in a task of the code"
    end
    if @sandbox.state == :DORMANT
      result = @sandbox.result
      finish
      return result.is_a?(Exception) && !result.is_a?(Stop) ? "#{result.message} (#{result.class})" : nil
    end
    now = Machine.board_millis
    # Waiting for say and listen does not count, but nothing runs past MAX_SECONDS.
    if now - @begun > MAX_SECONDS * 1000
      stop
      return "Timeout: the code ran longer than #{MAX_SECONDS}s"
    end
    return nil if now - @started <= @limit_seconds * 1000
    stop
    "Timeout: the code ran longer than #{@limit_seconds}s"
  end

  # Leaves out the time the code waited for the loop to do what it asked, such
  # as listen, which the estimate cannot know.
  def self.waited(ms)
    @started += ms if @sandbox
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
    @sandbox.terminate
    @sandbox = nil
    DeviceRequest.cancel
  end
end
