# The LED of the AtomS3U, which shows how the gateway is doing.
class GatewayLight
  PIN = 35
  # How often to look at the state. Not each change of it is an event.
  UPDATE_MS = 500
  # Red, green and blue of 255, dim as it may stand near a bed.
  COLORS = {
    "off" => [0, 0, 0],
    # The access point is not up, as it did not take the settings.
    "failed" => [12, 0, 0],
    # The computer has not given a key yet: `nunui-gateway setup`.
    "no key" => [8, 0, 8],
    # The computer does not relay.
    "down" => [10, 4, 0],
    # The access point is up, and nobody is on it.
    "ready" => [0, 0, 12],
    # A nui is on it.
    "connected" => [0, 8, 0],
  }

  # What to show for Gateway.status and the key in the settings.
  def self.state_of(status, key)
    return "no key" unless key
    return status["relay"] unless status["relay"] == "ready"
    status["stations"].empty? ? "ready" : "connected"
  end

  # The one RMT for all apps: each new one takes another of its 4 channels, and
  # the app may be started again from the shell.
  def self.rmt
    # M5Stack calls it a WS2812 or an SK6812. Both take these.
    @rmt ||= RMT.new(PIN, t0h_ns: 300, t0l_ns: 900, t1h_ns: 650, t1l_ns: 600, reset_ns: 60_000)
  end

  def initialize(rmt = GatewayLight.rmt)
    @rmt = rmt
    @state = nil
  end

  # Writes to the LED only when the state is another one than before.
  def show(state)
    return if state == @state
    @state = state
    red, green, blue = COLORS[state]
    @rmt.write(green, red, blue)
  end
end
