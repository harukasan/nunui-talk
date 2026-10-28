# Wi-Fi power save. It is on by default, and the station then hears the server
# only at the access point's beacons, every 102.4ms. That made the TLS handshake
# to Cloudflare 1s longer, so keep the station awake while talking.
#
#   WiFiPower.awake { talk }
module WiFiPower
  def self.awake
    _set_save(false)
    yield
  ensure
    _set_save(true)
  end
end
