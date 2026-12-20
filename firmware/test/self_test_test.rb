require_relative "test_helper"
require "json"
require "tmpdir"
require "nui/voice"

# Stand-ins for the gems and the parts that SelfTest asks.
class Imu
  WHO_AM_I = 0x1A
end

class I2C
  REGISTERS = { 0x00 => [0x50, 0x20].pack("C*"), 0x22 => [3900].pack("v"), 0x26 => [5000].pack("v") }

  def initialize(**) = nil

  def read(_addr, _n, reg) = REGISTERS.fetch(reg)
end

class WakeWord
  WORD = 0

  class << self
    attr_accessor :loaded, :stats

    def load(path, _slot = WORD) = (@loaded << path)
    def unload(_slot) = @loaded.pop
    def enabled=(_value); end
    def reset; end
    def take_stats = @stats
  end
end

module WiFiPower
  class << self
    attr_accessor :lost

    def lost? = @lost
    def reconnects = 0
    def awake = yield
  end
end

module Network
  module WiFi
    def self.initialized? = true
    def self.link_connected? = true
  end
end

module TLS
  def self.context(_config) = nil
end

class TCPSocket
  class << self
    attr_accessor :status_line, :requests
  end

  def initialize(host, port)
    self.class.requests << [host, port]
  end

  def write(data) = data
  def gets = self.class.status_line
  def close; end
end

module PicoRubyVM
  def self.memory_statistics = { allocator: :ESTALLOC, total: 1_048_576, used: 600_000, free: 448_576, max_free: 400_000 }
end

# Answers each line as the ATMC071 does: settings at once, and speech after
# speech_ms, while the speaker plays.
class SpeechUART < FakeUART
  def initialize(speech_ms)
    super("#V" => "Ver 1.0\n>", "#Q" => "E251\n>")
    @speech_ms = speech_ms
  end

  def write(data)
    return super if data.start_with?("#") || data == "\n"
    @written << data
    @ready_at = Machine.millis + @speech_ms
  end

  def speaking? = !@ready_at.nil?

  def bytes_available
    if @ready_at && Machine.millis >= @ready_at
      @pending << ">"
      @ready_at = nil
    end
    super
  end
end

# Gives samples that swing by quiet, or by loud while the speaker plays.
class FakeMic
  attr_accessor :quiet, :loud, :offset
  attr_reader :stopped

  def initialize(uart, quiet: 20, loud: 400)
    @uart = uart
    @quiet = quiet
    @loud = loud
    @offset = 0
  end

  def rate = 16000
  def clear; end
  def overflowed? = false
  def start = self
  def stop = (@stopped = true)

  def read(n)
    swing = @uart.speaking? ? @loud : @quiet
    Array.new(n / 2) { |i| @offset + (i.even? ? swing : -swing) }.pack("s<*")
  end
end

class PDMMic; end

class FakeImu
  attr_accessor :id

  def initialize
    @id = 0x1A
  end

  def who_am_i = @id
  def acceleration = [-253, -949, 80]
end

require "nui/self_test"

# The settings the device keeps in /etc, here in a temporary directory.
ETC = Dir.mktmpdir
File.write(File.join(ETC, "nui.json"), '{"host": "192.168.0.10", "port": 8787}')
File.write(File.join(ETC, "wifi.yml"), "wifi: {}\n")
SelfTest.send(:remove_const, :CONFIG_PATH)
SelfTest.send(:remove_const, :WIFI_CONFIG_PATH)
SelfTest::CONFIG_PATH = File.join(ETC, "nui.json")
SelfTest::WIFI_CONFIG_PATH = File.join(ETC, "wifi.yml")
Minitest.after_run { FileUtils.remove_entry(ETC) }

