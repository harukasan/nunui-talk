# A stand-in for the C side of picoruby-nunui-espnow, under its real Ruby side.
# Messages wait in inbox (the code's) and own_inbox (the firmware's) as
# [mac, data, secure, rssi], and written has what went out.
# common/test/espnow_test.c checks how the C side sorts them.
module ESPNow
  KEYED_BYTES = 1470 - 16
  GATEWAY = "02:00:00:00:00:09"

  class << self
    attr_accessor :written, :inbox, :own_inbox, :fail_sends, :busy_until, :rejected, :result, :radio
    attr_writer :on_gateway, :gateway_takes_voice
    attr_reader :peers, :own_peers, :running, :asked

    def reset
      @written = []
      @inbox = []
      @own_inbox = []
      # mac => key or nil
      @peers = {}
      @own_peers = {}
      @fail_sends = false
      # When the last send to the address gets its result, on Machine's clock.
      @busy_until = 0
      @rejected = 0
      # What every send comes to: 1 delivered, -1 lost, 0 not known yet.
      @result = 1
      # Whether Wi-Fi is there to start on.
      @radio = true
      # :own once the firmware has started it, :code while a code uses it.
      @running = []
      @asked = []
      @heard = {}
      @on_gateway = false
      @gateway_takes_voice = false
    end

    def on_gateway? = @on_gateway
    def gateway_takes_voice? = @on_gateway && @gateway_takes_voice
    def mac = "11:22:33:44:55:66"
    def channel = 6

    def _start = use(:own)
    def _open = use(:code)
    def _active = @radio

    def close
      @running.delete(:code)
      @peers = {}
      @inbox = []
      @heard = {}
      nil
    end

    def _add_peer(mac, key, own)
      return -1 if @running.empty?
      return 0 if mac == BROADCAST
      return -4 if !own && @own_peers.key?(mac)
      return -3 if key && !own && @peers.count { |m, k| k && m != mac } >= 6
      (own ? @own_peers : @peers)[mac] = key
      0
    end

    def _add_gateway(own)
      return nil unless @on_gateway
      return GATEWAY if !own && @own_peers.key?(GATEWAY)
      err = _add_peer(GATEWAY, :gateway_key, own)
      err == 0 ? GATEWAY : err
    end

    def del_peer(mac) = @peers.key?(mac) && (@peers.delete(mac) || true)

    def _post(mac, data)
      return -5 unless mac == BROADCAST || @peers.key?(mac) || @own_peers.key?(mac)
      key = @peers[mac] || @own_peers[mac]
      raise ArgumentError, "too long" if data.bytesize > (key ? KEYED_BYTES : 1470)
      return -6 if Machine.board_millis < @busy_until
      return -2 if @fail_sends
      @written << [mac, data]
      @written.size
    end

    def _delivery(ticket)
      @asked << ticket
      @result
    end

    def _take(mac)
      i = @inbox.index { |m| mac.nil? || m[0] == mac }
      return nil unless i
      message = @inbox.delete_at(i)
      @heard[message[0]] = [message[3], Machine.board_millis]
      message
    end

    def recv_own = @own_inbox.shift
    def _any = !@inbox.empty?
    def _peers_table = @heard
    def _rssi(mac) = @heard[mac]&.first

    private

    def use(who)
      return -2 unless @radio
      @running |= [who]
      0
    end
  end
  reset
end

require File.expand_path("../../common/mrbgems/picoruby-nunui-espnow/mrblib/espnow", __dir__)
