# ESP-NOW: short messages between ESP32s, straight over the air and not through
# the access point. It runs on the Wi-Fi channel of the station, so start it
# after Wi-Fi has connected, and both sides must be on the same channel (the
# same access point). MAC addresses are written "aa:bb:cc:dd:ee:ff".
#
#   ESPNow.start
#   ESPNow.add_peer("aa:bb:cc:dd:ee:ff")           # needed for unicast
#   ESPNow.write("こんにちわ。", to: "aa:bb:cc:dd:ee:ff")
#   ESPNow.write("こんにちわ。")                     # broadcast
#   ESPNow.delivery                                  # :delivered, :lost or :pending
#   from, data, secure = ESPNow.read                 # nil if nothing came
#
# Unicast is acknowledged and sent again if lost; broadcast is not. With a key
# (32 hex digits) the messages to and from that peer are encrypted, and the
# peer must add this one with the same key. Broadcast cannot be encrypted.
# They also carry an HMAC of the key, and read says secure only for a message
# from such a peer whose HMAC checked, as ESP-NOW may pass on a plain frame
# that only claims the peer's address. One with a wrong HMAC is dropped, and
# counted in ESPNow.rejected.
module ESPNow
  class Error < StandardError; end

  BROADCAST = "ff:ff:ff:ff:ff:ff"
  # 16 less to a peer with a key, for the HMAC.
  MAX_BYTES = 1470

  def self.start
    err = _start
    raise Error, "ESP-NOW failed to start (#{err}). Has Wi-Fi connected?" unless err == 0
    true
  end

  def self.add_peer(mac, key: nil)
    err = _add_peer(mac, key)
    raise Error, "ESP-NOW failed to add #{mac} (#{err})" unless err == 0
    true
  end

  # Returns false if ESP-NOW could not queue it, such as without the peer.
  # true does not mean it arrived.
  def self.write(data, to: BROADCAST)
    _send(to, data.to_s) == 0
  end

  # Whether the last write arrived: :delivered once the peer acknowledged it
  # (ESP-NOW sends a unicast again a few times first; broadcast is always
  # :delivered), :lost if it did not, and :pending until the result comes.
  def self.delivery
    result = _delivery
    return :pending if result == 0
    result > 0 ? :delivered : :lost
  end
end
