module NunuiGateway
  # `nunui-gateway status`: asks the `run` of this user.
  module Status
    # Longer than AtomConsole::TIMEOUT_MS, after which `run` answers for the AtomS3U.
    WAIT_MS = 5000

    def self.show
      fd = Sys.connect_unix(LocalSocket.path)
      raise Error, "`nunui-gateway run` is not running" unless fd
      lines = Lines.new
      gateway = ask(fd, lines, "status")
      atom = ask(fd, lines, "hello")
      Sys.close(fd)
      raise Error, "`nunui-gateway run` does not answer" unless gateway && atom
      puts "relay:   #{gateway["relaying"] ? "on" : "off"}"
      puts "frames:  #{gateway["frames_up"]} up, #{gateway["frames_down"]} down, " \
           "#{gateway["frames_dropped"]} dropped, port opened again #{gateway["reopened"]} times"
      show_atom(gateway, atom)
      0
    end

    def self.show_atom(gateway, atom)
      unless atom["ok"]
        puts "AtomS3U: #{gateway["attached"] ? "connected, but " : ""}#{atom["error"]}"
        return
      end
      stations = atom["stations"] || []
      puts "AtomS3U: version #{atom["version"]}, #{atom["free_heap"]} bytes free"
      puts "Wi-Fi:   #{atom["ssid"]}, channel #{atom["channel"]}, #{atom["relay"]}"
      puts "devices: #{stations.empty? ? "none" : stations.join(", ")}"
    end

    # The answer to one request, or nil.
    def self.ask(fd, lines, command)
      return nil unless Sys.write(fd, "#{JSON.generate({ "id" => 1, "cmd" => command })}\n")
      line = nil
      until (line = lines.take)
        return nil if Sys.poll([fd], WAIT_MS).empty?
        data = Sys.read(fd, 4096)
        return nil if data && data.empty?
        lines << data if data
      end
      NunuiGateway.parse_json(line)
    end
  end
end
