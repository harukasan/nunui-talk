module NunuiGateway
  # `nunui-gateway run`: waits for the AtomS3U, relays its Ethernet port to
  # passt, and passes requests and events between its console and the programs on
  # our local socket. One loop does it all, so nothing in it may wait for long.
  class Runner
    HELLO_TRIES = 3
    LOOK_MS = 1000

    def initialize(options, config)
      @options = options
      @passt = Passt.new(config["passt"] || "fd", options["--verbose"])
      @ethernet = Ethernet.new
      @console = AtomConsole.new
      @voice = Voice.new(self, options["--verbose"])
      @voice_state = @voice.state
      @config = config
      @local = nil
      @attached = false
      @look_at = 0
      @waiting_for = nil
      @hello_tries = 0
      @frames_up = 0
      @frames_down = 0
      @frames_dropped = 0
    end

    def run
      @local = LocalSocket.new
      begin
        configure_voice(@config)
        while Machine.poll_signal != :INT
          step
        end
        NunuiGateway.log("stopping (#{counts})")
        0
      rescue Interrupt
        0
      ensure
        # ensure, so that the socket's file does not stay behind.
        detach
        @passt.stop_and_wait
        @voice.stop_and_wait
        @local.close
      end
    end

    # Called with the answers to our own requests.
    def answered(request, reply)
      if request["cmd"] == "configure"
        # Gone meanwhile is said elsewhere.
        NunuiGateway.log("the AtomS3U does not take the key: #{reply["error"]}") if !reply["ok"] && @attached
      elsif request["cmd"] == "voice"
        # One with older firmware does not know it, which is no news without a program.
        if !reply["ok"] && @attached && @voice.available?
          NunuiGateway.log("the AtomS3U does not pass on the voice: #{reply["error"]}")
        end
      elsif request["cmd"] == "send"
        # A nui that does not hear that a line was said waits a little longer.
      elsif reply["ok"]
        NunuiGateway.log("the AtomS3U answers (version #{reply["version"]})")
        configure
      elsif @attached
        @hello_tries += 1
        if @hello_tries < HELLO_TRIES
          @console.request({ "cmd" => "hello" }, self)
        else
          NunuiGateway.log("the AtomS3U's app does not answer; relaying its network only")
        end
      end
    end

    # Called when the voice program has said a nui's line.
    def said(from, number)
      data = Base64.strict_encode64(VoiceMessage.done(number))
      @console.request({ "cmd" => "send", "to" => from, "data" => data }, self)
    end

    private

    # The AtomS3U does nothing when it has the same settings already. The file
    # is read again, as `setup` may have changed it.
    def configure
      config = NunuiGateway.load_config
      if config["gateway_key"]
        @console.request(NunuiGateway.configure_request(config), self)
        tell_voice
      else
        NunuiGateway.log("no key yet, so the nui cannot connect: run `nunui-gateway setup`")
      end
    rescue Error => e
      NunuiGateway.log(e.message)
    end

    # Returns nil, or what is wrong with the settings. They do not end `run`, as
    # the nui needs its network more than another voice.
    def configure_voice(config)
      available = @voice.available?
      @voice.configure(Voice.settings(config), Sys.now)
      tell_voice if @console.fd && available != @voice.available?
      nil
    rescue Error => e
      NunuiGateway.log(e.message)
      e.message
    end

    # Also without a program, as the AtomS3U may remember the one before.
    def tell_voice
      @console.request({ "cmd" => "voice", "on" => @voice.available? }, self)
    end

    # For programs that show it, such as tray/nunui-gateway-tray. Asked after
    # Voice#step, as one that has just been switched on starts there.
    def publish_voice
      state = @voice.state
      return if state == @voice_state
      @voice_state = state
      @local.publish({ "event" => "voice", "state" => state })
    end

    def step
      now = Sys.now
      attach(now) if !@attached && now >= @look_at
      if @attached
        if @ethernet.step(now)
          @passt.step(now)
        else
          lose
        end
      end
      @voice.step(now)
      publish_voice
      @console.step(now) if @console.fd

      @local.sweep
      ready = Sys.poll(fds, wait_ms(now))
      now = Sys.now
      i = 0
      while i < ready.size
        handle(ready[i], now)
        i += 1
      end
    end

    def fds
      fds = [@local.fd]
      fds << @console.fd if @console.fd
      # Before it is up, what comes is old and flush_input throws it away.
      fds << @ethernet.fd if @ethernet.up?
      fds << @passt.fd if @passt.fd
      fds << @voice.fd if @voice.fd
      clients = @local.clients
      i = 0
      while i < clients.size
        fds << clients[i].fd
        i += 1
      end
      fds
    end

    # Until the first thing that has a time, at most a second, since a signal
    # that comes just before the poll does not wake it.
    def wait_ms(now)
      ms = 1000
      times = [@console.deadline, @ethernet.at, @passt.at, @voice.at, @attached ? nil : @look_at]
      i = 0
      while i < times.size
        ms = times[i] - now if times[i] && times[i] - now < ms
        i += 1
      end
      ms < 0 ? 0 : ms
    end

    # An fd may have been closed while the ones before it were handled, so each
    # is looked up again. Its number cannot be another one's yet, except for a
    # client that has just been accepted, whose read then finds nothing.
    def handle(fd, now)
      if fd == @local.fd
        @local.accept
      elsif fd == @ethernet.fd
        from_ethernet(now)
      elsif fd == @passt.fd
        from_passt(now)
      elsif fd == @voice.fd
        @voice.receive(now)
      elsif fd == @console.fd
        from_console(now)
      elsif (client = @local.client(fd))
        from_client(client)
      end
    end

    # Opens the ports named on the command line, or those of the AtomS3U.
    def attach(now)
      console = @options["--console"]
      ethernet = @options["--ethernet"]
      console, ethernet = Ports.find if console.nil? && ethernet.nil?
      if console.nil? && ethernet.nil?
        wait_for("the AtomS3U is not connected", now)
        return
      end
      begin
        @attached = true
        @console.attach(Sys.open_serial(console)) if console
        @ethernet.attach(ethernet, now) if ethernet
      rescue RuntimeError => e
        detach
        wait_for(e.message, now)
        return
      end
      @waiting_for = nil
      NunuiGateway.log("connected (console #{console || "not used"}, ethernet #{ethernet || "not used"})")
      @passt.start(now) if ethernet
      return unless console
      @hello_tries = 0
      @console.request({ "cmd" => "hello" }, self)
    end

    # Says why once, and not again each second.
    def wait_for(why, now)
      NunuiGateway.log("#{why}, waiting") if why != @waiting_for
      @waiting_for = why
      @look_at = now + LOOK_MS
    end

    # Closes all that belongs to the AtomS3U.
    def detach
      @attached = false
      console = @console.fd
      @console.fail_all
      Sys.close(console) if console
      @ethernet.detach
      @passt.stop
    end

    def lose
      NunuiGateway.log("the AtomS3U is gone (#{counts})")
      detach
      @look_at = Sys.now + LOOK_MS
    end

    def from_ethernet(now)
      return lose unless @ethernet.receive
      while (frame = @ethernet.take)
        if @passt.fd.nil?
          @frames_dropped += 1
        elsif @passt.write(frame)
          @frames_up += 1
        else
          @passt.restart("passt stopped reading", now)
        end
      end
      reopen_ethernet("the frames from the AtomS3U are out of step", now) if frame == false
    end

    # Frames for a port that is not up are dropped, as a cable would. TCP sends
    # them again.
    def from_passt(now)
      return @passt.closed(now) unless @passt.receive
      while (frame = @passt.take)
        if !@ethernet.up?
          @frames_dropped += 1
        elsif @ethernet.write(frame)
          @frames_down += 1
        else
          reopen_ethernet("the AtomS3U does not take frames", now)
        end
      end
      @passt.restart("the frames from passt are out of step", now) if frame == false
    end

    def reopen_ethernet(why, now)
      NunuiGateway.log("#{why}, opening its port again")
      @ethernet.reopen(now)
    end

    def from_console(now)
      return lose unless @console.receive
      while (event = @console.next_event)
        # The app has started again, or for the first time after a hello in vain.
        configure if event["event"] == "ready"
        @voice.hear(event["from"], Base64.decode64(event["data"]), now) if event["event"] == "nunui"
        log_event(event)
        @local.publish(event)
      end
    end

    def log_event(event)
      if event["event"] == "station"
        NunuiGateway.log("#{event["mac"]} #{event["joined"] ? "joined" : "left"}")
      elsif event["event"] == "relay"
        NunuiGateway.log("the access point is #{event["state"] == "ready" ? "up" : "down"}")
      end
    end

    def from_client(client)
      client.receive
      while (request = client.next_request)
        if request["cmd"] == "status"
          client.answered(request, status)
        elsif request["cmd"] == "subscribe"
          client.subscribed = true
          client.answered(request, { "ok" => true })
        elsif request["cmd"] == "reload"
          client.answered(request, reload)
        else
          @console.request(request, client)
        end
      end
    end

    # Reads "voice" of the settings again.
    def reload
      wrong = configure_voice(NunuiGateway.load_config)
      wrong ? { "ok" => false, "error" => wrong } : { "ok" => true }
    rescue Error => e
      { "ok" => false, "error" => e.message }
    end

    def status
      {
        "ok" => true,
        "voice" => @voice.state,
        "attached" => @attached,
        "relaying" => @ethernet.up? && !@passt.fd.nil?,
        "frames_up" => @frames_up,
        "frames_down" => @frames_down,
        "frames_dropped" => @frames_dropped,
        "reopened" => @ethernet.reopened,
      }
    end

    def counts
      "#{@frames_up} frames up, #{@frames_down} down, #{@frames_dropped} dropped"
    end
  end
end
