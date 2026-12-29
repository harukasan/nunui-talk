# Sends what the nui says to the relay board over ESP-NOW, so that the relay board's
# own ATMC071 says the same at the same time, louder or to a line out. Voice
# calls it with each line it sends to the ATMC071, and with "$" when it stops.
#
# In /etc/nui.json of the nui:
#   "relay_to": "aa:bb:cc:dd:ee:ff"   the relay board's MAC (it shows it when it starts),
#                                  or "broadcast" to any relay board on the channel
#   "relay_key": "<32 hex digits>" encrypts, the same key as the relay board's.
#                                  Needs the MAC, as broadcast is not encrypted.
#
# Without "relay_to", they go to the gateway that the nui is connected through
# (gateway/ in this repository), when its computer says them. The nui learns that
# when it connects at boot, and the key comes from "gateway_key".
#
# Unicast to the MAC is acknowledged and sent again if lost; broadcast is not.
#
# The relay board answers "nunui-done 12" when its ATMC071 has said line 12.
# A muted nui (Voice.mute) waits for that instead of its own ATMC071, so that
# it goes on when the relay board has finished, unless ESP-NOW tells that the
# line did not reach it. Only with the MAC, as more than one relay board may
# hear a broadcast, and broadcast is not acknowledged.
class VoiceRelay
  # "nunui-voice 12 こんにちわ。": the sequence number lets the relay board drop a
  # message that came twice, as an acknowledgement can be lost too.
  PREFIX = "nunui-voice "
  MAX_SEQ = 9999
  DONE_PREFIX = "nunui-done "
  # The chime, speed and pitch. The volume (#G) is the relay board's own, and #V
  # only asks the version.
  COMMANDS = ["#J", "#S", "#F"]

  # nil without "relay_to" in the config and without a gateway that takes the voice.
  def self.from(config)
    to = config["relay_to"]
    if to.nil? || to.to_s.empty?
      return ESPNow.gateway_takes_voice? ? to_gateway : nil
    end
    new(to == "broadcast" ? ESPNow::BROADCAST : mac(to), config["relay_key"])
  end

  # nil when Wi-Fi was lost just now.
  def self.to_gateway
    ESPNow.start
    mac = ESPNow.add_own_gateway
    mac && new(mac, nil, true)
  end

  # "aa:bb:cc:dd:ee:ff", as ESPNow.recv_own gives the sender, from that or
  # "AA-BB-CC-DD-EE-FF" or "aabbccddeeff".
  def self.mac(text)
    hex = ""
    text.to_s.downcase.chars.each { |c| hex << c unless c == ":" || c == "-" }
    valid = hex.size == 12 && hex.chars.all? { |c| (c >= "0" && c <= "9") || (c >= "a" && c <= "f") }
    raise ArgumentError, "#{text.inspect} is not a MAC address such as aa:bb:cc:dd:ee:ff" unless valid
    [0, 2, 4, 6, 8, 10].map { |i| hex[i, 2] }.join(":")
  end

  # Speed and pitch, which the relay board keeps when the nui stops or its
  # queue is full, so that it goes on at the nui's speed and pitch.
  def self.setting?(line)
    line.start_with?("#S") || line.start_with?("#F")
  end

  def self.relayed?(line)
    return false if line.empty?
    return COMMANDS.include?(line[0, 2]) if line.start_with?("#")
    true
  end

  def self.done(seq)
    "#{DONE_PREFIX}#{seq}"
  end

  # The seq of a "nunui-done" message, or nil.
  def self.decode_done(data)
    return nil unless data.start_with?(DONE_PREFIX)
    data[DONE_PREFIX.size, data.size].to_i
  end

  def self.encode(seq, line)
    "#{PREFIX}#{seq} #{line}"
  end

  # [seq, line], or nil if it is not from VoiceRelay.
  def self.decode(data)
    return nil unless data.start_with?(PREFIX)
    seq, line = data[PREFIX.size, data.size].split(" ", 2)
    return nil if line.nil? || line.empty?
    [seq.to_i, line]
  end

  # gateway: to is the gateway, which ESPNow has added with its key.
  def initialize(to, key = nil, gateway = false)
    raise ArgumentError, "relay_key needs the relay board's MAC in relay_to, not broadcast" if key && to == ESPNow::BROADCAST
    @to = to
    @secure = key || gateway ? true : false
    @seq = 0
    # The seq of the last line that the relay board said it had finished.
    @done = nil
    # ESPNow's ticket of the last line, until it is known to have arrived.
    @ticket = nil
    @failed = false
    ESPNow.start
    ESPNow.add_own_peer(to, key: key) unless gateway || to == ESPNow::BROADCAST
    puts "relay: to #{gateway ? 'the gateway ' : ''}#{to}#{@secure ? ' encrypted' : ''} on Wi-Fi channel #{ESPNow.channel} from #{ESPNow.mac}"
  end

  # Returns the seq to ask done? about, or nil when there is nothing to wait
  # for: the line is not relayed, did not go out, or went to any relay board.
  def call(line)
    return nil unless VoiceRelay.relayed?(line)
    @seq = @seq % MAX_SEQ + 1
    forget_answers
    @ticket = ESPNow.post(@to, VoiceRelay.encode(@seq, line))
    # Once, so that a nui without Wi-Fi does not fill the log.
    puts "relay: could not send" if !@ticket && !@failed
    @failed = !@ticket
    @ticket && @to != ESPNow::BROADCAST ? @seq : nil
  rescue => e
    puts "relay: #{e.message} (#{e.class})"
    nil
  end

  # :done once the relay board has said line seq, :lost if line seq did not
  # reach it (no acknowledgement: it is off or out of reach), and :waiting
  # until either.
  def state(seq)
    take_answers
    return :done if @done == seq
    return :waiting unless seq == @seq && @ticket
    delivery = ESPNow.delivery(@ticket)
    # Not asked again, as ESPNow forgets old tickets and calls them :lost.
    @ticket = nil if delivery == :delivered
    # Once, so that a relay board that is off does not fill the log.
    puts "relay: the relay board did not get it" if delivery == :lost && !@lost
    @lost = delivery == :lost if delivery != :pending
    @lost && delivery == :lost ? :lost : :waiting
  rescue => e
    puts "relay: #{e.message} (#{e.class})"
    :lost
  end

  private

  def take_answers
    while (message = ESPNow.recv_own)
      from, data, secure = message
      next unless from == @to && (secure || !@secure)
      done = VoiceRelay.decode_done(data)
      @done = done if done
    end
  end

  # Drops the answers that came before a line, such as to the lines before
  # the nui restarted, whose seq began at 1 again. They were not read when
  # the nui was not muted.
  def forget_answers
    take_answers
    @done = nil
  end
end
