module NunuiGateway
  # `nunui-gateway send` and `recv`: ESP-NOW through the AtomS3U.
  module Messages
    # Returns 0 once it arrived.
    def self.send(mac, text)
      reply = Request.send({ "cmd" => "send", "to" => mac, "data" => Base64.strict_encode64(text) })
      return 0 if reply["ok"]
      raise Error, reply["error"] || "it did not arrive at #{mac}"
    end

    # Prints what comes until Ctrl-C: the sender, a space and the message, or
    # with json, the event as the AtomS3U sent it.
    def self.receive(json)
      fd = Sys.connect_unix(LocalSocket.path)
      raise Error, "`nunui-gateway run` is not running" unless fd
      Sys.write(fd, "{\"cmd\":\"subscribe\"}\n")
      lines = Lines.new
      while Machine.poll_signal != :INT
        next if Sys.poll([fd], 1000).empty?
        data = Sys.read(fd, 4096)
        raise Error, "`nunui-gateway run` has ended" if data && data.empty?
        lines << data if data
        while (line = lines.take)
          show(line, json)
        end
      end
      0
    rescue Interrupt
      0
    end

    def self.show(line, json)
      event = NunuiGateway.parse_json(line)
      return unless event && event["event"] == "recv"
      if json
        Sys.write(1, "#{line}\n")
      else
        Sys.write(1, "#{event["from"]} #{Base64.decode64(event["data"])}\n")
      end
    end
  end
end
