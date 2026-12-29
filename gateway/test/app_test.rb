# Runs the Ruby part of the AtomS3U's firmware on CRuby, with the hardware stubbed out.
require "minitest/autorun"
require "base64"
require "json"
require "tmpdir"

module Gateway
  class << self
    attr_accessor :lines, :restarted, :started, :found, :events, :password, :stations, :failures, :relay, :voice

    def status = { "version" => "1", "mac" => "02:00:00:00:00:01", "relay" => relay, "stations" => stations }
    def scan = found
    def espnow_key = "e" * 32
    def next_event = events.shift
    def start(key, channel)
      raise ArgumentError, "bad key" unless key.size == 64
      return false if failures > 0 && self.failures -= 1
      @started << [key, channel]
      true
    end
    def write_line(line) = lines << line
    def restart = @restarted = :app
    def take_voice(on) = @voice = on
    def bootloader = @restarted = :bootloader
  end
end

module Machine
  class << self
    attr_accessor :signal
    def poll_signal = @signal.tap { @signal = nil }
  end
end

module PicoRubyVM
  def self.memory_statistics = { free: 1000 }
end

module ESPNow
  class Error < StandardError; end
  BROADCAST = "ff:ff:ff:ff:ff:ff"

  class << self
    attr_accessor :peers, :sent, :messages, :own_messages

    def add_peer(mac, key: false)
      raise ArgumentError if key.nil?
      raise Error, "full" if peers.size >= 2 && !peers.key?(mac)
      peers[mac] = key
    end

    def del_peer(mac) = !peers.delete(mac).nil?

    def send(mac, data)
      raise Error, "#{mac} is not a peer" unless mac == BROADCAST || peers.key?(mac)
      sent << [mac, data]
      data != "lost"
    end

    def recv = messages.shift
    def recv_own = own_messages.shift

    def close
      peers.clear
      messages.clear
    end
  end
end

Dir[File.expand_path("../mrbgems/picoruby-nunui-gateway/mrblib/*.rb", __dir__)].sort.each { |file| require file }

