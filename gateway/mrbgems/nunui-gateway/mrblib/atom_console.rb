module NunuiGateway
  # The AtomS3U's console port. Its shell, its logs and the lines of the gateway
  # app all come here; the app's are "@gw " and a JSON object. A request has an
  # "id", and the app answers it once with the same number in "re". One request
  # is on its way at a time.
  class AtomConsole
    MARK = "@gw "
    NOT_CONNECTED = "the AtomS3U is not connected"
    TIMEOUT_MS = 2000
    # For "configure", which may look for a free channel first.
    CONFIGURE_MS = 8000
    QUEUE = 32

    def initialize
      @last_id = 0
      detach
    end

    def attach(fd)
      detach
      @fd = fd
    end

    # Requests still waiting are dropped without an answer: see fail_all.
    def detach
      @fd = nil
      @lines = Lines.new
      @queue = []
      @waiting = nil
      @deadline = nil
    end

    attr_reader :fd
    attr_reader :deadline

    # Sends message once the ones before it are done, then calls
    # owner.answered(message, reply), with a reply of {"ok" => false, "error" =>
    # ...} when the AtomS3U did not give one.
    def request(message, owner)
      if @fd.nil?
        owner.answered(message, failure(NOT_CONNECTED))
      elsif @queue.size >= QUEUE
        owner.answered(message, failure("too many requests"))
      else
        @queue << [message, owner]
      end
    end

    # Gives up on an answer that is late, and sends the next request.
    def step(now)
      if @waiting && now >= @deadline
        finish(failure("the AtomS3U did not answer"))
      end
      return if @waiting || @queue.empty?
      @waiting = @queue.shift
      @last_id += 1
      @deadline = now + (@waiting[0]["cmd"] == "configure" ? CONFIGURE_MS : TIMEOUT_MS)
      line = {}
      line.update(@waiting[0])
      line["id"] = @last_id
      NunuiGateway.write_usb(@fd, "#{MARK}#{JSON.generate(line)}\n")
    end

    # Reads what is there. false when the port is gone.
    def receive
      data = Sys.read(@fd, 4096)
      return false if data && data.empty?
      @lines << data if data
      true
    end

    # The next event of the app as a Hash, or nil. The answers on the way go to
    # their owners, and everything else to the log.
    def next_event
      while (line = @lines.take)
        message = nil
        message = NunuiGateway.parse_json(line[MARK.size, line.size]) if line.start_with?(MARK)
        if message && message["event"]
          return message
        elsif message && message["re"]
          # An answer that came too late has no owner any more.
          finish(message) if @waiting && message["re"] == @last_id
        else
          # Also our own request, which the shell echoes when the app is not running.
          NunuiGateway.log_atom(line)
        end
      end
      NunuiGateway.log_atom(@lines.drain) if @lines.too_long?
      nil
    end

    # Answers everybody who still waits, when the AtomS3U has been pulled out.
    def fail_all
      requests = @queue
      requests.unshift(@waiting) if @waiting
      detach
      i = 0
      while i < requests.size
        requests[i][1].answered(requests[i][0], failure(NOT_CONNECTED))
        i += 1
      end
    end

    private

    def finish(reply)
      message, owner = @waiting
      @waiting = nil
      @deadline = nil
      owner.answered(message, reply)
    end

    def failure(why)
      { "ok" => false, "error" => why }
    end
  end
end
