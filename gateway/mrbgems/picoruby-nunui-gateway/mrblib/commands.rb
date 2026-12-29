# What nunui-gateway on the computer can ask the AtomS3U.
class GatewayCommands
  # Channels that do not overlap.
  CHANNELS = [1, 6, 11]

  def initialize(settings)
    @settings = settings
    @channel = nil
    @started = false
    @applied = false
    @restart = nil
    @voice = false
    # The peers of the app before this one, which someone ended for the shell.
    # Those that have left since then may have no event, and too many of them
    # would leave no room for new ones. start adds those that are here.
    ESPNow.close
  end

  # Starts the access point with the settings, if there are any yet. It is up
  # once the computer relays.
  def start
    @applied = false
    return false unless @settings.key
    channel = @settings.channel
    if channel == 0
      found = Gateway.scan
      # It cannot listen while the access point is up, which then stays where it is.
      channel = found ? quietest_channel(found) : @channel || CHANNELS[0]
    end
    @channel = channel
    return false unless Gateway.start(@settings.key, channel)
    @started = true
    @applied = true
    # Those that joined before the app started, or before the key changed.
    stations = Gateway.status["stations"]
    i = 0
    while i < stations.size
      add_station(stations[i])
      i += 1
    end
    true
  rescue ArgumentError => e
    puts "#{e.message} (#{e.class})"
    false
  end

  # Sent once at the start, for a computer that is already listening.
  def ready
    message = status
    message["event"] = "ready"
    message
  end

  # The answer to request, with its number in "re".
  def answer(request)
    reply = run(request)
    reply["re"] = request["id"]
    reply
  rescue StandardError => e
    { "re" => request["id"], "ok" => false, "error" => "#{e.message} (#{e.class})" }
  end

  # The next message about something that happened, or nil.
  def next_event
    event = Gateway.next_event
    return received unless event
    if event[0] == "station"
      if joined?(event[2])
        add_station(event[2])
      else
        ESPNow.del_peer(event[2])
      end
      { "event" => "station", "joined" => event[1], "mac" => event[2] }
    else
      { "event" => "relay", "state" => event[1] ? "ready" : "down" }
    end
  end

  # Restarts if the last request asked for it. Apart from answer, so that the
  # answer goes out first.
  def run_restart
    if @restart == "restart"
      Gateway.restart
    elsif @restart == "bootloader"
      Gateway.bootloader
    end
  end

  private

  def run(request)
    command = request["cmd"]
    if command == "hello"
      status
    elsif command == "configure"
      configure(request["key"], request["channel"] || 0)
    elsif command == "wifi"
      { "ok" => true, "ssid" => Gateway.status["ssid"], "password" => Gateway.password }
    elsif command == "send"
      { "ok" => ESPNow.send(request["to"], Base64.decode64(request["data"])) }
    elsif command == "add_peer"
      request["key"] ? ESPNow.add_peer(request["mac"], key: request["key"]) : ESPNow.add_peer(request["mac"])
      { "ok" => true }
    elsif command == "del_peer"
      { "ok" => ESPNow.del_peer(request["mac"]) }
    elsif command == "voice"
      take_voice(request["on"] ? true : false)
    elsif command == "restart" || command == "bootloader"
      @restart = command
      { "ok" => true }
    else
      { "ok" => false, "error" => "unknown command" }
    end
  end

  # Tells the nuis in the hellos whether the computer speaks for them, and passes
  # on what they send for that.
  def take_voice(on)
    # What has come until now is too old to be said.
    while on && !@voice && ESPNow.recv_own
    end
    @voice = on
    Gateway.take_voice(on)
    { "ok" => true }
  end

  # A nui on our access point knows the key, so it can also be a peer of ours.
  def add_station(mac)
    ESPNow.add_peer(mac, key: Gateway.espnow_key)
  rescue ESPNow::Error => e
    puts "#{e.message} (#{e.class})"
  end

  # Whether it is on the access point now. The events may be old after someone
  # used the shell, and those since then may be missing.
  def joined?(mac)
    stations = Gateway.status["stations"]
    i = 0
    while i < stations.size
      return true if stations[i] == mac
      i += 1
    end
    false
  end

  # The next ESP-NOW message as an event, or nil: "nunui" for one between
  # firmwares, which starts with "nunui-", and "recv" for the others. Without
  # Wi-Fi, each recv would try to start ESP-NOW.
  def received
    return nil unless @started
    # Taken also while nobody wants them, as they would stay in memory.
    while (own = ESPNow.recv_own)
      # Without the key, anybody near could speak through the computer.
      next unless @voice && own[2]
      return { "event" => "nunui", "from" => own[0], "data" => Base64.strict_encode64(own[1]) }
    end
    message = ESPNow.recv
    return nil unless message
    { "event" => "recv", "from" => message[0], "data" => Base64.strict_encode64(message[1]),
      "secure" => message[2], "rssi" => message[3] }
  end

  # nunui-gateway sends this each time it connects, so nothing happens when the
  # settings are the same and have been applied. Gateway.start only hands them
  # over: whether the access point took them shows in the status, later.
  def configure(key, channel)
    changed = @settings.update(key, channel)
    return { "ok" => true, "changed" => false } unless changed || !@applied || Gateway.status["relay"] == "failed"
    started = start
    reply = { "ok" => started, "changed" => true }
    reply["error"] = "the access point does not start with this key and channel" unless started
    reply
  end

  # The one of CHANNELS where the least comes from the access points on it and up
  # to 4 channels beside it, which overlap. found is [[channel, rssi], ...].
  def quietest_channel(found)
    best = nil
    least = nil
    i = 0
    while i < CHANNELS.size
      load = 0
      j = 0
      while j < found.size
        distance = (found[j][0] - CHANNELS[i]).abs
        # From 1 for one hardly heard (-95dBm) to 70 for one close by.
        strength = found[j][1] + 95
        strength = 1 if strength < 1
        load += strength * (5 - distance) if distance < 5
        j += 1
      end
      if least.nil? || load < least
        least = load
        best = CHANNELS[i]
      end
      i += 1
    end
    best
  end

  def status
    status = Gateway.status
    status["ruby_free_heap"] = PicoRubyVM.memory_statistics[:free]
    status["ok"] = true
    status
  end
end
