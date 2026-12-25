module NunuiGateway
  # Starts passt, which answers the AtomS3U's Ethernet frames with this user's
  # own sockets, so that nothing has to be set up as root.
  class Passt
    # This computer, seen from the AtomS3U and from the nui behind it, and the
    # AtomS3U itself. These also have to differ from the network this computer is in.
    HOST_ADDRESS = "10.77.0.1"
    ATOM_ADDRESS = "10.77.0.2"
    NETMASK = "24"

    TRIES = 5
    RETRY_MS = 1000
    # One that ran this long had started well.
    GOOD_MS = 10_000
    CONNECT_MS = 3000

    # way is "fd", which hands passt a socket, or "socket", where passt makes a
    # socket file and we connect to it, for systems that do not allow the first.
    def initialize(way, verbose)
      @way = way
      @verbose = verbose
      @socket = NunuiGateway.runtime_path("nunui-gateway-passt")
      @pid = nil
      @fd = nil
      @at = nil
      @failures = 0
      @ending = []
    end

    attr_reader :fd
    # When step has something to do, or nil.
    attr_reader :at

    def arguments
      arguments = ["passt", "--foreground", "--ipv4-only", "--mtu", "1500", "--tcp-ports", "none", "--udp-ports", "none",
                   "--address", ATOM_ADDRESS, "--netmask", NETMASK, "--gateway", HOST_ADDRESS]
      arguments << "--quiet" unless @verbose
      if @way == "socket"
        arguments + ["--one-off", "--socket", @socket]
      else
        arguments + ["--fd", "FD"] # spawn puts the number there
      end
    end

    def start(now)
      command = arguments
      if @way == "socket"
        Sys.unlink(@socket)
        @pid, @fd = Sys.spawn(command, nil)
        @at = now + 50
      else
        @pid, @fd = Sys.spawn(command, command.size - 1)
        @at = nil
      end
      @started_at = now
      @buffer = ""
    end

    # Starts passt again when it has ended, and connects to one that has just
    # started. Raises when that does not help.
    def step(now)
      reap
      status = @pid ? Sys.exited?(@pid) : nil
      if status
        ended(status, now)
      elsif @at && now >= @at
        @at = nil
        if @pid.nil?
          start(now)
        else
          @fd = Sys.connect_unix(@socket)
          if @fd
            Sys.unlink(@socket)
          elsif now - @started_at > CONNECT_MS
            restart("passt did not open its socket", now)
          else
            @at = now + 50
          end
        end
      end
    end

    # Called when passt has closed its side, which it does by ending. Its exit
    # status says more, and is there in a moment.
    def closed(now)
      tries = 0
      while (status = Sys.exited?(@pid)).nil? && tries < 20
        Sys.poll([], 5)
        tries += 1
      end
      status ? ended(status, now) : restart("passt closed its socket", now)
    end

    # Stops the passt there is, and starts another one a little later.
    def restart(why, now)
      @failures = 0 if now - @started_at > GOOD_MS
      @failures += 1
      stop
      raise Error, "#{why}, #{TRIES} times in a row" if @failures >= TRIES
      NunuiGateway.log("#{why}, starting it again")
      @at = now + RETRY_MS
    end

    def stop
      Sys.close(@fd) if @fd
      if @pid
        Sys.kill(@pid)
        @ending << @pid
      end
      @fd = nil
      @pid = nil
      @at = nil
    end

    # Stops it and waits until it is gone, for at most a second.
    def stop_and_wait
      stop
      tries = 0
      while !reap && tries < 100
        Sys.poll([], 10)
        tries += 1
      end
    end

    # Reads what is there. false when passt is gone.
    def receive
      data = Sys.read(@fd, 4096)
      return false if data && data.empty?
      @buffer << data if data
      true
    end

    # As Ethernet#take.
    def take
      Frames.take(@buffer)
    end

    def write(frame)
      Sys.write(@fd, frame)
    end

    private

    def ended(status, now)
      raise Error, "passt is not installed (its package is usually called passt too)" if status == 127
      @pid = nil
      restart("passt ended with #{status}", now)
    end

    # Forgets the stopped ones that have ended. true when none is left.
    def reap
      i = 0
      while i < @ending.size
        if Sys.exited?(@ending[i])
          @ending.delete_at(i)
        else
          i += 1
        end
      end
      @ending.empty?
    end
  end
end
