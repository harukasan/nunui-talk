require_relative "test_helper"
require "json"
require "tmpdir"
require "minitest/mock"
require "nui/voice"

# Stand-ins for the gems and the parts that SelfTest asks.
class Imu
end

class MMA8451Q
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
  class << self
    attr_accessor :contexts

    def context(_config)
      @contexts += 1
      nil
    end

    def open(host, port, context) = SSLSocket.open(host, port, context)
  end
end

class SSLSocket
  class << self
    attr_accessor :opened
  end

  def self.open(host, port, context)
    @opened << [host, port, context]
    new
  end

  def write(data) = data
  def gets = TCPSocket.status_line
  def close; end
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

# Answers ping as the server does, on each connection the self-test opens.
require_relative "fake_rpc_socket"
module LiveSocket
  class << self
    attr_accessor :opened, :silent, :closes_first
  end

  def self.open(host, port, path, context)
    @opened << [host, port, path, context]
    socket = FakeRpcSocket.new
    socket.server = ->(frame) { @silent ? [] : [{ "id" => frame["id"] }] }
    # The server closes the first connection after its first reply.
    if @closes_first && @opened.size == 1
      socket.define_singleton_method(:poll_frame) do
        frame = super()
        self.broken = true if frame
        frame
      end
    end
    socket
  end
end

class Littlefs
  def sector_count = { total: 256, free: 200 }
end

module VFS
  VOLUMES = [{ driver: Littlefs.new, mountpoint: "/" }]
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
  attr_accessor :quiet, :loud, :offset, :dead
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
    return "" if @dead
    # The samples take their time to come: 32 bytes a millisecond at 16kHz.
    Machine.millis += n / 32
    swing = @uart.speaking? ? @loud : @quiet
    Array.new(n / 2) { |i| @offset + (i.even? ? swing : -swing) }.pack("s<*")
  end
end

class PDMMic; end

# Counts what the nui's Wake is asked.
class FakeWake
  attr_reader :pauses

  def initialize
    @pauses = 0
  end

  def paused
    @pauses += 1
    yield
  end
end

class FakeImu
  attr_accessor :id

  def initialize
    @id = 0x1A
  end

  def who_am_i = @id
  def acceleration = [-253, -949, 80]
end

