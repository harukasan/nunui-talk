module NunuiGateway
  # Says what the nuis say, as the relay board does (firmware/app/lib/nui/
  # relay_board.rb), but with a program on this computer in place of an ATMC071.
  # The program is told in "voice" of the settings, and talks as an ATMC071
  # does, on its stdin and stdout: it gets a line of kana or a command such as
  # "#S5", and answers ">" once it has said it, or "E105>" when it cannot. "$"
  # without a line break stops it at once, and it answers "E255>".
  #
  # The nui's network must go on whatever the program does, so nothing here
  # raises or waits.
  class Voice
    # Lines that wait. The nui waits for its own ATMC071 before the next line,
    # so more than one or two is unusual.
    MAX_QUEUE = 8
    # The same number again within this is a message that came twice.
    REPEAT_MS = 2000
    MAX_RECENT = 16
    # The nui gives up on its own ATMC071 after the same time.
    ANSWER_MS = 30_000
    STOP_MS = 1000
    # A program that ends is started again after a second, and then after twice
    # as long each time, up to a minute.
    RETRY_MS = 1000
    MAX_RETRY_MS = 60_000
    # One that ran this long had started well.
    GOOD_MS = 10_000
    DEFAULT_VOLUME = 5

    # "voice" of the settings, or nil when there is none.
    def self.settings(config)
      voice = config["voice"]
      return nil if voice.nil?
      raise Error, "\"voice\" in the settings is not a JSON object" unless voice.is_a?(Hash)
      command = voice["command"]
      unless command.is_a?(Array) && !command.empty? && command.all? { |word| word.is_a?(String) }
        raise Error, "\"command\" of \"voice\" in the settings must be a list: the program and its arguments"
      end
      volume = voice["volume"] || DEFAULT_VOLUME
      unless volume.is_a?(Integer) && volume >= 0 && volume <= 9
        raise Error, "\"volume\" of \"voice\" in the settings must be 0 to 9"
      end
      { "command" => command, "volume" => volume, "on" => voice["on"] != false }
    end

    # owner.said(from, number) is called when a line has been said.
    def initialize(owner, verbose)
      @owner = owner
      @verbose = verbose
      @settings = nil
      @pid = nil
      @fd = nil
      @start_at = nil
      @retry_ms = RETRY_MS
      @ending = Ending.new
      # The last speed and pitch, for a program that starts later.
      @speed = nil
      @pitch = nil
      # [from, number, at] of the messages in the last REPEAT_MS.
      @recent = []
      # from => the number of its last message.
      @last = {}
      forget
    end

    attr_reader :fd

    # Takes over what Voice.settings gave. The program starts with the next step.
    def configure(settings, now)
      return if settings == @settings
      stop
      @settings = settings
      @retry_ms = RETRY_MS
      @start_at = on? ? now : nil
    end

    # Whether there is a program at all, also while it is switched off. The nui
    # learns this when it joins, and then goes on sending.
    def available?
      !@settings.nil?
    end

    def on?
      available? && @settings["on"]
    end

    # For `status`.
    def state
      return "none" unless available?
      return "off" unless on?
      @fd ? "on" : "failed"
    end

    # When step has something to do, or nil.
    def at
      return @start_at unless @deadline
      @start_at && @start_at < @deadline ? @start_at : @deadline
    end

    def step(now)
      @ending.reap
      start(now) if @start_at && now >= @start_at
      return unless @deadline && now >= @deadline
      if @stopping
        restart("does not stop", now)
      else
        NunuiGateway.log("the voice program has not answered in #{ANSWER_MS / 1000} seconds, stopping it")
        interrupt(now)
      end
    end

    # A message between firmwares, which came from a nui.
    def hear(from, data, now)
      number, line = VoiceMessage.decode(data)
      return if number.nil? || repeat?(from, number, now)
      note_missing(from, number)
      NunuiGateway.log("voice: #{number} #{line}") if @verbose
      @speed = line if line.start_with?("#S")
      @pitch = line if line.start_with?("#F")
      # What it would have said is old by the time that it runs again, and
      # start tells it the speed and the pitch.
      return unless @fd
      if line == VoiceMessage::STOP
        keep_settings
        interrupt(now) if @waiting && !@stopping
      else
        make_room if @queue.size >= MAX_QUEUE
        @queue << [line, from, number]
        say_next(now)
      end
    end

    # Reads the program's answers.
    def receive(now)
      data = Sys.read(@fd, 4096)
      return unless data
      return ended(now) if data.empty?
      @answer << data
      while (at = @answer.index(">"))
        text = @answer[0, at]
        @answer = @answer[at + 1, @answer.size].to_s
        answered(text)
      end
      # An answer is short. Something else fills this up.
      return restart("does not talk as an ATMC071", now) if @answer.bytesize > 256
      say_next(now)
    end

    def stop
      @start_at = nil
      Sys.close(@fd) if @fd
      @ending.stop(@pid) if @pid
      @fd = nil
      @pid = nil
      forget
    end

    def stop_and_wait
      stop
      @ending.wait
    end

    private

    # What belongs to a program that has ended.
    def forget
      # [line, from, number]. from is nil for what we say to the program ourselves.
      @queue = []
      # The one of them that the program has now.
      @waiting = nil
      @stopping = false
      @deadline = nil
      @answer = ""
    end

    def start(now)
      @start_at = nil
      @started_at = now
      @pid, @fd = Sys.spawn(@settings["command"], :stdio)
      @queue << ["#G#{@settings["volume"]}", nil, nil]
      @queue << [@speed, nil, nil] if @speed
      @queue << [@pitch, nil, nil] if @pitch
      say_next(now)
    rescue StandardError => e
      again(e.message, now)
    end

    def say_next(now)
      return if @fd.nil? || @waiting || @queue.empty?
      @waiting = @queue.shift
      @deadline = now + ANSWER_MS
      restart("does not take a line", now) unless Sys.write(@fd, "#{@waiting[0]}\n", 0)
    end

    def interrupt(now)
      @stopping = true
      @deadline = now + STOP_MS
      # It may have said the line just now. Then it does nothing, and the answer
      # to the line is the one that we wait for.
      restart("does not take a stop", now) unless Sys.write(@fd, VoiceMessage::STOP, 0)
    end

    def answered(text)
      # It speaks without being asked, or "$" came after its answer.
      return unless @waiting
      line, from, number = @waiting
      stopped = @stopping
      @waiting = nil
      @stopping = false
      @deadline = nil
      return if stopped
      NunuiGateway.log("the voice program answers #{text} to #{from ? "line #{number}" : line}") if text.start_with?("E")
      # As the relay board: also after an error, so that the nui goes on. It
      # does not wait for speed and pitch.
      @owner.said(from, number) if from && !setting?(line)
    end

    def ended(now)
      # Its exit status is there in a moment, and says more.
      status = Sys.exited?(@pid)
      if status.nil?
        Sys.poll([], 5)
        status = Sys.exited?(@pid)
      end
      @pid = nil if status
      restart(status == 127 ? "is not there: #{@settings["command"][0]}" : "ended#{status ? " with #{status}" : ""}", now)
    end

    def restart(why, now)
      stop
      again("the voice program #{why}", now)
    end

    def again(why, now)
      @retry_ms = RETRY_MS if now - @started_at > GOOD_MS
      NunuiGateway.log("#{why}, starting it again in #{@retry_ms / 1000} seconds")
      @start_at = now + @retry_ms
      @retry_ms *= 2
      @retry_ms = MAX_RETRY_MS if @retry_ms > MAX_RETRY_MS
    end

    # Remembers the message, and says whether it had come before.
    def repeat?(from, number, now)
      seen = false
      kept = []
      i = 0
      while i < @recent.size
        recent = @recent[i]
        if now - recent[2] < REPEAT_MS
          kept << recent
          seen = true if recent[0] == from && recent[1] == number
        end
        i += 1
      end
      @recent = kept
      return true if seen
      @recent.shift if @recent.size >= MAX_RECENT
      @recent << [from, number, now]
      false
    end

    # Says which messages did not come: the nui also counts those that it could
    # not send. A smaller number than before is no loss, as the nui begins at 1
    # when it starts, and after 9999.
    def note_missing(from, number)
      last = @last[from]
      @last[from] = number
      return if last.nil? || number <= last + 1
      lost = number == last + 2 ? "line #{last + 1}" : "lines #{last + 1} to #{number - 1}"
      NunuiGateway.log("voice: #{lost} of #{from} did not arrive")
    end

    def setting?(line)
      line.start_with?("#S") || line.start_with?("#F") || line.start_with?("#G")
    end

    # Drops what waits, but not the volume, a speed or a pitch.
    def keep_settings
      kept = []
      i = 0
      while i < @queue.size
        kept << @queue[i] if setting?(@queue[i][0])
        i += 1
      end
      @queue = kept
    end

    # Drops the oldest line that is not a setting.
    def make_room
      i = 0
      i += 1 while i < @queue.size && setting?(@queue[i][0])
      i = 0 if i >= @queue.size
      NunuiGateway.log("the voice program is behind, dropped line #{@queue[i][2]}")
      @queue.delete_at(i)
    end
  end
end
