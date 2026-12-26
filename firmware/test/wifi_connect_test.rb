require_relative "test_helper"
require "tmpdir"
require "yaml"

# /bin/wifi_connect of R2P2 with our patches, which runs before the app at boot:
# which access points it tries. It needs `rake setup`.
class WifiConnectTest < Minitest::Test
  SCRIPT = File.expand_path("../../vendor/R2P2-ESP32/components/picoruby-esp32/picoruby/" \
                            "mrbgems/picoruby-shell/shell_executables/wifi_connect.rb", __dir__)

  # The script runs as a method of this, with its constants from here.
  class Device
    attr_reader :tried, :fed

    # gateway is what WifiGateway.find gives. results are of the tries, in turn.
    def initialize(gateway, results)
      @results = results
      @tried = []
      @fed = 0
      device = self
      singleton_class.const_set(:WifiGateway, Module.new { define_singleton_method(:find) { gateway } })
      singleton_class.const_set(:Network, network)
      singleton_class.const_set(:Watchdog, Module.new do
        define_singleton_method(:enable) { |_ms| }
        define_singleton_method(:disable) {}
        define_singleton_method(:feed) { device.feed }
      end)
      singleton_class.const_set(:Machine, Module.new { define_singleton_method(:poll_signal) { device.signal } })
      singleton_class.const_set(:RUBY_PLATFORM, "ESP32")
    end

    # Ctrl-C ends the retries when there are no more results.
    def signal = @results.empty? ? :INT : nil
    def feed = @fed += 1

    def try(ssid, password, auth)
      @tried << [ssid, password, auth]
      result = @results.shift
      raise singleton_class::Network::ConnectTimeout if result == :timeout
      result
    end

    def run
      ARGV.clear
      instance_eval("lambda do\n#{File.read(SCRIPT)}\nend", SCRIPT, 0).call
    end

    private

    def require(name) = %w[env mbedtls network nui/wifi_gateway].include?(name) || super
    def load(_path) = nil
    def sleep(_seconds) = nil
    def sleep_ms(_ms) = nil

    def network
      device = self
      Module.new do
        const_set(:ConnectTimeout, Class.new(StandardError))
        wifi = const_set(:WiFi, Module.new do
          define_singleton_method(:initialized?) { false }
          define_singleton_method(:init) { |_country| true }
          define_singleton_method(:enable_sta_mode) {}
          define_singleton_method(:link_connected?) { true }
          define_singleton_method(:tcpip_link_status_name) { "up" }
          define_singleton_method(:connect_timeout) { |ssid, password, auth, _seconds| device.try(ssid, password, auth) }
        end)
        wifi.const_set(:Auth, Module.new { const_set(:OPEN, :open); const_set(:WPA2_AES_PSK, :wpa2) })
      end
    end
  end

  GATEWAY = ["nunui-gw-0102", "secret", :wpa2]
  HOME = ["home", nil, :open]

  def connect(*results, gateway: GATEWAY[0, 2], retries: false)
    skip "no #{SCRIPT}" unless File.exist?(SCRIPT)
    assert_includes File.read(SCRIPT), "nui/wifi_gateway", "the patches are old: run `rake update`"
    device = Device.new(gateway, results)
    Dir.mktmpdir do |dir|
      path = File.join(dir, "wifi.yml")
      File.write(path, YAML.dump("country_code" => "JP",
                                 "wifi" => { "ssid" => "home", "retry_if_failed" => retries, "watchdog" => true }))
      ENV["WIFI_CONFIG_PATH"] = path
      @out, = capture_io { device.run }
    end
    @fed = device.fed
    device.tried
  ensure
    ENV.delete("WIFI_CONFIG_PATH")
  end

  def test_the_gateway_goes_first
    assert_equal [GATEWAY], connect(true)
    assert_match(/IP address obtained/, @out)
    # Also before the try, as looking for the gateway takes its time.
    assert_equal 2, @fed
  end

  def test_without_a_gateway
    assert_equal [HOME], connect(true, gateway: nil)
    assert_equal [HOME], connect(false, gateway: nil)
    assert_match(/Abort/, @out)
    assert_equal [HOME, HOME, HOME], connect(false, :timeout, true, gateway: nil, retries: true)
  end

  def test_the_access_point_of_wifi_yml_after_the_gateway
    [false, true].each do |retries|
      [false, :timeout].each do |failure|
        assert_equal [GATEWAY, HOME], connect(failure, true, retries: retries)
        assert_match(/IP address obtained/, @out)
      end
    end
  end

  def test_neither_without_retries
    assert_equal [GATEWAY, HOME], connect(false, :timeout, true)
    assert_match(/Abort/, @out)
    refute_match(/Connected/, @out)
  end

  def test_neither_with_retries
    assert_equal [GATEWAY, HOME, GATEWAY, HOME], connect(false, false, false, false, retries: true)
    assert_match(/Interrupted/, @out)
  end
end
