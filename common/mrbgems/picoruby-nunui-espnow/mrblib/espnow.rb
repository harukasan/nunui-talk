# ESP-NOW: short messages between ESP32s, straight over the air and not through
# the access point. It runs on the Wi-Fi channel of the station, so both sides
# must be on the same channel (such as at the same access point). MAC addresses
# are written "aa:bb:cc:dd:ee:ff".
#
#   stick = ESPNow.add_peer("aa:bb:cc:dd:ee:ff", key: "<32 hex digits>")
#   stick.send("hello")                       # true once it arrived
#   stick.recv(seconds: 2)                    # what came from it, or nil
#
#   ESPNow.send("aa:bb:cc:dd:ee:ff", "hello") # to a peer added before
#   ESPNow.send(ESPNow::BROADCAST, "hello")   # to anyone near
#   mac, data = ESPNow.recv(seconds: 2)       # from anyone, or nil
#
# Unicast is acknowledged and sent again if lost; broadcast is not. With a key
# the messages to and from that peer are encrypted, and the peer must add this
# one with the same key. They also carry an HMAC of the key, and are secure
# only if it checked, as ESP-NOW may pass on a plain frame that only claims the
# peer's address. One with a wrong HMAC is dropped, and counted in
# ESPNow.rejected. docs/espnow.md tells how to build the other side.
#
# The methods above are for the code from the server. ESP-NOW starts with the
# first of them, and Runner ends it with close, which forgets the peers and the
# messages. The firmware's own use, the voice for the relay board or the gateway,
# goes through start, add_own_peer, add_own_gateway, post, delivery and recv_own
# beside it, and neither side sees the other's messages. No method here needs a lock: each reads or changes
# the state in C, which no task switch can split.
module ESPNow
  class Error < StandardError; end

  BROADCAST = "ff:ff:ff:ff:ff:ff"
  # 16 less to a peer with a key, for the HMAC.
  MAX_BYTES = 1470
  # The result of a send usually comes within a few ms. ESP-NOW tries again by
  # itself before it gives up.
  SEND_WAIT_MS = 100
  SEND_POLL_MS = 5
  # One message to an address goes out at a time, and C gives up on the result
  # of one after 1000ms.
  BUSY_WAIT_MS = 1100
  RECV_POLL_MS = 20

  # A peer that add_peer has added.
  class Peer
    attr_reader :mac

    def initialize(mac, secure)
      @mac = mac
      @secure = secure
    end

    # Whether it was added with a key.
    def secure?
      @secure
    end

    def send(data)
      ESPNow.send(@mac, data)
    end

    # The next message from this peer, or nil. Messages from others stay for
    # ESPNow.recv and their own recv.
    def recv(seconds: 0)
      message = ESPNow.wait_for(@mac, seconds)
      message ? message[1] : nil
    end

    # The strength of the last message from it in dBm, or nil before one came.
    def rssi
      ESPNow._rssi(@mac)
    end

    def remove
      ESPNow.del_peer(@mac)
    end
  end

  # Whether messages can be sent and heard now.
  def self.active?
    _open == 0 && _active
  end

  # key: is left out for no key. nil raises, as it is a key that was not found,
  # and the messages would go out for anyone to read.
  def self.add_peer(mac, key: false)
    raise ArgumentError, "ESPNow.add_peer got nil as key:, so there is no such key" if key.nil?
    raise ArgumentError, "ESPNow.add_peer cannot add a key for broadcast" if key && mac == BROADCAST
    open!
    check_added(mac, _add_peer(mac, key || nil, false))
    Peer.new(mac, key ? true : false)
  end

  # The gateway that the nui is connected through (gateway/ in this repository),
  # as a Peer with a key, or nil when it is connected through something else.
  def self.gateway
    open!
    mac = gateway_mac(_add_gateway(false))
    mac && Peer.new(mac, true)
  end

  # Sends the String and waits until the result is known. Whether it arrived;
  # for broadcast, whether it went out.
  def self.send(mac, data)
    unless data.is_a?(String) && !data.empty?
      raise ArgumentError, "ESPNow.send takes a String that is not empty (JSON.generate makes one): #{data.inspect}"
    end
    return false unless _open == 0
    ticket = post(mac, data, SEND_WAIT_MS)
    return false unless ticket
    started = Machine.board_millis
    while true
      result = _delivery(ticket)
      return result > 0 unless result == 0
      return false if Machine.board_millis - started >= SEND_WAIT_MS
      sleep_ms(SEND_POLL_MS)
    end
  end

  # The next message from anyone, [mac, data, secure, rssi], or nil.
  def self.recv(seconds: 0)
    wait_for(nil, seconds)
  end

  # Whether recv has something to give.
  def self.any?
    _open == 0 && _any
  end

  # Who was heard since the code began, the last 20: { mac => [rssi, ms] },
  # with ms on Machine.board_millis's clock.
  def self.peers_table
    _open == 0 ? _peers_table : {}
  end

  # The next message from mac (nil for anyone), waiting up to seconds.
  def self.wait_for(mac, seconds)
    unless seconds.is_a?(Integer) && seconds >= 0 && seconds <= 60
      raise ArgumentError, "recv takes 0 to 60 seconds: #{seconds.inspect}"
    end
    _open
    started = Machine.board_millis
    while true
      message = _take(mac)
      return message if message
      return nil if Machine.board_millis - started >= seconds * 1000
      sleep_ms(RECV_POLL_MS)
    end
  end

  # For the firmware's own use, from here on.

  # Starts ESP-NOW for good, after Wi-Fi has connected.
  def self.start
    check_started(_start)
  end

  # Its messages come from recv_own, and a code can neither replace nor remove
  # it.
  def self.add_own_peer(mac, key: nil)
    check_added(mac, _add_peer(mac, key, true))
    true
  end

  # The same for the gateway that the nui is connected through. The code can still
  # use it by ESPNow.gateway. Returns its MAC, or nil as ESPNow.gateway.
  def self.add_own_gateway
    gateway_mac(_add_gateway(true))
  end

  # Sends without waiting for the result, but after that of the last message to
  # mac, which usually comes within a few ms. Returns the ticket to ask delivery
  # about, or nil if it could not go out.
  def self.post(mac, data, busy_wait_ms = BUSY_WAIT_MS)
    started = Machine.board_millis
    ticket = _post(mac, data)
    while ticket == -6 && Machine.board_millis - started < busy_wait_ms
      sleep_ms(SEND_POLL_MS)
      ticket = _post(mac, data)
    end
    raise Error, "#{mac} is not a peer: call ESPNow.add_peer first" if ticket == -5
    ticket > 0 ? ticket : nil
  end

  # Whether it arrived: :delivered once the peer acknowledged it (broadcast is
  # always :delivered), :lost if it did not, and :pending until the result
  # comes.
  def self.delivery(ticket)
    result = _delivery(ticket)
    return :pending if result == 0
    result > 0 ? :delivered : :lost
  end

  def self.open!
    check_started(_open)
  end

  def self.check_started(err)
    raise Error, "ESP-NOW failed to start (#{err}). Has Wi-Fi connected?" unless err == 0
    true
  end

  def self.gateway_mac(added)
    check_added("the gateway", added) if added.is_a?(Integer)
    added
  end

  def self.check_added(mac, err)
    return if err == 0
    raise Error, "ESPNow.add_peer takes up to 6 peers with a key, and 19 in all" if err == -3
    raise Error, "#{mac} is the nui's own relay board or gateway" if err == -4
    raise Error, "ESP-NOW failed to add #{mac} (#{err})"
  end
end
