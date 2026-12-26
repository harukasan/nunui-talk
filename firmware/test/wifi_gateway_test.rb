require_relative "test_helper"
require "json"
require "tmpdir"
require "nui/wifi_gateway"

class WifiGatewayTest < Minitest::Test
  KEY = "0123456789abcdef" * 4

  # ESPNow's part that the gateway needs. In a module of its own, as other
  # tests have their own ESPNow.
  module FakeESPNow
    class << self
      attr_accessor :asked, :found

      def find_gateway(key)
        @asked << key
        raise ArgumentError, "a gateway_key is 64 hex digits" unless key.size == 64
        @found
      end
    end
  end
  WifiGateway.const_set(:ESPNow, FakeESPNow)

  def setup
    FakeESPNow.asked = []
    FakeESPNow.found = ["nunui-gw-0102", "secret"]
    @dir = Dir.mktmpdir
    WifiGateway.send(:remove_const, :CONFIG_PATH)
    WifiGateway.const_set(:CONFIG_PATH, File.join(@dir, "nui.json"))
  end

  def teardown = FileUtils.rm_rf(@dir)

  def find(config)
    File.write(WifiGateway::CONFIG_PATH, config) if config
    result = nil
    out, = capture_io { result = WifiGateway.find }
    [result, out]
  end

  def test_nothing_happens_without_a_key
    [nil, "{}", "[]"].each { |config| assert_equal [nil, ""], find(config) }
    assert_empty FakeESPNow.asked
  end

  def test_the_gateway_is_found
    result, out = find(JSON.generate("gateway_key" => KEY))
    assert_equal ["nunui-gw-0102", "secret"], result
    assert_equal [KEY], FakeESPNow.asked
    assert_match(/found nunui-gw-0102/, out)
    refute_match(/secret|#{KEY}/, out)
  end

  def test_no_gateway
    FakeESPNow.found = nil
    assert_nil find(JSON.generate("gateway_key" => KEY))[0]
  end

  def test_bad_settings_do_not_stop_the_boot
    ["{", JSON.generate("gateway_key" => "abc"), JSON.generate("gateway_key" => 1)].each do |config|
      result, out = find(config)
      assert_nil result
      assert_match(/cannot look for the gateway/, out)
    end
  end
end
