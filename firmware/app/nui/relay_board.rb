# The relay board: a second board with an ATMC071 and a bigger speaker (or a
# line out), which says what the nui says. The nui sends each line over
# ESP-NOW (VoiceRelay), and the relay board writes it to its own ATMC071. It needs no
# microphone, accelerometer or hands, and no server.
#
# In /etc/nui.json of the relay board:
#   "role": "relay"
#   "relay_from": "aa:bb:cc:dd:ee:ff"  the nui's MAC (the nui shows it when it
#                                      starts). Without it, any nui is heard.
#   "relay_key": "<32 hex digits>"     the nui's key, which needs relay_from
#   "volume": 9                        0 to 9, the relay board's own
#   "voice_tx": 9, "voice_rx": 8       the ESP32's pins to the ATMC071
#
# Both must be on the same Wi-Fi channel, so connect the relay board to the same
# access point as the nui.
class RelayBoard
  # Lines that wait while the relay board still speaks. The nui waits for its own
  # ATMC071 before the next line, so more than one or two is unusual.
  MAX_QUEUE = 8
  # The same sequence number again within this is a message sent twice.
  REPEAT_MS = 2000
  DEFAULT_VOLUME = 9
  READY = "りれー/ぼーど、じゅんび/できたよ。"

  # Before anything speaks, as the relay board may use other pins.
  def self.open_voice(config)
    tx = config["voice_tx"]
    rx = config["voice_rx"]
    Voice.open(tx || Board::VOICE_TX, rx || Board::VOICE_RX) if tx || rx
  end

  def initialize(config)
    @from = config["relay_from"]&.downcase
    @key = config["relay_key"]
    raise ArgumentError, "relay_key needs relay_from, the nui's MAC" if @key && !@from
    @volume = config["volume"] || DEFAULT_VOLUME
    @queue = []
    @seen = {}
    @started_at = 0
  end

  def run
    ESPNow.start
    ESPNow.add_peer(@from, key: @key) if @key
    puts "relay board: MAC #{ESPNow.mac} on Wi-Fi channel #{ESPNow.channel}, " \
         "hearing #{@from || 'any nui'}#{@key ? ' encrypted' : ''}"
    begin
      Voice.reset
      Voice.command("#G#{Voice.limit(@volume, 9)}")
      Voice.say(READY)
    rescue Voice::Error => e
      puts "relay board: #{e.message}"
    end
    # With power save the station sleeps between beacons and misses messages.
    WiFiPower.awake { listen }
  end

  def listen
    while true
      while (message = ESPNow.read)
        take(message[0], message[1], message[2])
      end
      speak_next
      sleep_ms(5)
    end
  end

  def take(from, data, broadcast)
    return if @from && from != @from
    # Only a message to this relay board can have been encrypted.
    return if @key && broadcast
    seq, line = VoiceRelay.decode(data)
    return unless line
    now = Machine.board_millis
    last = @seen[from]
    return if last && last[0] == seq && now - last[1] < REPEAT_MS
    @seen[from] = [seq, now]
    if line == "$"
      @queue.clear
      Voice.stop
    else
      @queue.shift if @queue.size >= MAX_QUEUE
      @queue << line
    end
  end

  # The kana came normalized from the nui, so it goes to the ATMC071 as it is.
  def speak_next
    if Voice.speaking?
      Voice.stop if Machine.board_millis - @started_at > Voice::TIMEOUT_MS
      return
    end
    return if @queue.empty?
    Voice.send_line(@queue.shift)
    @started_at = Machine.board_millis
  end

  # The queue, for the tests.
  attr_reader :queue
end
