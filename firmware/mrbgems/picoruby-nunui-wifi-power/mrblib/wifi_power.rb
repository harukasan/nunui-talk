# Wi-Fi power save. It is on by default, and the station then hears the server
# only at the access point's beacons, every 102.4ms. That made the TLS handshake
# to Cloudflare 1s longer, so keep the station awake while talking.
#
#   WiFiPower.awake { talk }
#
# It nests: power save comes back when the outermost block ends.
#
# WiFiPower.keep_connected makes the station connect again when it loses the
# access point. WiFiPower.lost? tells that it is lost now, and
# WiFiPower.reconnects counts the times it came back.
module WiFiPower
  @depth = 0

  def self.awake
    _set_save(false) if @depth == 0
    @depth += 1
    begin
      yield
    ensure
      @depth -= 1
      _set_save(true) if @depth == 0
    end
  end
end