class SelfTestTest < Minitest::Test
  CONFIG = { "host" => "192.168.0.10", "port" => 8787, "wake_word" => "/etc/wake_word/nunui_kiite.json" }

  def setup
    @uart = SpeechUART.new(2000)
    Voice.instance_variable_set(:@uart, @uart)
    Voice.instance_variable_set(:@busy, false)
    @mic = FakeMic.new(@uart)
    @imu = FakeImu.new
    WakeWord.loaded = []
    WakeWord.stats = [33, 9000, 12000]
    WiFiPower.lost = false
    TCPSocket.status_line = "HTTP/1.1 200 OK\r\n"
    TCPSocket.requests = []
    @lines = []
  end

  def run_test(config = CONFIG, mic: @mic, imu: @imu)
    SelfTest.new(config, mic: mic, imu: imu, out: ->(line) { @lines << line }).run
  end

  def line(name)
    @lines.find { |l| l.split(" ")[2] == name }
  end

  def test_everything_passes_and_each_check_has_a_line
    assert_equal 0, run_test
    assert_equal "selftest: begin", @lines.first
    assert_match(/\Aselftest: done pass=15 fail=0 skip=0 in \d+ms\z/, @lines.last)
    %w[integer config i2c.pm1 i2c.imu imu.gravity atmc.version atmc.error mic.start mic.quiet
       wake.model atmc.speak mic.voice wifi server heap].each do |name|
      assert_match(/\Aselftest: PASS #{Regexp.escape(name)}/, line(name))
    end
    assert_equal "selftest: PASS i2c.pm1 id=0x50,0x20 vbat=3900mV usb=5000mV", line("i2c.pm1")
    assert_equal "selftest: PASS atmc.error E251 unknown command", line("atmc.error")
    assert_equal [["192.168.0.10", 8787]], TCPSocket.requests
    assert_equal "#{SelfTest::ALL_PASSED}\n", @uart.written.last
  end

  def test_says_when_something_failed
    @imu.id = 0x2A
    run_test
    assert_equal "#{SelfTest::SOME_FAILED}\n", @uart.written.last
  end

  def test_a_missing_wifi_config_fails
    File.rename(SelfTest::WIFI_CONFIG_PATH, "#{SelfTest::WIFI_CONFIG_PATH}.bak")
    assert_equal 1, run_test
    assert_match(/\Aselftest: FAIL config no .*wifi\.yml\z/, line("config"))
  ensure
    File.rename("#{SelfTest::WIFI_CONFIG_PATH}.bak", SelfTest::WIFI_CONFIG_PATH)
  end

  def test_a_stuck_data_line_fails_the_quiet_check
    @mic.quiet = 0
    @mic.loud = 0
    @mic.offset = -32768
    assert_equal 2, run_test
    assert_match(/\Aselftest: FAIL mic.quiet all samples are -32768/, line("mic.quiet"))
    assert_match(/\Aselftest: FAIL mic.voice quiet=0 voice=0/, line("mic.voice"))
  end

  def test_a_microphone_that_does_not_hear_the_speaker_fails
    @mic.loud = 25
    assert_equal 1, run_test
    assert_match(/\Aselftest: FAIL mic.voice quiet=20 voice=25 .*\(want 2x\)\z/, line("mic.voice"))
  end

  def test_an_atmc071_that_answers_at_once_did_not_speak
    @uart = SpeechUART.new(0)
    Voice.instance_variable_set(:@uart, @uart)
    run_test(mic: FakeMic.new(@uart))
    assert_match(/\Aselftest: FAIL atmc.speak answered in \d+ms/, line("atmc.speak"))
  end

  def test_a_slow_model_fails
    WakeWord.stats = [33, 25_000, 31_000]
    assert_equal 1, run_test
    assert_match(/\Aselftest: FAIL wake.model .*max=31000us .*\(want under 30000us\)/, line("wake.model"))
    # Loaded only for the check, as there was no Wake.
    assert_empty WakeWord.loaded
  end

  def test_without_the_settings_the_checks_skip
    assert_equal 0, run_test({})
    assert_match(/\Aselftest: SKIP wake.model no "wake_word"/, line("wake.model"))
    assert_match(/\Aselftest: SKIP server no "host"/, line("server"))
  end

  def test_a_wrong_who_am_i_and_lost_wifi_fail
    @imu.id = 0x2A
    WiFiPower.lost = true
    assert_equal 2, run_test
    assert_equal "selftest: FAIL i2c.imu who_am_i=0x2a (want 0x1a)", line("i2c.imu")
    assert_match(/\Aselftest: FAIL wifi lost/, line("wifi"))
  end

  def test_a_server_error_fails
    TCPSocket.status_line = "HTTP/1.1 502 Bad Gateway\r\n"
    assert_equal 1, run_test
    assert_match(/\Aselftest: FAIL server status 502/, line("server"))
  end

  def test_its_own_microphone_is_stopped
    mic = FakeMic.new(@uart)
    PDMMic.define_singleton_method(:new) { |**| mic }
    assert_equal 0, run_test(mic: nil)
    assert_equal "selftest: PASS mic.start started", line("mic.start")
    assert mic.stopped
  end
end
