# Runs code from the server in a Sandbox with a timeout.
module Runner
  TIMEOUT_MS = 10_000

  # Returns nil on success, or an error message to send to /v1/fix.
  def self.run(code)
    sandbox = Sandbox.new("nui")
    # Wrap the code so that an exception becomes the result instead of killing the task.
    script = "begin\n#{code}\nnil\nrescue Exception => e\ne\nend"
    return "SyntaxError: the code did not compile" unless sandbox.compile(script, filename: "(nui)")
    return "the code could not start" unless sandbox.execute
    unless sandbox.wait(timeout: TIMEOUT_MS)
      sandbox.stop
      return "Timeout: the code ran longer than #{TIMEOUT_MS}ms"
    end
    result = sandbox.result
    result.is_a?(Exception) ? "#{result.message} (#{result.class})" : nil
  ensure
    sandbox&.terminate
  end
end