class AppTest < Minitest::Test
  # Gives each piece once from read_nonblock, then nil, as the serial port does.
  class FakeIO
    attr_reader :pieces

    def initialize(pieces) = @pieces = pieces
    def raw! = @raw = true
    def read_nonblock(_max) = @raw ? @pieces.shift : raise("not raw")

    private

    def _restore_termios = @raw = false
  end

  KEY = "0123456789abcdef" * 4

  def setup
    Gateway.started = []
    Gateway.found = []
    Gateway.events = []
    Gateway.stations = []
    ESPNow.peers = {}
    ESPNow.sent = []
    ESPNow.messages = []
    ESPNow.own_messages = []
    Gateway.voice = nil
    Gateway.failures = 0
    Gateway.relay = "ready"
    @dir = Dir.mktmpdir
    Gateway.lines = []
    Gateway.restarted = nil
    @io = FakeIO.new([])
    @console = GatewayConsole.new(@io)
    @commands = commands
  end

  def teardown = FileUtils.rm_rf(@dir)

  # As after a start of the AtomS3U: the settings are read again.
  def commands = GatewayCommands.new(GatewaySettings.new(File.join(@dir, "gateway.json")))

  def hear(*pieces)
    @io.pieces.concat(pieces.map(&:dup))
    requests = []
    while (request = @console.next_request)
      requests << request
    end
    requests
  end

  def test_requests_are_cut_from_what_comes
    assert_equal [{ "id" => 1 }, { "id" => 2 }], hear("ls\r\n@gw {\"id\"", ":1}\n@gw {bad\n@gw 5\n", "@gw {\"id\":2}\r\n@gw {\"id\":3")
    assert_equal [{ "id" => 3 }], hear("}\n")
  end

  def test_a_line_without_an_end_is_dropped
    # Ruby has some 30KB left on the AtomS3U: not all of it may be in memory at once.
    assert_empty hear(*(["x" * 256] * 1000))
    assert_operator @io.pieces.size, :>, 980
    @console.next_request until @io.pieces.empty?
    assert_equal [{ "id" => 1 }], hear("\n@gw {\"id\":1}\n")
  end

  def test_many_requests_at_once
    ids = (1..500).to_a
    lines = ids.map { |id| "@gw {\"id\":#{id}}\n" }.join
    assert_equal ids, hear(*lines.scan(/.{1,256}/m)).map { |request| request["id"] }
  end

  def test_ctrl_c
    refute @console.interrupted?
    hear("ab\x03")
    assert @console.interrupted?
    other = GatewayConsole.new(@io)
    Machine.signal = :INT
    assert other.interrupted?
    assert other.interrupted?
  end

  def test_messages_have_the_mark
    @console.send(@commands.ready)
    assert_equal "\x1e@gw ", Gateway.lines[0][0, 5]
    assert_equal({ "version" => "1", "mac" => "02:00:00:00:00:01", "relay" => "ready", "stations" => [], "ruby_free_heap" => 1000, "ok" => true, "event" => "ready" }, JSON.parse(Gateway.lines[0][5..]))
  end

  def test_hello
    assert_equal({ "version" => "1", "mac" => "02:00:00:00:00:01", "relay" => "ready", "stations" => [], "ruby_free_heap" => 1000, "ok" => true, "re" => 4 }, @commands.answer({ "id" => 4, "cmd" => "hello" }))
  end

  def test_the_answer_goes_out_before_the_restart
    assert_equal({ "ok" => true, "re" => 5 }, @commands.answer({ "id" => 5, "cmd" => "bootloader" }))
    assert_nil Gateway.restarted
    @commands.run_restart
    assert_equal :bootloader, Gateway.restarted
  end

  def test_errors_are_answered
    assert_equal({ "ok" => false, "error" => "unknown command", "re" => 6 }, @commands.answer({ "id" => 6, "cmd" => "x" }))
  end

  def test_nothing_starts_without_a_key
    refute @commands.start
    assert_empty Gateway.started
    ESPNow.messages = [["02:00:00:00:00:03", "x", false, -40]]
    assert_nil @commands.next_event
  end

  def test_the_settings_are_kept
    assert_equal({ "ok" => true, "changed" => true, "re" => 1 }, configure(KEY, 3))
    assert_equal({ "ok" => true, "changed" => false, "re" => 1 }, configure(KEY, 3))
    assert_equal [[KEY, 3]], Gateway.started
    commands.start
    assert_equal [[KEY, 3], [KEY, 3]], Gateway.started
  end

  def test_a_bad_key_is_answered
    # Also when it is sent again, and is no news.
    2.times do
      reply = configure("abc", 0)
      refute reply["ok"]
      assert reply["error"]
    end
  end

  def test_settings_that_did_not_start_are_tried_again
    Gateway.failures = 1
    refute configure(KEY, 3)["ok"]
    assert_equal({ "ok" => true, "changed" => true, "re" => 1 }, configure(KEY, 3))
    assert_equal({ "ok" => true, "changed" => false, "re" => 1 }, configure(KEY, 3))
    assert_equal [[KEY, 3]], Gateway.started
  end

  def test_settings_that_the_access_point_did_not_take_are_tried_again
    assert configure(KEY, 3)["changed"]
    # Known only after the answer.
    Gateway.relay = "failed"
    assert_equal({ "ok" => true, "changed" => true, "re" => 1 }, configure(KEY, 3))
    Gateway.relay = "down"
    assert_equal({ "ok" => true, "changed" => false, "re" => 1 }, configure(KEY, 3))
    assert_equal [[KEY, 3], [KEY, 3]], Gateway.started
  end

  def test_unreadable_settings_are_as_none
    File.write(File.join(@dir, "gateway.json"), "{")
    capture_io { refute commands.start }
  end

  def test_the_quietest_channel_is_chosen
    { [] => 1, nil => 1, [[1, -50], [6, -90]] => 11, [[1, -50], [11, -40], [6, -70]] => 6,
      # One on 3 is heard on 1 and on 6.
      [[3, -50], [11, -80]] => 11, [[8, -40]] => 1 }.each do |found, channel|
      Gateway.found = found
      other = File.join(@dir, "#{channel}#{found.inspect.hash}.json")
      GatewayCommands.new(GatewaySettings.new(other)).answer({ "cmd" => "configure", "key" => KEY })
      assert_equal channel, Gateway.started.last[1], found.inspect
    end
  end

  def test_events
    Gateway.events = [["relay", true], ["station", false, "02:00:00:00:00:02"]]
    assert_equal({ "event" => "relay", "state" => "ready" }, @commands.next_event)
    assert_equal({ "event" => "station", "joined" => false, "mac" => "02:00:00:00:00:02" }, @commands.next_event)
    assert_nil @commands.next_event
  end

  def test_stations_become_peers
    # This one joined before the app started.
    Gateway.stations = ["02:00:00:00:00:09"]
    configure(KEY, 3)
    assert_equal({ "02:00:00:00:00:09" => "e" * 32 }, ESPNow.peers)
    Gateway.events = [["station", true, "02:00:00:00:00:02"]]
    Gateway.stations = ["02:00:00:00:00:09", "02:00:00:00:00:02"]
    @commands.next_event
    assert_equal({ "02:00:00:00:00:02" => "e" * 32 }, ESPNow.peers.slice("02:00:00:00:00:02"))
    Gateway.events = [["station", false, "02:00:00:00:00:02"]]
    Gateway.stations = ["02:00:00:00:00:09"]
    @commands.next_event
    refute ESPNow.peers.key?("02:00:00:00:00:02")
  end

  def test_an_old_event_leaves_a_station_that_is_back
    Gateway.stations = ["02:00:00:00:00:09"]
    configure(KEY, 3)
    Gateway.events = [["station", false, "02:00:00:00:00:09"]]
    assert_equal({ "event" => "station", "joined" => false, "mac" => "02:00:00:00:00:09" }, @commands.next_event)
    assert ESPNow.peers.key?("02:00:00:00:00:09")
  end

  def test_an_old_event_adds_no_station_that_has_left
    Gateway.events = [["station", true, "02:00:00:00:00:02"]]
    assert_equal({ "event" => "station", "joined" => true, "mac" => "02:00:00:00:00:02" }, @commands.next_event)
    assert_empty ESPNow.peers
  end

  def test_the_next_app_forgets_stations_that_left_without_an_event
    Gateway.stations = ["02:00:00:00:00:02", "02:00:00:00:00:03"]
    configure(KEY, 3)
    Gateway.stations = ["02:00:00:00:00:04"]
    commands.start
    assert_equal ["02:00:00:00:00:04"], ESPNow.peers.keys
  end

  def test_a_station_too_many_is_still_told
    ESPNow.peers = { "a" => false, "b" => false }
    Gateway.stations = ["02:00:00:00:00:02"]
    Gateway.events = [["station", true, "02:00:00:00:00:02"]]
    capture_io { assert_equal "station", @commands.next_event["event"] }
  end

  # Keeps what was written to the LED.
  class FakeRMT
    attr_reader :written

    def write(*bytes) = (@written ||= []) << bytes
  end

  def test_the_light_tells_the_state
    { [nil, "down", []] => "no key", [KEY, "down", []] => "down", [KEY, "failed", []] => "failed",
      [KEY, "ready", []] => "ready", [KEY, "ready", ["02:00:00:00:00:02"]] => "connected" }.each do |(key, relay, stations), state|
      assert_equal state, GatewayLight.state_of({ "relay" => relay, "stations" => stations }, key)
      assert GatewayLight::COLORS.key?(state)
    end
  end

  def test_the_light_is_written_once_for_a_state
    rmt = FakeRMT.new
    light = GatewayLight.new(rmt)
    %w[down down connected off].each { |state| light.show(state) }
    # Green, red, blue.
    assert_equal [[4, 10, 0], [8, 0, 0], [0, 0, 0]], rmt.written
  end

  def test_messages
    assert_equal({ "ok" => true, "re" => 1 },
                 @commands.answer({ "id" => 1, "cmd" => "add_peer", "mac" => "02:00:00:00:00:03" }))
    send = { "id" => 2, "cmd" => "send", "to" => "02:00:00:00:00:03", "data" => ["\xff\0hi".b].pack("m0") }
    assert_equal({ "ok" => true, "re" => 2 }, @commands.answer(send))
    assert_equal [["02:00:00:00:00:03", "\xff\0hi".b]], ESPNow.sent
    refute @commands.answer(send.merge("data" => ["lost"].pack("m0")))["ok"]
    assert_match(/not a peer/, @commands.answer(send.merge("to" => "02:00:00:00:00:09"))["error"])
    assert @commands.answer({ "id" => 3, "cmd" => "del_peer", "mac" => "02:00:00:00:00:03" })["ok"]

    configure(KEY, 3)
    ESPNow.messages = [["02:00:00:00:00:03", "\xff\0".b, true, -40]]
    assert_equal({ "event" => "recv", "from" => "02:00:00:00:00:03", "data" => "/wA=", "secure" => true, "rssi" => -40 },
                 @commands.next_event)
    assert_nil @commands.next_event
  end

  def test_the_voice_goes_to_the_computer_when_it_wants_it
    nui = "02:00:00:00:00:02"
    configure(KEY, 3)
    ESPNow.own_messages = [[nui, "nunui-voice 1 a", true]]
    assert_nil @commands.next_event
    assert_empty ESPNow.own_messages, "what nobody wants must not stay in memory"

    # This one is too old by now.
    ESPNow.own_messages = [[nui, "nunui-voice 2 a", true]]
    assert_equal({ "ok" => true, "re" => 1 }, @commands.answer({ "id" => 1, "cmd" => "voice", "on" => true }))
    assert_equal true, Gateway.voice
    assert_nil @commands.next_event
    # Without the key, anybody could speak.
    ESPNow.own_messages = [[nui, "nunui-voice 3 a", false], [nui, "nunui-voice 4 あ。", true]]
    ESPNow.messages = [[nui, "hi", true, -40]]
    assert_equal({ "event" => "nunui", "from" => nui, "data" => ["nunui-voice 4 あ。"].pack("m0") }, @commands.next_event)
    assert_equal "recv", @commands.next_event["event"]
    # Asked again, as when the computer has connected again: nothing is lost.
    ESPNow.own_messages = [[nui, "nunui-voice 5 a", true]]
    @commands.answer({ "id" => 1, "cmd" => "voice", "on" => true })
    assert_equal "nunui", @commands.next_event["event"]

    @commands.answer({ "id" => 1, "cmd" => "voice", "on" => false })
    assert_equal false, Gateway.voice
    ESPNow.own_messages = [[nui, "nunui-voice 6 a", true]]
    assert_nil @commands.next_event
  end

  private

  def configure(key, channel)
    @commands.answer({ "id" => 1, "cmd" => "configure", "key" => key, "channel" => channel })
  end
end
