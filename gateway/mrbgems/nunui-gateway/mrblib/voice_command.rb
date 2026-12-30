module NunuiGateway
  # `nunui-gateway voice on` and `voice off`: whether this computer speaks for
  # the nui. It is kept in the settings, and a `run` changes over at once.
  module VoiceCommand
    def self.run(on)
      config = NunuiGateway.load_config
      unless Voice.settings(config)
        raise Error, "no voice program yet: put \"voice\" into #{NunuiGateway.config_path}"
      end
      config["voice"]["on"] = on
      NunuiGateway.save_config(config)
      fd = Sys.connect_unix(LocalSocket.path)
      unless fd
        NunuiGateway.log("`run` is not running; it will know when it starts")
        return 0
      end
      reply = Request.ask(fd, { "cmd" => "reload" })
      Sys.close(fd)
      raise Error, "`nunui-gateway run` does not answer" unless reply
      raise Error, reply["error"] unless reply["ok"]
      0
    end
  end
end
