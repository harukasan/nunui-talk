# nunui-gateway: gives the nui a network through an AtomS3U on this computer's
# USB. The commands are here; `run` itself is in runner.rb.
module NunuiGateway
  USAGE = <<~TEXT
    usage: nunui-gateway <command>
      setup [--channel N]
                make the key that the AtomS3U and the nui share, if there is none
                yet, and set the Wi-Fi channel: 1 to 11, or 0 for the quietest at
                each start
      run [--ethernet PATH] [--console PATH] [--verbose]
                relay the AtomS3U's network until Ctrl-C
      send MAC TEXT
                send an ESP-NOW message, and wait until it arrived. MAC is one of
                `devices` in `status`, or ff:ff:ff:ff:ff:ff for anyone near
      recv [--json]
                print the ESP-NOW messages that come, until Ctrl-C
      voice on|off
                say what the nui says on this computer too, or stop that. Needs
                the program of "voice" in the settings
      status [--show-password]
                show what `run` and the AtomS3U are doing, and the Wi-Fi's
                password only when asked
      ports     show the AtomS3U's two serial ports
      console   use the AtomS3U's console from this terminal, while `run` is not
                running. Ctrl-] leaves
      restart   restart the AtomS3U
      bootloader
                restart the AtomS3U so that esptool can write its flash
  TEXT

  # Something the user has to put right. main prints the message alone.
  class Error < StandardError
  end

  class NotConnected < Error
  end

  def self.main(argv)
    command = argv[0]
    rest = argv[1, argv.size] || []
    if command == "run"
      options = parse_options(rest, ["--ethernet", "--console"], ["--verbose"])
      return usage unless options
      Runner.new(options, load_config).run
    elsif command == "setup"
      options = parse_options(rest, ["--channel"], [])
      return usage unless options
      Setup.run(options["--channel"])
    elsif command == "send" && rest.size == 2
      Messages.send(rest[0], rest[1])
    elsif command == "recv"
      options = parse_options(rest, [], ["--json"])
      return usage unless options
      Messages.receive(options["--json"])
    elsif command == "voice" && (rest == ["on"] || rest == ["off"])
      VoiceCommand.run(rest[0] == "on")
    elsif command == "status"
      options = parse_options(rest, [], ["--show-password"])
      return usage unless options
      Status.show(options["--show-password"])
    elsif command == "ports" && rest.empty?
      show_ports
    elsif command == "console" && rest.empty?
      Terminal.run
    elsif (command == "restart" || command == "bootloader") && rest.empty?
      restart(command)
    elsif command == "help" || command == "--help" || command == "-h"
      puts USAGE
      0
    else
      usage
    end
  rescue Error => e
    log(e.message)
    1
  end

  def self.usage
    Sys.write(2, USAGE)
    2
  end

  # {"--ethernet" => "/dev/ttyACM1", "--verbose" => true}, or nil when argv has
  # something else in it.
  def self.parse_options(argv, with_value, flags)
    options = {}
    i = 0
    while i < argv.size
      name = argv[i]
      if flags.include?(name)
        options[name] = true
      elsif with_value.include?(name) && argv[i + 1]
        i += 1
        options[name] = argv[i]
      else
        return nil
      end
      i += 1
    end
    options
  end

  def self.show_ports
    ports = Ports.find
    unless ports
      log("no AtomS3U with the gateway's firmware in #{Ports.directory}")
      return 1
    end
    puts "console  #{ports[0]}"
    puts "ethernet #{ports[1]}"
    0
  end

  def self.restart(command)
    reply = Request.send({ "cmd" => command })
    raise Error, reply["error"] unless reply["ok"]
    0
  end

  # Messages go to stderr, so that stdout has only what a command was asked for.
  def self.log(message)
    Sys.write(2, "nunui-gateway: #{message}\n")
  end

  # What the AtomS3U printed.
  def self.log_atom(line)
    Sys.write(2, "atom: #{line}\n")
  end

  def self.config_path
    base = ENV["XDG_CONFIG_HOME"]
    base = "#{ENV["HOME"]}/.config" if base.nil? || base.empty?
    "#{base}/nunui-gateway/config.json"
  end

  # The settings, or {} when there is no file yet.
  def self.load_config(path = config_path)
    return {} unless File.exist?(path)
    text = File.open(path, "r") { |f| f.read }
    config = parse_json(text)
    raise Error, "#{path} is not a JSON object" unless config
    passt = config["passt"]
    unless passt.nil? || passt == "fd" || passt == "socket"
      raise Error, "\"passt\" in #{path} must be \"fd\" or \"socket\""
    end
    config
  end

  # Writes the settings to a file that only this user can read.
  def self.save_config(config)
    path = config_path
    Sys.make_directory(path[0, path.size - "/config.json".size])
    Sys.write_private(path, "#{JSON.generate(config)}\n")
    log("wrote #{path}")
  end

  # The request that gives the AtomS3U the settings it shares with us.
  def self.configure_request(config)
    { "cmd" => "configure", "key" => config["gateway_key"], "channel" => config["channel"] || 0 }
  end

  # For what has to be there only while we run: our sockets.
  def self.runtime_path(name)
    base = ENV["XDG_RUNTIME_DIR"]
    return "/tmp/#{name}-#{Sys.uid}.sock" if base.nil? || base.empty?
    "#{base}/#{name}.sock"
  end

  # The object in text, or nil when text is not a JSON object.
  def self.parse_json(text)
    value = JSON.parse(text.to_s)
    value.is_a?(Hash) ? value : nil
  rescue StandardError
    nil
  end
end
