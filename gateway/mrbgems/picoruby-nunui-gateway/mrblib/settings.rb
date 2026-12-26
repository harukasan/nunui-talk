# What nunui-gateway on the computer has set, kept in flash so that the AtomS3U
# also starts without it.
class GatewaySettings
  PATH = "/etc/gateway.json"

  def initialize(path = PATH)
    @path = path
    @values = load
  end

  # The key shared with the nui, as 64 hexadecimal digits, or nil.
  def key
    @values["gateway_key"]
  end

  # 1 to 11, or 0 to choose one at each start.
  def channel
    @values["channel"] || 0
  end

  # Returns whether anything is different from before.
  def update(key, channel)
    return false if key == self.key && channel == self.channel
    @values = { "gateway_key" => key, "channel" => channel }
    File.open(@path, "w") { |f| f.write(JSON.generate(@values)) }
    true
  end

  private

  def load
    return {} unless File.exist?(@path)
    values = JSON.parse(File.open(@path, "r") { |f| f.read })
    values.is_a?(Hash) ? values : {}
  rescue StandardError => e
    puts "#{@path}: #{e.message} (#{e.class})"
    {}
  end
end
