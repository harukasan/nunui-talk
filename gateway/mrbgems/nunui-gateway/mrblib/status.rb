module NunuiGateway
  # `nunui-gateway status`: asks the `run` of this user.
  module Status
    def self.show
      fd = Sys.connect_unix(LocalSocket.path)
      raise Error, "`nunui-gateway run` is not running" unless fd
      gateway = Request.ask(fd, { "cmd" => "status" })
      atom = Request.ask(fd, { "cmd" => "hello" })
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
      puts "Wi-Fi:   #{atom["ssid"]}, channel #{atom["channel"]}, #{atom["relay"]}" if atom["ssid"]
      puts "devices: #{stations.empty? ? "none" : stations.join(", ")}"
    end
  end
end
