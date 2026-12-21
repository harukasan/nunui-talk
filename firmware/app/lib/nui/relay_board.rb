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
  # Messages kept for that, at most. More senders than this within REPEAT_MS
  # may get a repeat through, but cannot fill the memory.
  MAX_RECENT = 16
  DEFAULT_VOLUME = 9
  READY = "りれー/ぼーど、じゅんび/できたよ。"

  # Before anything speaks, as the relay board may use other pins.
  def self.open_voice(config)
    tx = config["voice_tx"]
    rx = config["voice_rx"]
    Voice.open(tx || Board::VOICE_TX, rx || Board::VOICE_RX) if tx || rx
  end

  def initialize(config)
    @from = config["relay_from"] ? VoiceRelay.mac(config["relay_from"]) : nil
    @key = config["relay_key"]
    raise ArgumentError, "relay_key needs relay_from, the nui's MAC" if @key && !@from
    @volume = config["volume"] || DEFAULT_VOLUME
    @queue = []
    # [from, seq, at] of the messages in the last REPEAT_MS, to drop one that
    # comes again, also after a message from another sender.
    @recent = []
    @started_at = 0
    @rejected = 0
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

  # Until Ctrl-C on the serial console, which ends the app so that R2P2
  # starts the shell. /home/app.mrb runs on R2P2's main task, where nothing
  # else looks for it. poll_signal clears a Ctrl-Z (:TSTP) too, which the
  # relay board has no use for.
  def listen
    while true
      if Machine.poll_signal == :INT
        puts "relay board: Ctrl-C, starting the shell"
        return
      end
      begin
        while (message = ESPNow.read)
          take(message[0], message[1], message[2])
        end
        speak_next
        report_rejected
      rescue => e
        # Such as no memory for a moment: the relay board must go on.
        puts "relay board: #{e.message} (#{e.class})"
      end
      sleep_ms(5)
    end
  end

  # secure is true for a message from the nui added with the key, whose HMAC
  # checked (ESPNow.read).
  def take(from, data, secure)
    return drop("from #{from}, not #{@from}") if @from && from != @from
    return drop("unencrypted from #{from}") if @key && !secure
    seq, line = VoiceRelay.decode(data)
    return drop("not a voice message from #{from}") unless line
    return drop("#{seq} #{line.inspect}, which is not relayed") unless acceptable?(line)
    now = Machine.board_millis
    return drop("#{seq} again") if repeat?(from, seq, now)
    puts "relay board: heard #{seq} #{line}"
    if line == "$"
      @queue = @queue.select { |l| VoiceRelay.setting?(l) }
      Voice.stop
    else
      make_room if @queue.size >= MAX_QUEUE
      @queue << line
    end
  end

  # Remembers the message, and says whether it came within REPEAT_MS before.
  # With while, not blocks, which are slow in mruby, as it runs for each
  # message.
  def repeat?(from, seq, now)
    kept = []
    seen = false
    i = 0
    while i < @recent.size
      r = @recent[i]
      if now - r[2] < REPEAT_MS
        kept << r
        seen = true if r[0] == from && r[1] == seq
      end
      i += 1
    end
    @recent = kept
    return true if seen
    @recent.shift if @recent.size >= MAX_RECENT
    @recent << [from, seq, now]
    false
  end

  def drop(reason)
    puts "relay board: dropped #{reason}"
    nil
  end

  # Only what the nui sends: one line of kana, or #J, #S, #F or "$". Not #G,
  # which would override the volume here, and nothing with a line break,
  # which the ATMC071 would take for two lines and answer twice.
  def acceptable?(line)
    VoiceRelay.relayed?(line) && !line.include?("\n") && !line.include?("\r") &&
      line.bytesize <= Voice::MAX_BYTES
  end

  # Drops the oldest line, but not a speed or pitch.
  def make_room
    i = 0
    i += 1 while i < @queue.size && VoiceRelay.setting?(@queue[i])
    puts "relay board: the queue is full, dropped #{@queue[i < @queue.size ? i : 0]}"
    @queue.delete_at(i < @queue.size ? i : 0)
  end

  def report_rejected
    rejected = ESPNow.rejected
    return if rejected == @rejected
    puts "relay board: dropped #{rejected - @rejected} message(s) whose HMAC did not check"
    @rejected = rejected
  end

  # The kana came normalized from the nui, so it goes to the ATMC071 as it is.
  def speak_next
    if Voice.speaking?
      if Machine.board_millis - @started_at > Voice::TIMEOUT_MS
        puts "relay board: the ATMC071 has not answered in #{Voice::TIMEOUT_MS}ms, stopping it"
        Voice.stop
      end
      return
    end
    return if @queue.empty?
    Voice.send_line(@queue.shift)
    @started_at = Machine.board_millis
  end

  # The queue, for the tests.
  attr_reader :queue
end
