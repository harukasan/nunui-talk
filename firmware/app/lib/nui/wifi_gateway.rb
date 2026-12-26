# The gateway on a computer's USB (gateway/ in this repository) as the access
# point, before the one in /etc/network/wifi.yml. /bin/wifi_connect asks at boot,
# before each try (vendor/patches/picoruby/0002-connect-to-gateway.patch), so a
# gateway that starts late is found too.
#
# Without "gateway_key" in /etc/nui.json, nothing here looks for one.
require "json"

module WifiGateway
  CONFIG_PATH = "/etc/nui.json"

  # [ssid, password] of a gateway that has our key and relays now, or nil. Takes
  # up to 3 seconds. Raises nothing, as the nui then connects as without it.
  def self.find
    key = gateway_key
    return nil unless key
    puts "nui: looking for the gateway"
    found = ESPNow.find_gateway(key)
    puts "nui: #{found ? "found #{found[0]}" : "no gateway"}"
    found
  rescue StandardError => e
    puts "nui: cannot look for the gateway: #{e.message} (#{e.class})"
    nil
  end

  def self.gateway_key
    return nil unless File.exist?(CONFIG_PATH)
    config = JSON.parse(File.open(CONFIG_PATH, "r") { |f| f.read })
    config.is_a?(Hash) ? config["gateway_key"] : nil
  end
end
