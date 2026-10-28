# Runs code from the server in a Sandbox, next to the conversation loop.
# One code runs at a time: starting another stops the one running.
module Runner
  # When the server gives no estimate of how long the code takes.
  DEFAULT_SECONDS = 10
  MAX_SECONDS = 60 * 60

  # Starts the code and returns at once. Returns nil, or an error message to
  # send to /v1/fix.
  def self.start(code, seconds)
    stop
    @code = code
    sandbox = Sandbox.new("nui")
    # Wrap the code so that an exception becomes the result instead of killing the task.
    script = "begin\n#{code}\nnil\nrescue Exception => e\ne\nend"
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
    if @sandbox.state == :DORMANT
      result = @sandbox.result
      finish
      return result.is_a?(Exception) ? "#{result.message} (#{result.class})" : nil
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
    @sandbox.stop
    finish
  end

  # The estimate is a guess, so allow half as long again and 10s more.
  def self.limit_seconds(seconds)
    s = seconds.to_i
    s = DEFAULT_SECONDS if s <= 0
    [s + s / 2 + 10, MAX_SECONDS].min
  end

  def self.finish
    @sandbox.terminate
    @sandbox = nil
    DeviceRequest.cancel
  end
end
