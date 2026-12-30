module NunuiGateway
  # `nunui-gateway status`: asks the `run` of this user.
  module Status
    def self.show(with_password)
      fd = Sys.connect_unix(LocalSocket.path)
      raise Error, "`nunui-gateway run` is not running" unless fd
      gateway = Request.ask(fd, { "cmd" => "status" })
      atom = Request.ask(fd, { "cmd" => "hello" })
      wifi = Request.ask(fd, { "cmd" => "wifi" })
      Sys.close(fd)
      raise Error, "`nunui-gateway run` does not answer" unless gateway && atom && wifi
      puts "relay:   #{gateway["relaying"] ? "on" : "off"}"
      puts "frames:  #{gateway["frames_up"]} up, #{gateway["frames_down"]} down, " \
           "#{gateway["frames_dropped"]} dropped, port opened again #{gateway["reopened"]} times"
      puts "voice:   #{gateway["voice"]}"
      show_atom(gateway, atom, wifi, with_password)
      0
    end

    def self.show_atom(gateway, atom, wifi, with_password)
      unless atom["ok"]
        puts "AtomS3U: #{gateway["attached"] ? "connected, but " : ""}#{atom["error"]}"
        return
      end
      stations = atom["stations"] || []
      puts "AtomS3U: version #{atom["version"]}, #{atom["free_heap"]} bytes free (once #{atom["min_free_heap"]})"
      if wifi["password"]
        password = with_password ? "password #{wifi["password"]}, " : ""
        puts "Wi-Fi:   #{atom["ssid"]}, #{password}channel #{atom["channel"]}, #{atom["relay"]}"
      else
        puts "Wi-Fi:   no key yet: run `nunui-gateway setup`"
      end
      puts "devices: #{stations.empty? ? "none" : stations.join(", ")}"
    end
  end
end
