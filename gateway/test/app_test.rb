# Runs the Ruby part of the AtomS3U's firmware on CRuby, with the hardware stubbed out.
require "minitest/autorun"
require "json"
require "tmpdir"

module Gateway
  class << self
    attr_accessor :lines, :restarted, :started, :found, :events, :password, :failures, :relay

    def status = { "version" => "1", "mac" => "02:00:00:00:00:01", "relay" => relay }
    def scan = found
    def next_event = events.shift
    def start(key, channel)
      raise ArgumentError, "bad key" unless key.size == 64
      return false if failures > 0 && self.failures -= 1
      @started << [key, channel]
      true
    end
    def write_line(line) = lines << line
    def restart = @restarted = :app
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
    assert_equal({ "version" => "1", "mac" => "02:00:00:00:00:01", "relay" => "ready", "ruby_free_heap" => 1000, "ok" => true, "event" => "ready" }, JSON.parse(Gateway.lines[0][5..]))
  end

  def test_hello
    assert_equal({ "version" => "1", "mac" => "02:00:00:00:00:01", "relay" => "ready", "ruby_free_heap" => 1000, "ok" => true, "re" => 4 }, @commands.answer({ "id" => 4, "cmd" => "hello" }))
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

  private

  def configure(key, channel)
    @commands.answer({ "id" => 1, "cmd" => "configure", "key" => key, "channel" => channel })
  end
end
