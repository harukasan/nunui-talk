module NunuiGateway
  # `nunui-gateway console`: the terminal it runs in, on the AtomS3U's console.
  module Terminal
    QUIT = "\x1d" # Ctrl-], as in telnet and ESP-IDF's monitor

    def self.run
      other = Sys.connect_unix(LocalSocket.path)
      if other
        Sys.close(other)
        raise Error, "`nunui-gateway run` has the console; stop it first (systemctl --user stop nunui-gateway)"
      end
      ports = Ports.find
      raise NotConnected, AtomConsole::NOT_CONNECTED unless ports
      fd = Sys.open_serial(ports[0])
      NunuiGateway.log("connected to #{ports[0]}. Ctrl-C there ends the app and starts the shell. Ctrl-] leaves")
      # As for a command that has the terminal: false puts its settings back, and
      # until then Machine.poll_signal does not change them.
      Machine.__host_terminal(true)
      begin
        Sys.raw_terminal(0)
        gone = relay(fd)
      ensure
        Machine.__host_terminal(false)
        Sys.close(fd)
      end
      # Behind what the AtomS3U printed last, which may have no end.
      Sys.write(2, "\n")
      raise Error, "the AtomS3U is gone" if gone
      0
    end

    # Passes both ways what comes. Returns true when the AtomS3U went away, and
    # false when the user left.
    def self.relay(fd)
      while Machine.poll_signal != :INT
        ready = Sys.poll([0, fd], 1000)
        if ready.include?(fd)
          data = Sys.read(fd, 4096)
          return true if data && data.empty?
          Sys.write(1, data) if data
        end
        next unless ready.include?(0)
        typed = Sys.read(0, 256)
        next unless typed
        at = typed.index(QUIT)
        return true unless Sys.write(fd, at ? typed[0, at] : typed)
        return false if at || typed.empty?
      end
      false
    end
  end
end