module ESPNow
  Peer = Struct.new(:hears) do
    def send(_data) = hears
  end

  class << self
    attr_accessor :gateway, :closed

    def close = @closed = true
  end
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
  CONFIG = { "host" => "192.168.0.10", "port" => 8787, "wake_word" => "/etc/wake_word/nunui_kiite.json",
             "rpc_path" => "/v1/rpc" }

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
    SSLSocket.opened = []
    LiveSocket.opened = []
    LiveSocket.silent = false
    LiveSocket.closes_first = false
    TLS.contexts = 0
    @lines = []
  end

  def run_test(config = CONFIG, mic: @mic, imu: @imu, **parts)
    SelfTest.new(config, mic: mic, imu: imu, out: ->(line) { @lines << line }, **parts).run
  end

  def line(name)
    @lines.find { |l| l.split(" ")[2] == name }
  end

  def test_everything_passes_and_each_check_has_a_line
    assert_equal 0, run_test
    assert_equal "selftest: begin", @lines.first
    assert_match(/\Aselftest: done pass=17 fail=0 skip=1 in \d+ms\z/, @lines.last)
    %w[integer config storage i2c.pm1 i2c.imu imu.gravity atmc.version atmc.error mic.start mic.quiet
       wake.model atmc.speak mic.voice wifi server rpc heap].each do |name|
      assert_match(/\Aselftest: PASS #{Regexp.escape(name)}/, line(name))
    end
    assert_equal "selftest: PASS i2c.pm1 id=0x50,0x20 vbat=3900mV usb=5000mV", line("i2c.pm1")
    assert_equal "selftest: PASS atmc.error E251 unknown command", line("atmc.error")
    assert_equal [["192.168.0.10", 8787]], TCPSocket.requests
    assert_equal "selftest: PASS storage free=819200 total=1048576 bytes", line("storage")
    assert_match(/\Aselftest: PASS rpc ping in \d+ms with the connection, \d+ms after\z/, line("rpc"))
    assert_equal [["192.168.0.10", 8787, "/v1/rpc?v=1", nil]], LiveSocket.opened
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
    assert_match(/\Aselftest: FAIL atmc.speak answered within \d+ms/, line("atmc.speak"))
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
    assert_match(/\Aselftest: SKIP rpc no "rpc_path"/, line("rpc"))
  end

  def test_no_pong_fails_the_rpc_check
    LiveSocket.silent = true
    assert_equal 1, run_test
    assert_match(/\Aselftest: FAIL rpc no reply in \d+ms \(Rpc::Timeout\)\z/, line("rpc"))
  end

  def test_a_ping_over_a_new_connection_fails_the_rpc_check
    LiveSocket.closes_first = true
    assert_equal 1, run_test
    assert_equal "selftest: FAIL rpc the connection was not reused (opened again)", line("rpc")
    assert_equal 2, LiveSocket.opened.size
  end

  def test_a_wrong_who_am_i_and_lost_wifi_fail
    @imu.id = 0x2A
    WiFiPower.lost = true
    assert_equal 2, run_test
    assert_equal "selftest: FAIL i2c.imu who_am_i=0x2a (want 0x1a)", line("i2c.imu")
    assert_match(/\Aselftest: FAIL wifi lost/, line("wifi"))
  end

  def test_the_gateway
    config = CONFIG.merge("gateway_key" => "0" * 64)
    run_test
    assert_match(/\Aselftest: SKIP gateway no "gateway_key"/, line("gateway"))
    [[nil, /SKIP gateway connected through the network in wifi.yml\z/],
     [ESPNow::Peer.new(true), /PASS gateway connected through it/],
     [ESPNow::Peer.new(false), /FAIL gateway no answer over ESP-NOW/]].each do |peer, expected|
      ESPNow.gateway = peer
      ESPNow.closed = false
      @lines = []
      run_test(config)
      assert_match(expected, line("gateway"))
      assert ESPNow.closed
    end
  end

  def test_the_gateway_leaves_esp_now_to_the_code_that_runs
    ESPNow.gateway = ESPNow::Peer.new(true)
    ESPNow.closed = false
    runner = Module.new { def self.running? = true }
    # Other tests may have the real one.
    real = Object.const_defined?(:Runner) ? Object.send(:remove_const, :Runner) : nil
    Object.const_set(:Runner, runner)
    begin
      run_test(CONFIG.merge("gateway_key" => "0" * 64))
    ensure
      Object.send(:remove_const, :Runner)
      Object.const_set(:Runner, real) if real
    end
    assert_match(/PASS gateway/, line("gateway"))
    refute ESPNow.closed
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

class SelfTestTest
  def test_a_microphone_that_sends_nothing_fails_instead_of_hanging
    @mic.dead = true
    run_test
    assert_match(/\Aselftest: FAIL mic.quiet 0 of 16000 bytes from the microphone in 2000ms\z/, line("mic.quiet"))
    assert_match(/\Aselftest: FAIL atmc.speak 0 of 16000 bytes/, line("atmc.speak"))
    assert_match(/\Aselftest: SKIP mic.voice/, line("mic.voice"))
    assert_match(/\Aselftest: done pass=\d+ fail=2 skip=2 /, @lines.last)
  end

  def test_an_answer_that_comes_before_the_listening_ends_fails
    @uart = SpeechUART.new(600)
    Voice.instance_variable_set(:@uart, @uart)
    run_test(mic: FakeMic.new(@uart))
    assert_match(/\Aselftest: FAIL atmc.speak answered within \d+ms, before the recording ended\z/, line("atmc.speak"))
  end

  def test_the_nuis_own_parts_are_left_running
    wake = FakeWake.new
    assert_equal 0, run_test(wake: wake)
    refute @mic.stopped
    # The nui's model was used as it is, and not loaded or unloaded here.
    assert_empty WakeWord.loaded
    # The long vowel and the result.
    assert_equal 2, wake.pauses
  end

  def test_the_nuis_tls_context_is_used
    context = Object.new
    assert_equal 0, run_test(ssl_context: context)
    assert_equal [["192.168.0.10", 8787, context]], SSLSocket.opened
    assert_equal 0, TLS.contexts
  end

  def test_no_answer_from_the_server_fails
    TCPSocket.status_line = nil
    assert_equal 1, run_test
    assert_match(/\Aselftest: FAIL server no answer in \d+ms\z/, line("server"))
  end

  def test_an_error_that_is_not_a_standard_error_fails_one_check
    @imu.define_singleton_method(:who_am_i) { raise NotImplementedError, "no I2C" }
    assert_equal 1, run_test
    assert_equal "selftest: FAIL i2c.imu no I2C (NotImplementedError)", line("i2c.imu")
    assert_match(/\Aselftest: done pass=16 fail=1 skip=1 /, @lines.last)
  end

  def test_a_microphone_that_cannot_start_skips_what_needs_it
    PDMMic.define_singleton_method(:new) { |**| raise "no I2S" }
    assert_equal 1, run_test(mic: nil)
    assert_equal "selftest: FAIL mic.start no I2S", line("mic.start")
    %w[mic.quiet wake.model mic.voice].each do |name|
      assert_match(/\Aselftest: SKIP #{Regexp.escape(name)} /, line(name))
    end
    assert_match(/\Aselftest: done pass=13 fail=1 skip=4 /, @lines.last)
  end

  def test_serve_runs_only_selftest
    out = []
    refute SelfTest.serve("help", CONFIG, out: ->(l) { out << l }, mic: @mic, imu: @imu)
    assert_equal ['nui: unknown command "help" (try selftest)'], out
    assert SelfTest.serve("selftest", CONFIG, out: ->(l) { out << l }, mic: @mic, imu: @imu)
    assert_match(/\Aselftest: done pass=17 fail=0 /, out.last)
  end

  def test_serve_reports_a_run_that_broke
    out = []
    SelfTest.stub(:new, ->(*, **) { raise NotImplementedError, "broken" }) do
      assert SelfTest.serve("selftest", CONFIG, out: ->(l) { out << l })
    end
    assert_equal ["selftest: done error broken (NotImplementedError)"], out
  end

  def test_without_a_microphone_a_quick_answer_fails
    @uart = SpeechUART.new(100)
    Voice.instance_variable_set(:@uart, @uart)
    PDMMic.define_singleton_method(:new) { |**| raise "no I2S" }
    run_test(mic: nil)
    assert_match(/\Aselftest: FAIL atmc.speak answered in 1\d\dms \(want 500ms or more\)\z/, line("atmc.speak"))
  end

  def test_muted_it_makes_no_sound_and_skips_what_needs_it
    Voice.mute = true
    relayed = []
    Voice.relay = ->(line) { relayed << line }
    assert_equal 0, capture_io { @failed = run_test } && @failed
    assert_equal "selftest: SKIP atmc.speak #{SelfTest::MUTED}", line("atmc.speak")
    assert_equal "selftest: SKIP mic.voice #{SelfTest::MUTED}", line("mic.voice")
    assert_match(/\Aselftest: done pass=15 fail=0 skip=3 /, @lines.last)
    assert_equal ["#V\n", "#Q\n"], @uart.written
    # The result still goes to the relay board, which has its own "mute".
    assert_equal SelfTest::ALL_PASSED, relayed.last
  ensure
    Voice.relay = nil
    Voice.mute = false
  end
end
