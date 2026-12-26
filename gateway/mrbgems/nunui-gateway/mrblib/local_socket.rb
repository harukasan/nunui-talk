module NunuiGateway
  # The socket where other programs of this user talk to `run`: a JSON object
  # on each line, as on the AtomS3U's console but without the "@gw ".
  class LocalSocket
    CLIENTS = 8

    def self.path
      NunuiGateway.runtime_path("nunui-gateway")
    end

    def initialize
      @path = LocalSocket.path
      @fd = Sys.listen_unix(@path)
      raise Error, "another nunui-gateway is running (#{@path})" unless @fd
      @clients = []
    end

    attr_reader :fd
    attr_reader :clients

    def accept
      fd = Sys.accept(@fd)
      return unless fd
      client = Client.new(fd)
      if @clients.size >= CLIENTS
        client.send({ "ok" => false, "error" => "too many clients" })
        client.close
      else
        @clients << client
      end
    end

    def client(fd)
      i = 0
      while i < @clients.size
        return @clients[i] if @clients[i].fd == fd
        i += 1
      end
      nil
    end

    # Sends an event to all that asked for them.
    def publish(event)
      i = 0
      while i < @clients.size
        client = @clients[i]
        client.send(event) if client.subscribed
        i += 1
      end
      sweep
    end

    # Forgets the clients that have closed.
    def sweep
      i = 0
      while i < @clients.size
        if @clients[i].fd
          i += 1
        else
          @clients.delete_at(i)
        end
      end
    end

    def close
      Sys.close(@fd)
      Sys.unlink(@path)
    end
  end

  class Client
    def initialize(fd)
      @fd = fd
      @lines = Lines.new
      @subscribed = false
    end

    # nil once closed.
    attr_reader :fd
    attr_accessor :subscribed

    # Reads what is there, and closes when the other side did.
    def receive
      data = Sys.read(@fd, 4096)
      return unless data
      if data.empty?
        close
      else
        @lines << data
      end
    end

    # The next request as a Hash, or nil. A line that is not one gets an error.
    def next_request
      while @fd && (line = @lines.take)
        message = NunuiGateway.parse_json(line)
        return message if message && message["cmd"].is_a?(String)
        send({ "ok" => false, "error" => "not a JSON object with \"cmd\"" })
      end
      close if @fd && @lines.too_long?
      nil
    end

    # Called with the answer to request, which goes out with the number that
    # the program gave.
    def answered(request, reply)
      message = {}
      message.update(reply)
      message.delete("re")
      message["re"] = request["id"] if request["id"]
      send(message)
    end

    # One that does not read is closed, so that it cannot hold the network up.
    def send(message)
      return unless @fd
      close unless Sys.write(@fd, "#{JSON.generate(message)}\n", 0)
    end

    def close
      Sys.close(@fd) if @fd
      @fd = nil
    end
  end
end
