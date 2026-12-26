module NunuiGateway
  # `nunui-gateway setup`: makes the key that the AtomS3U and the nui share, if there
  # is none yet, and gives it to the AtomS3U.
  module Setup
    def self.run(channel)
      path = NunuiGateway.config_path
      config = NunuiGateway.load_config(path)
      new_key = config["gateway_key"].nil?
      config["gateway_key"] = Sys.random_hex(32) if new_key
      config["channel"] = parse_channel(channel) if channel
      if new_key || channel
        directory = path[0, path.size - "/config.json".size]
        Sys.make_directory(directory)
        Sys.write_private(path, "#{JSON.generate(config)}\n")
        NunuiGateway.log("wrote #{path}")
      end
      tell_atom(config)
      NunuiGateway.log("the nui needs this line in its /etc/nui.json:")
      puts "\"gateway_key\": \"#{config["gateway_key"]}\","
      0
    end

    def self.parse_channel(text)
      channel = text.to_i
      raise Error, "the channel must be 0 to 11" unless channel.to_s == text && channel >= 0 && channel <= 11
      channel
    end

    # `run` does the same when it starts, so one that is not there is no error.
    def self.tell_atom(config)
      reply = Request.send(NunuiGateway.configure_request(config))
      raise NotConnected if reply["error"] == AtomConsole::NOT_CONNECTED
      raise Error, "the AtomS3U does not take the key: #{reply["error"]}" unless reply["ok"]
      NunuiGateway.log("the AtomS3U has the key")
    rescue NotConnected
      NunuiGateway.log("the AtomS3U is not connected; `run` will give it the key")
    end
  end
end
