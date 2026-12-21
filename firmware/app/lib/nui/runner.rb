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
    @code = code
    @main = nil
    @tasks = []
    sandbox = Sandbox.new("nui")
    # Wrap the code so that an exception becomes the result instead of killing
    # the task. enter tells which task is the code's own.
    script = "Runner.enter\nbegin\n#{code}\nnil\nrescue Exception => e\ne\nend"
    unless sandbox.compile(script, filename: "(nui)")
      sandbox.terminate
      return "SyntaxError: the code did not compile"
    end
    unless sandbox.execute
      sandbox.terminate
      return "the code could not start"
    end
    @sandbox = sandbox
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
    @tasks.any? { |t| t.equal?(task) }
  end

  # Raises in the code when it would run more than MAX_TASKS tasks at once.
  def self.room_for_task!
    # PicoRuby has no Array#count (mruby-enum-ext is not built in).
    running = @tasks.select { |t| t.status != :DORMANT }.size
    return if running < MAX_TASKS
    raise RuntimeError, "a code can run up to #{MAX_TASKS} tasks at once besides its own"
  end

  def self.adopt(task)
    @tasks = @tasks.reject { |t| t.status == :DORMANT && !failed?(t) }
    @tasks << task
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
    failed = @tasks.find { |t| failed?(t) }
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
  def self.stop_tasks
    tasks = @tasks
    tasks += [@main] if @main
    stop_tasks_of_code(tasks)
    @tasks = []
    @main = nil
  end

  # Raises Stop in the tasks, and terminates those still running after
  # STOP_WAIT_MS, giving back the locks they hold.
  def self.stop_tasks_of_code(tasks)
    running = tasks.select { |t| t.status != :DORMANT }
    running.each { |t| t.raise(Stop, "the code was stopped") }
    waited = 0
    while waited < STOP_WAIT_MS && running.any? { |t| t.status != :DORMANT }
      sleep_ms(10)
      waited += 10
    end
    running.each { |t| t.__nui_terminate if t.status != :DORMANT }
    DeviceLock.free(tasks)
  end

  def self.finish
    stop_tasks
    @sandbox.terminate
    @sandbox = nil
    DeviceRequest.cancel
  end
end
