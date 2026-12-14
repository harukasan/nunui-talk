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
# Unicast to the MAC is acknowledged and sent again if lost; broadcast is not.
class VoiceRelay
  # "nunui-voice 12 こんにちわ。": the sequence number lets the relay board drop a
  # message that came twice, as an acknowledgement can be lost too.
  PREFIX = "nunui-voice "
  MAX_SEQ = 9999
  # The chime, speed and pitch. The volume (#G) is the relay board's own, and #V
  # only asks the version.
  COMMANDS = ["#J", "#S", "#F"]

  # nil without "relay_to" in the config.
  def self.from(config)
    to = config["relay_to"]
    return nil if to.nil? || to.to_s.empty?
    new(to == "broadcast" ? ESPNow::BROADCAST : to, config["relay_key"])
  end

  def self.relayed?(line)
    return false if line.empty?
    return COMMANDS.include?(line[0, 2]) if line.start_with?("#")
    true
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

  def initialize(to, key = nil)
    raise ArgumentError, "relay_key needs the relay board's MAC in relay_to, not broadcast" if key && to == ESPNow::BROADCAST
    @to = to
    @seq = 0
    @failed = false
    ESPNow.start
    ESPNow.add_peer(to, key: key) unless to == ESPNow::BROADCAST
    puts "relay: to #{to}#{key ? ' encrypted' : ''} on Wi-Fi channel #{ESPNow.channel} from #{ESPNow.mac}"
  end

  def call(line)
    return unless VoiceRelay.relayed?(line)
    @seq = @seq % MAX_SEQ + 1
    sent = ESPNow.write(VoiceRelay.encode(@seq, line), to: @to)
    # Once, so that a nui without Wi-Fi does not fill the log.
    puts "relay: could not send" if !sent && !@failed
    @failed = !sent
  rescue => e
    puts "relay: #{e.message} (#{e.class})"
  end
end
