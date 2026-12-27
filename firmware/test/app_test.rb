require_relative "test_helper"
require_relative "fake_espnow"
require "json"

# Loads app/home/app.rb for the methods of Nui, with what it requires stubbed
# out. Without /etc/nui.json and with the nui upside down, the end of the file
# starts nothing.
%w[network nui/voice nui/voice_relay nui/relay_board nui/stream_post nui/tls nui/imu nui/lightstick
   nui/touch_pad nui/runner nui/live_socket nui/link nui/channel nui/wake nui/console
   nui/self_test].each { |feature| $LOADED_FEATURES << "#{feature}.rb" }

module Voice
  class Error < StandardError; end
  TIMEOUT_MS = 10_000

  class << self
    attr_accessor :said, :unreadable, :chimes, :stops, :speaking_ms

    def reset; end
    def volume=(_value); end
    def chime(_number); end
    def start(kana)
      @said << kana
      @until = Machine.millis + speaking_ms
    end

    def start_chime(_number)
      @chimes += 1
      @until = Machine.millis + speaking_ms
    end

    def speaking? = Machine.millis < (@until || 0)
    def wait(_ms) = (raise Error, "E105 unknown kana" if @unreadable && @said.last&.include?(@unreadable))

    def stop
      @stops += 1
      @until = 0
    end
  end
end
Voice.said = []
Voice.chimes = Voice.stops = Voice.speaking_ms = 0

# What the app uses of nui/runner, which nui/device requires.
module Runner
  class << self
    attr_accessor :polls, :started

    def running? = false
    def poll = (@polls += 1) && nil
    def stop; end
    def code = "code"
    def code_task?(_task) = false
    def start(code, _seconds) = (@started << code) && nil
  end
end
Runner.polls = 0
Runner.started = []

require "nui/device"

module WiFiPower
  class << self
    attr_accessor :lost, :reconnects

    def lost? = @lost
    def awake = yield
  end
end

class Imu
  def acceleration = [0, 0, -1000]
  def upside_down? = true
end

begin
  stdout = $stdout
  $stdout = StringIO.new
  load File.expand_path("../app/home/app.rb", __dir__)
ensure
  $stdout = stdout
end

# The microphone gives a chunk on each read, and never runs out.
class AppFakeMic
  def rate = 16000
  def read(bytes) = "\0" * bytes
  def clear; end
  def overflowed? = false
end

class AppFakeImu
  attr_accessor :tap_threshold_mg

  # The times of the taps in Machine.millis.
  def taps = @taps ||= []
  def tapped? = !taps.empty? && taps[0] <= Machine.millis && !taps.shift.nil?
  def clear_taps = taps.reject! { |at| at <= Machine.millis }
end

# A channel that sends what the test gives to poll, once the nui has sent
# `after` chunks of audio, and keeps what the nui did with it.
class FakeChannel
  attr_reader :calls

  def initialize(after, messages, failing: false)
    @after = after
    @messages = messages
    @failing = failing
    @calls = []
    @chunks = 0
  end

  def start_talk(rate, stopped) = start([:start_talk, rate, stopped])
  def start_hear(rate, request) = start([:start_hear, rate, request.dup])

  def audio(_pcm)
    @chunks += 1
    @calls << :audio
  end

  def end_audio(why) = @calls << [:end_audio, why]
  def poll = @chunks >= @after ? @messages.shift : nil
  def finish(hushed: false) = @calls << [:finish, hushed]

  private

  def start(call)
    raise "could not connect" if @failing
    @calls << call
  end
end

