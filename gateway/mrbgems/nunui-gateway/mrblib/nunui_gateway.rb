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
      status    show what `run` and the AtomS3U are doing
      ports     show the AtomS3U's two serial ports
      restart   restart the AtomS3U
      bootloader
                restart the AtomS3U so that esptool can write its flash
  TEXT

  # The size of a full-speed USB packet, in bytes.
  USB_PACKET = 64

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
    elsif command == "status" && rest.empty?
      Status.show
    elsif command == "ports" && rest.empty?
      show_ports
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

  # Writes to a port of the AtomS3U. A write that fills its last USB packet does
  # not look finished there, as Linux sends no empty packet after it, and stays in
  # the AtomS3U's USB controller until more comes. In two writes, both end in a
  # packet that is not full.
  def self.write_usb(fd, data)
    return Sys.write(fd, data) unless data.bytesize % USB_PACKET == 0
    Sys.write(fd, data.byteslice(0, 1)) && Sys.write(fd, data.byteslice(1, data.bytesize))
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
