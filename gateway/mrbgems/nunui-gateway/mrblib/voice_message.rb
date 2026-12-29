module NunuiGateway
  # What a nui and the one that speaks for it send each other over ESP-NOW. The
  # nui's side is firmware/app/lib/nui/voice_relay.rb.
  module VoiceMessage
    # "nunui-voice 12 こんにちわ。" from the nui, with a number that is the same
    # when a message comes twice, and "nunui-done 12" back.
    PREFIX = "nunui-voice "
    DONE_PREFIX = "nunui-done "
    # Chime, speed and pitch. The volume (#G) is ours.
    COMMANDS = ["#J", "#S", "#F"]
    STOP = "$"
    # The longest line that an ATMC071 takes.
    MAX_BYTES = 1023

    # [number, line], or nil for anything that a nui does not send. A line break
    # would make two lines of one.
    def self.decode(data)
      return nil unless data.start_with?(PREFIX)
      rest = data[PREFIX.size, data.size]
      at = rest.index(" ")
      return nil unless at
      number = rest[0, at]
      line = rest[at + 1, rest.size]
      return nil if number.to_i.to_s != number || line.empty? || line.bytesize > MAX_BYTES
      return nil if line.include?("\n") || line.include?("\r")
      return nil if line.start_with?("#") && !COMMANDS.include?(line[0, 2])
      [number.to_i, line]
    end

    def self.done(number)
      "#{DONE_PREFIX}#{number}"
    end
  end
end