class NuiTest < Minitest::Test
  def setup
    Machine.millis = 0
    Voice.said = []
    Voice.unreadable = nil
    Voice.chimes = Voice.stops = Voice.speaking_ms = 0
    Runner.polls = 0
    Runner.started = []
    Timer.cancel
    WiFiPower.lost = false
    @nui = Nui.allocate
    @nui.instance_variable_set(:@mic, AppFakeMic.new)
    @nui.instance_variable_set(:@imu, AppFakeImu.new)
    @nui.instance_variable_set(:@said, [])
    @nui.instance_variable_set(:@hushed, false)
    @nui.send(:discard_recorded)
  end

  def teardown
    ESPNow.reset
  end

  # The nui says READY, and ends at the first turn of the loop.
  def start_nui
    @nui.define_singleton_method(:interrupted?) { true }
    capture_io { @nui.run }
    Voice.said
  end

  def test_ready_tells_when_it_is_connected_through_the_gateway
    assert_equal ["じゅんび/できたよ。あたまを/ぽんって/してね。"], start_nui
    Voice.said = []
    ESPNow.on_gateway = true
    assert_equal ["げーとうぇいに/つながったよ。あたまを/ぽんって/してね。"], start_nui
  end

  # Loses the Wi-Fi, and has it back.
  def reconnect
    WiFiPower.lost = true
    WiFiPower.reconnects = 0
    @nui.instance_variable_set(:@online, true)
    @nui.instance_variable_set(:@reconnects, 0)
    capture_io do
      @nui.tend_wifi
      WiFiPower.lost = false
      WiFiPower.reconnects = 1
      @nui.tend_wifi
      @nui.tend_wifi
    end
    Voice.said
  end

  def test_says_what_it_is_connected_to_again
    assert_equal ["わいふぁいに/つながったよ。"], reconnect
    Voice.said = []
    ESPNow.on_gateway = true
    assert_equal ["げーとうぇいに/つながったよ。"], reconnect
  end

  def channel(ch)
    @nui.define_singleton_method(:open_channel) { ch }
    ch
  end

  def audio_count(ch) = ch.calls.count(:audio)

  def test_talk_stops_sending_at_cancel_and_waits_for_the_reply
    reply = { "transcript" => "かぞえて", "speech" => "いち。", "code" => nil }
    ch = channel(FakeChannel.new(3, [{ "cancel" => true }, { "heard" => true, "turn" => "t1" }, reply]))
    assert_equal reply.merge("said" => false), @nui.send(:talk_live)
    # Polled before each chunk: the cancel came before the fourth.
    assert_equal 3, audio_count(ch)
    refute ch.calls.any? { |c| c.is_a?(Array) && c[0] == :end_audio }
    assert_equal [:start_talk, 16000, nil], ch.calls.first
    assert_equal [:finish, false], ch.calls.last
    assert_equal "t1", @nui.instance_variable_get(:@turn)
  end

  def test_hear_stops_sending_at_cancel_and_waits_for_the_answer
    answer = { "transcript" => "ちょき", "choice" => "ちょき" }
    ch = channel(FakeChannel.new(2, [{ "cancel" => true }, answer]))
    assert_equal answer, @nui.send(:hear_reply, %w[ぐー ちょき ぱー], 5, nil)
    assert_equal 2, audio_count(ch)
    refute ch.calls.any? { |c| c.is_a?(Array) && c[0] == :end_audio }
    assert_equal [:start_hear, 16000, { "choices" => %w[ぐー ちょき ぱー] }], ch.calls.first
    assert_equal [:finish, false], ch.calls.last
  end

  def test_hear_ends_the_audio_itself_at_its_length
    answer = { "transcript" => "" }
    # One second is 10 chunks.
    ch = channel(FakeChannel.new(10, [answer]))
    assert_equal answer, @nui.send(:hear_reply, nil, 1, nil)
    assert_equal 10, audio_count(ch)
    assert_includes ch.calls, [:end_audio, "max"]
  end

  def test_what_the_code_said_goes_with_the_next_hear
    @nui.instance_variable_set(:@said, ["じゃんけん。"])
    ch = channel(FakeChannel.new(1, [{ "cancel" => true }, { "transcript" => "ぐー" }]))
    @nui.send(:hear_reply, nil, 5, nil)
    assert_equal [:start_hear, 16000, { "said" => ["じゃんけん。"] }], ch.calls.first
    assert_empty @nui.instance_variable_get(:@said)
  end

  def test_what_the_code_said_is_kept_when_the_hear_cannot_connect
    @nui.instance_variable_set(:@said, ["じゃんけん。"])
    channel(FakeChannel.new(1, [], failing: true))
    assert_raises(RuntimeError) { @nui.send(:hear_reply, nil, 5, nil) }
    assert_equal ["じゃんけん。"], @nui.instance_variable_get(:@said)
  end

  # Runs the loop until the time, with chimes and speech of 800ms each and the
  # taps at their times. heard_at is when the wake word is heard. The talks
  # that start are kept in @talks. Returns what the nui printed.
  def run_loop(until_ms, taps: [], heard_at: nil)
    Voice.speaking_ms = 800
    @talks = talks = []
    @nui.instance_variable_get(:@imu).taps.concat(taps)
    @nui.define_singleton_method(:interrupted?) { Machine.millis >= until_ms }
    @nui.define_singleton_method(:tend_hand) {}
    @nui.define_singleton_method(:tend_wifi) {}
    @nui.define_singleton_method(:tend_console) {}
    @nui.define_singleton_method(:send_said) {}
    @nui.define_singleton_method(:talk) { (talks << Machine.millis) && nil }
    @nui.define_singleton_method(:woken?) do
      next false unless heard_at && Machine.millis >= heard_at
      heard_at = nil
      true
    end
    capture_io { @nui.run }[0]
  end

  def test_a_timer_rings_until_a_tap_which_starts_no_talk
    Timer.start(10, "らーめん")
    # Two taps, as in ぽんぽん.
    out = run_loop(60_000, taps: [30_000, 30_300])
    rounds = Voice.said.count("らーめんの/たいまーだよ。")
    # A round is 3 chimes, the name and the gap: about 4.7s.
    assert_includes 4..5, rounds
    assert_operator Voice.chimes, :>=, rounds * 3
    assert_empty @talks
    assert_match(/timer up: らーめん/, out)
    assert_match(/timer stopped by a tap after 20\d\d\dms/, out)
    assert_equal ["らーめんの/たいまーだよ。"], @nui.instance_variable_get(:@said)
  end

  def test_a_tap_during_the_chime_stops_it_at_once
    Timer.start(10, "らーめん")
    run_loop(20_000, taps: [10_400])
    assert_equal 1, Voice.chimes
    assert_equal 1, Voice.stops
    refute_includes Voice.said, "らーめんの/たいまーだよ。"
    assert_empty @talks
  end

  def test_a_tap_after_the_ringing_starts_a_talk_again
    Timer.start(10, "らーめん")
    run_loop(20_000, taps: [10_400, 15_000])
    assert_equal 1, @talks.size
  end

  def test_the_wake_word_stops_the_ringing_and_starts_a_talk
    Timer.start(10, "らーめん")
    out = run_loop(40_000, heard_at: 12_000)
    assert_equal 1, @talks.size
    assert_match(/timer stopped by the wake word/, out)
    assert_equal 1, Voice.said.count("らーめんの/たいまーだよ。")
  end

  def test_the_ringing_gives_up_when_no_one_comes
    Timer.start(10, "らーめん")
    out = run_loop(400_000)
    assert_match(/no one stopped the timer in 300s/, out)
    chimes = Voice.chimes
    run_loop(410_000)
    assert_equal chimes, Voice.chimes
  end

  def test_a_timer_that_is_up_while_another_rings_is_said_too
    Timer.start(10, "らーめん")
    Timer.start(14, "せんたく")
    run_loop(30_000, taps: [25_000])
    lines = ["らーめんの/たいまーだよ。", "せんたくの/たいまーだよ。"]
    # A line each, as the ATMC071 takes 1023 bytes at most.
    assert_includes Voice.said.each_cons(2), lines
    assert_equal lines, @nui.instance_variable_get(:@said)
  end

  def test_a_name_the_chip_cannot_read_leaves_the_others
    Voice.unreadable = "ゞ"
    Timer.start(10, "いすゞ")
    Timer.start(10, "らーめん")
    run_loop(20_000, taps: [18_000])
    assert_equal ["いすゞの/たいまーだよ。", "たいまーだよ。", "らーめんの/たいまーだよ。"], Voice.said[1, 3]
  end

  def test_a_timer_rings_without_wifi
    Timer.start(10, "らーめん")
    WiFiPower.lost = true
    run_loop(20_000, taps: [18_000])
    assert_includes Voice.said, "らーめんの/たいまーだよ。"
    refute_includes Voice.said, Nui::NO_WIFI
  end

  def test_the_code_waits_while_a_timer_rings
    Timer.start(1, "らーめん")
    polls = []
    @nui.define_singleton_method(:tend_code) { polls << [Machine.millis, !@ringing.nil?] }
    run_loop(20_000, taps: [15_000])
    refute polls.any? { |_, ringing| ringing }
    assert polls.any? { |at, _| at < 2000 }
    assert polls.any? { |at, _| at > 16_000 }
  end

  def test_a_new_code_keeps_the_timers_and_a_fixed_code_starts_its_own_again
    capture_io do
      Timer.start(60, "まえ")
      @nui.start_code("たいまー", { "code" => "a", "seconds" => 1 }, true)
      Timer.start(60, "らーめん")
      assert_equal %w[まえ らーめん], Timer.list.map(&:first)
      @nui.start_code("たいまー", { "code" => "b", "seconds" => 1 }, false)
    end
    assert_equal %w[a b], Runner.started
    assert_equal %w[まえ], Timer.list.map(&:first)
  end

  def test_ring_until_tap_tells_whether_it_was_tapped
    Voice.speaking_ms = 800
    @nui.instance_variable_get(:@imu).taps << 9000
    assert_equal true, @nui.ring_until_tap(30)
    assert_includes 9000..10_100, Machine.millis
    Machine.millis = 20_000
    assert_equal false, @nui.ring_until_tap(5)
  end
end
