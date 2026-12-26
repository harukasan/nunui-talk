module NunuiGateway
  # Requests of the commands other than `run`, which end after one answer.
  module Request
    # Longer than AtomConsole::CONFIGURE_MS, after which `run` answers for the AtomS3U.
    WAIT_MS = 10_000

    # Sends message to the AtomS3U, through `run` when it is running, and
    # returns the answer.
    def self.send(message)
      fd = Sys.connect_unix(LocalSocket.path)
      if fd
        reply = ask(fd, message)
      else
        ports = Ports.find
        raise NotConnected, AtomConsole::NOT_CONNECTED unless ports
        fd = Sys.open_serial(ports[0])
        # What the shell or an earlier program left unfinished ends here.
        Sys.write(fd, "\n")
        reply = ask(fd, message, on_console: true)
      end
      Sys.close(fd)
      raise Error, "the AtomS3U did not answer" unless reply
      reply
    end

    # The answer that comes on fd, or nil. On the console the lines have their
    # marks, and logs and events come in between.
    def self.ask(fd, message, on_console: false)
      request = { "id" => 1 }
      request.update(message)
      return nil unless Sys.write(fd, "#{on_console ? AtomConsole::MARK : ""}#{JSON.generate(request)}\n")
      lines = Lines.new
      until_ms = Sys.now + WAIT_MS
      while (left = until_ms - Sys.now) > 0
        Sys.poll([fd], left)
        data = Sys.read(fd, 4096)
        return nil if data && data.empty?
        lines << data if data
        while (line = lines.take)
          line = AtomConsole.json_in(line) if on_console
          reply = NunuiGateway.parse_json(line) if line
          return reply if reply && reply["re"] == 1
        end
      end
      nil
    end
  end
end
