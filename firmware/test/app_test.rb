require_relative "test_helper"
require_relative "fake_espnow"
require "json"

# Loads app/home/app.rb for the methods of Nui, with what it requires stubbed
# out. Without /etc/nui.json and with the nui upside down, the end of the file
# starts nothing.
%w[network nui/voice nui/voice_relay nui/relay_board nui/tls nui/imu nui/lightstick
   nui/touch_pad nui/device nui/runner nui/live_socket nui/link nui/channel nui/skill_coding_job_watch nui/wake nui/console
   nui/self_test].each { |feature| $LOADED_FEATURES << "#{feature}.rb" }

module Voice
  class Error < StandardError; end
  TIMEOUT_MS = 10_000

  class << self
    attr_accessor :said

    def reset; end
    def volume=(_value); end
    def chime(_number); end
    # When the start chime ends, in Machine.millis, or nil for at once.
    attr_accessor :rings_until, :rings_ms

    def start_chime(_number) = (@rings_until = Machine.millis + (@rings_ms || 0))
    def start(kana) = (@said << kana)
    def speaking? = Machine.millis < (@rings_until || 0)

    def wait(ms)
      ending = Machine.millis + ms
      Machine.millis = [@rings_until || 0, Machine.millis].max
      raise Error, "no answer" if Machine.millis > ending
    end
    def stop; end
  end
end
Voice.said = []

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

# nui/device's Skill: what app.rb uses of it.
module Skill
  MISSING = "Skill.run: this nui does not have the skill"

  class << self
    attr_accessor :cache
  end
end

# nui/device's DeviceRequest: the code asks for nothing.
module DeviceRequest
  def self.pending? = false
end

# nui/runner's Runner: keeps the codes it was given.
module Runner
  IN_TASK = " in a task of the code"

  class << self
    attr_accessor :started, :code, :in_skill

    def failed_in_skill? = in_skill

    def start(code, seconds)
      @started << [code, seconds]
      @code = code
      nil
    end

    def running? = false
    def stop; end
    def poll; end
  end
end
Runner.started = []

begin
  stdout = $stdout
  $stdout = StringIO.new
  load File.expand_path("../app/home/app.rb", __dir__)
ensure
  $stdout = stdout
end

# nui/link's Link: where app.rb says that it connects to.
class Link
  PATH = "/v1/rpc?v=1"
end

# The microphone gives a chunk on each read, and never runs out.
class AppFakeMic
  def rate = 16000
  def read(bytes) = "\0" * bytes
  def clear; end
  def overflowed? = false
end

class AppFakeImu
  attr_accessor :tap_threshold_mg, :taps

  def tapped? = (@taps ||= []).shift || false
  def clear_taps; end
end

# A skill cache whose fetches end after `polls` reads of the link.
class AppFakeSkills
  attr_reader :pumps
  attr_accessor :started, :runs
  attr_reader :ends

  def initialize(polls)
    @polls = polls
    @started = []
    @runs = nil
    @ends = []
  end

  # Gives the runs once, as SkillCache does.
  def take_ended(result, error = nil)
    return nil unless @runs
    @ends << [result, error]
    runs = @runs
    @runs = nil
    runs
  end

  def code_starts; end
  def take_started = @started.shift
  def fetching? = @polls > 0
  def pump = (@polls -= 1)
end

# The link while skills come: each pump reads for the cache.
class AppFakeLink
  def initialize(skills) = (@skills = skills)
  def pump = @skills.pump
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

  def start_talk(rate, stopped, started_by, wake_word_bytes) = start([:start_talk, rate, stopped, started_by, wake_word_bytes])
  def start_web_search(params) = start([:start_web_search, params])
  def start_fix(params) = start([:start_fix, params])
  def start_hear(rate, request) = start([:start_hear, rate, request.dup])

  def audio(_pcm)
    @chunks += 1
    @calls << :audio
  end

  def end_audio(why) = @calls << [:end_audio, why]
  def pump = @calls << :pump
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
    Voice.rings_until = Voice.rings_ms = nil
    @nui = Nui.allocate
    @nui.instance_variable_set(:@mic, AppFakeMic.new)
    @nui.instance_variable_set(:@imu, AppFakeImu.new)
    @nui.instance_variable_set(:@said, [])
    @nui.instance_variable_set(:@ended_skills, [])
    @nui.instance_variable_set(:@hushed, false)
    use_job_watch(nil)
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

  # Runs the loop until a talk has started, and gives what started it.
  def started_by
    started = []
    @nui.define_singleton_method(:interrupted?) { !started.empty? }
    @nui.define_singleton_method(:talk_live) { |by| started << by; nil }
    %i[tend_hand tend_code tend_link tend_wifi tend_skill_job tend_console].each do |name|
      @nui.define_singleton_method(name) {}
    end
    capture_io { @nui.run }
    started
  end

  def test_a_tap_starts_a_talk
    # READY is said first, which looks for a tap too.
    @nui.define_singleton_method(:speak) { |_| }
    @nui.instance_variable_get(:@imu).taps = [false, true]
    assert_equal ["tap"], started_by
  end

  def test_a_tap_that_stopped_the_nui_starts_a_talk
    @nui.define_singleton_method(:speak) { |_| @hushed = true }
    assert_equal ["tap"], started_by
  end

  def test_the_wake_word_starts_a_talk
    @nui.define_singleton_method(:speak) { |_| }
    heard = [false, true]
    @nui.define_singleton_method(:woken?) { heard.shift || false }
    assert_equal ["wake_word"], started_by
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
    @nui.define_singleton_method(:open_channel) { |*| ch }
    ch
  end

  def audio_count(ch) = ch.calls.count(:audio)

  # Answers request with the reply, as the server would.
  class RequestChannel
    attr_reader :requests

    def initialize(reply)
      @reply = reply
      @requests = []
    end

    def request(method, params, _timeout_ms = nil)
      @requests << [method, params]
      raise @reply if @reply.is_a?(Exception)
      @reply
    end
  end

  # The watch of the coding job (nui/skill_coding_job_watch.rb), which gives
  # the news once.
  class FakeJobWatch
    attr_reader :starts, :checks

    def initialize(news)
      @news = news
      @starts = 0
      @checks = []
    end

    def start = (@starts += 1)
    def check(id) = (@checks << id)

    def tend
      news = @news
      @news = nil
      news
    end
  end

  def use_job_watch(news)
    watch = FakeJobWatch.new(news)
    @nui.instance_variable_set(:@job_watch, watch)
    watch
  end

  def test_accepts_a_proposal_through_the_server
    use_job_watch(nil)
    ch = channel(RequestChannel.new({ "accepted" => true }))
    assert_equal true, @nui.send(:accept_proposal, "p1")
    assert_equal [["skill.accept_proposal", { "id" => "p1" }]], ch.requests
    channel(RequestChannel.new({ "accepted" => false }))
    assert_equal false, @nui.send(:accept_proposal, "p1")
    # An error of the server.
    channel(RequestChannel.new(nil))
    assert_equal false, @nui.send(:accept_proposal, "p1")
  end

  # The server may have started all the same, so the nui does not say that it
  # did not, and checks on a new connection.
  def test_checks_a_proposal_whose_answer_did_not_come
    watch = use_job_watch(nil)
    dropped = []
    link = Object.new
    link.define_singleton_method(:drop) { |why| dropped << [why, watch.checks.dup] }
    @nui.instance_variable_set(:@link, link)
    channel(RequestChannel.new(RuntimeError.new("closed")))
    capture_io { assert_nil @nui.send(:accept_proposal, "p1") }
    assert_equal ["p1"], watch.checks
    assert_equal 0, watch.starts
    # Before the check: closing fails what the watch asked last.
    assert_equal [["no answer", []]], dropped
  end

  def test_deletes_a_skill_through_the_server
    ch = channel(RequestChannel.new({ "deleted" => true }))
    assert_equal true, @nui.send(:delete_skill, "ひかる")
    assert_equal [["skill.delete", { "name" => "ひかる" }]], ch.requests
    # Not deleted, no answer, and a server that could not be reached.
    [{ "deleted" => false }, nil, RuntimeError.new("closed")].each do |reply|
      channel(RequestChannel.new(reply))
      assert_equal false, @nui.send(:delete_skill, "ひかる")
    end
  end

  # A channel whose reply to a web search comes after ms.
  def searching(reply, ms)
    @nui.instance_variable_set(:@web_searches, 0)
    ch = channel(FakeChannel.new(0, []))
    ch.define_singleton_method(:poll) { Machine.millis >= ms ? reply : nil }
    ch
  end

  def test_searches_the_web_and_says_that_it_is_looking
    ch = searching({ "items" => [{ "a" => "あ" }] }, 5000)
    found = nil
    capture_io { found = @nui.send(:web_search_for, "クイズ", { "a" => "あ" }, 2, true) }
    assert_equal [{ "a" => "あ" }], found
    params = { "question" => "クイズ", "count" => 2, "no_repeat" => true, "fields" => { "a" => "あ" } }
    assert_equal [:start_web_search, params], ch.calls.first
    assert_equal [:finish, false], ch.calls.last
    assert_equal 1, Voice.said.size
    assert_includes Nui::SEARCHING, Voice.said[0]
  end

  def test_a_web_search_that_fails_finds_nothing
    [{ "items" => nil }, { "error" => "failed" }].each do |reply|
      searching(reply, 0)
      capture_io { assert_nil @nui.send(:web_search_for, "クイズ", nil, 1, false) }
    end
    # No reply comes.
    ch = searching(nil, 0)
    capture_io { assert_nil @nui.send(:web_search_for, "クイズ", nil, 1, false) }
    assert_equal [:finish, false], ch.calls.last
  end

  def test_waits_longer_for_a_web_search_than_for_a_reply
    searching({ "items" => [{ "answer" => "あ" }] }, Nui::REPLY_TIMEOUT_MS + 25_000)
    capture_io { assert @nui.send(:web_search_for, "むずかしいこと", nil, 1, false) }
  end

  def test_one_code_searches_the_web_only_so_often
    ch = searching({ "items" => [{ "answer" => "あ" }] }, 0)
    capture_io do
      Nui::MAX_WEB_SEARCHES.times { assert @nui.send(:web_search_for, "クイズ", nil, 1, false) }
      assert_nil @nui.send(:web_search_for, "クイズ", nil, 1, false)
      assert_equal Nui::MAX_WEB_SEARCHES, ch.calls.count { |c| c[0] == :start_web_search }
      # The next code may search again.
      @nui.send(:start_code, "", { "code" => "a", "seconds" => 1 }, true)
      assert @nui.send(:web_search_for, "クイズ", nil, 1, false)
    end
  end

  def test_a_tap_stops_the_web_search
    ch = searching({ "items" => [] }, 60_000)
    # Later than a late tap that meant to end the speech.
    imu = @nui.instance_variable_get(:@imu)
    imu.define_singleton_method(:tapped?) { Machine.millis >= 2000 }
    Voice.stub(:stop, nil) do
      capture_io { assert_nil @nui.send(:web_search_for, "クイズ", nil, 1, false) }
    end
    assert_equal [:finish, true], ch.calls.last
    assert @nui.instance_variable_get(:@hushed)
  end

  def test_watches_the_job_of_an_accepted_proposal_only
    watch = use_job_watch(nil)
    channel(RequestChannel.new({ "accepted" => false }))
    @nui.send(:accept_proposal, "p1")
    assert_equal 0, watch.starts
    channel(RequestChannel.new({ "accepted" => true }))
    @nui.send(:accept_proposal, "p1")
    assert_equal 1, watch.starts
  end

  # The nui may have started again while the server made a skill.
  def test_watches_for_a_job_when_it_starts
    watch = use_job_watch(nil)
    start_nui
    assert_equal 1, watch.starts
  end

  def test_says_that_the_skill_is_done_once_no_code_runs
    use_job_watch({ "speech" => "できたよ。", "working" => false })
    Runner.stub(:running?, true) { @nui.send(:tend_skill_job) }
    assert_empty Voice.said
    @nui.send(:tend_skill_job)
    assert_equal ["できたよ。"], Voice.said
    @nui.send(:tend_skill_job)
    assert_equal 1, Voice.said.size
  end

  def test_runs_the_code_that_asks_about_the_skill_after_the_speech
    use_job_watch({ "speech" => "できたよ。", "code" => "Skill.answer_question", "seconds" => 5, "working" => true })
    @nui.instance_variable_set(:@turn, "t1")
    started = []
    start = proc { |code, seconds| started << [code, seconds, Voice.said.dup]; "it failed" }
    # It is the server's code, so the LLM does not fix it.
    @nui.define_singleton_method(:fix) { |*| raise "fixed" }
    Runner.stub(:start, start) { capture_io { @nui.send(:tend_skill_job) } }
    assert_equal [["Skill.answer_question", 5, ["できたよ。"]]], started
    # A tap that stops it stops no turn.
    assert_nil @nui.instance_variable_get(:@code_turn)
  end

  def test_gives_the_answer_to_a_question_to_the_server
    ch = channel(RequestChannel.new({ "accepted" => true }))
    assert_equal true, @nui.send(:answer_question, "q1", "ごもん")
    assert_equal [["skill.answer_question", { "id" => "q1", "answer" => "ごもん" }]], ch.requests
    [{ "accepted" => false }, nil, RuntimeError.new("closed")].each do |reply|
      channel(RequestChannel.new(reply))
      assert_equal false, @nui.send(:answer_question, "q1", nil)
    end
  end

  def test_talk_stops_sending_at_cancel_and_waits_for_the_reply
    reply = { "transcript" => "かぞえて", "speech" => "いち。", "code" => nil }
    ch = channel(FakeChannel.new(3, [{ "cancel" => true }, { "heard" => true, "turn" => "t1" }, reply]))
    assert_equal reply.merge("said" => false), @nui.send(:talk_live, "tap")
    # Polled before each chunk: the cancel came before the fourth.
    assert_equal 3, audio_count(ch)
    refute ch.calls.any? { |c| c.is_a?(Array) && c[0] == :end_audio }
    assert_equal [:start_talk, 16000, nil, "tap", 0], ch.calls.first
    assert_equal [:finish, false], ch.calls.last
    assert_equal "t1", @nui.instance_variable_get(:@turn)
  end

  # The microphone gives each chunk of 100ms when it has been recorded.
  def ring(ms)
    Voice.rings_ms = ms
    mic = @nui.instance_variable_get(:@mic)
    def mic.read(bytes)
      sleep_ms(100)
      super
    end
  end

  def test_talk_calls_and_sends_while_the_start_chime_rings
    ring(1500)
    called_at = nil
    ch = channel(FakeChannel.new(20, [{ "cancel" => true }, { "speech" => "" }]))
    ch.define_singleton_method(:start_talk) { |*args| called_at = Machine.millis; super(*args) }
    capture_io { @nui.send(:talk_live, "tap") }
    assert_equal 0, called_at
    assert_equal 20, audio_count(ch)
    # In real time from the chime on, with nothing left over.
    assert_equal 2000, Machine.millis
  end

  def test_a_talk_of_the_wake_word_begins_with_its_sound
    audio = "w" * 7000
    wake = Object.new
    wake.define_singleton_method(:audio_bytes) { audio.bytesize }
    wake.define_singleton_method(:take_audio) { |max| audio.slice!(0, max) }
    @nui.instance_variable_set(:@wake, wake)
    sent = []
    ch = FakeChannel.new(5, [{ "cancel" => true }, { "speech" => "いち。" }])
    ch.define_singleton_method(:audio) { |pcm| sent << pcm; super(pcm) }
    channel(ch)
    capture_io { @nui.send(:talk_live, "wake_word") }
    assert_equal [:start_talk, 16000, nil, "wake_word", 7000], ch.calls.first
    assert_equal ["w" * 3200, "w" * 3200, "w" * 600, "\0" * 3200], sent.first(4)
  end

  def test_a_tap_counts_only_after_the_start_chime
    ring(1500)
    imu = @nui.instance_variable_get(:@imu)
    thresholds = []
    imu.define_singleton_method(:tapped?) { thresholds << [Machine.millis, tap_threshold_mg]; true }
    ch = channel(FakeChannel.new(100, []))
    ch.define_singleton_method(:poll) { @calls.any? { |c| c.is_a?(Array) && c[0] == :end_audio } ? { "speech" => "" } : nil }
    capture_io { @nui.send(:talk_live, "tap") }
    assert_equal [1500, Board::TAP_THRESHOLD_MG], thresholds.first
    assert_equal 15, ch.calls.index([:end_audio, "tap"]) - 1
  end

  def test_a_talk_that_cannot_connect_waits_for_the_chime_and_hears_taps_again
    ring(1500)
    channel(FakeChannel.new(0, [], failing: true))
    assert_raises(RuntimeError) { @nui.send(:talk_live, "tap") }
    assert_equal 1500, Machine.millis
    assert_equal Board::TAP_THRESHOLD_MG, @nui.instance_variable_get(:@imu).tap_threshold_mg
  end

  def test_a_start_chime_that_does_not_end_does_not_end_the_talk
    ring(60_000)
    channel(FakeChannel.new(70, [{ "cancel" => true }, { "speech" => "いち。" }]))
    out, = capture_io { assert_equal "いち。", @nui.send(:talk_live, "tap")["speech"] }
    assert_match(/chime: no answer/, out)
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

  def heard(reply, *args)
    @nui.define_singleton_method(:wake_paused) { |&block| block.call }
    @nui.define_singleton_method(:hear_reply) { |*| reply }
    @nui.send(:hear, *args)
  end

  def test_hear_gives_another_answer_than_the_choices_only_with_other
    choices = %w[いいよ やめる]
    corrected = { "transcript" => "算数じゃなくて、三択。", "choice" => nil }
    assert_nil heard(corrected, choices, 8, nil, nil, false)
    assert_equal "算数じゃなくて、三択。", heard(corrected, choices, 8, nil, nil, true)
    assert_equal "いいよ", heard({ "transcript" => "うん、いいよ。", "choice" => "いいよ" }, choices, 8, nil, nil, true)
    assert_nil heard({ "transcript" => "", "choice" => nil }, choices, 8, nil, nil, true)
    assert_nil heard(nil, choices, 8, nil, nil, true)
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

  def skills(polls)
    skills = AppFakeSkills.new(polls)
    @nui.instance_variable_set(:@skills, skills)
    @nui.instance_variable_set(:@link, AppFakeLink.new(skills))
    @nui.define_singleton_method(:send_said) {}
    Runner.started = []
    skills
  end

  def test_the_code_waits_for_the_skills_that_are_coming
    skills(3)
    capture_io { @nui.send(:start_code, "ひかって", { "code" => 'Skill.run("ひかる")', "seconds" => 2 }, true) }
    refute @nui.instance_variable_get(:@skills).fetching?
    assert_equal 30, Machine.millis
    assert_equal [['Skill.run("ひかる")', 2]], Runner.started
  end

  def test_the_code_starts_without_the_skills_that_do_not_come_in_time
    skills(1000)
    out, = capture_io { @nui.send(:start_code, "ひかって", { "code" => 'Skill.run("ひかる")', "seconds" => 2 }, true) }
    assert_match(/skills still coming after 5000ms/, out)
    assert_equal 1, Runner.started.size
  end

  # A skill cache whose first fetch was lost with the connection, and the link
  # that opens another.
  class LostSkills < AppFakeSkills
    attr_reader :learned, :fetched

    def initialize(missing)
      super(0)
      @missing = missing
      @fetched = []
    end

    def learn(refs)
      @learned = refs
      @polls = 2 if @missing
    end

    def fetch(conn) = (@fetched << conn)
  end

  REFS = [{ "name" => "ひかる", "id" => "0123456789abcdef", "seconds" => 2, "bytes" => 300 }]

  def start_with_lost_skills(missing, connection)
    skills = LostSkills.new(missing)
    link = AppFakeLink.new(skills)
    link.define_singleton_method(:connection, &connection)
    @nui.instance_variable_set(:@skills, skills)
    @nui.instance_variable_set(:@link, link)
    @nui.define_singleton_method(:send_said) {}
    Runner.started = []
    reply = { "code" => 'Skill.run("ひかる")', "seconds" => 2, "skills" => REFS }
    out, = capture_io { @nui.send(:start_code, "ひかって", reply, true) }
    assert_equal 1, Runner.started.size
    [skills, out]
  end

  def test_fetches_the_skills_again_that_were_lost_with_the_connection
    skills, = start_with_lost_skills(true, -> { :new_connection })
    assert_equal REFS, skills.learned
    assert_equal [:new_connection], skills.fetched
    refute skills.fetching?
  end

  def test_fetches_no_skill_again_when_all_have_come
    skills, = start_with_lost_skills(false, -> { flunk })
    assert_empty skills.fetched
  end

  def test_the_code_starts_when_the_skills_cannot_be_fetched_again
    _, out = start_with_lost_skills(true, -> { raise "could not connect" })
    assert_match(/skills: could not connect/, out)
  end

  # Keeps what the nui tells the server.
  def told(failing: false)
    told = []
    @nui.define_singleton_method(:open_channel) do |*|
      ch = Object.new
      ch.define_singleton_method(:tell) do |method, params|
        raise "could not connect" if failing
        told << [method, params]
      end
      ch
    end
    told
  end

  STARTED_SKILL = { "id" => "0123456789abcdef", "name" => "ひかる" }

  def test_tells_the_server_that_a_skill_started_before_what_it_said
    @nui.instance_variable_set(:@skills, AppFakeSkills.new(0).tap { |s| s.started = [STARTED_SKILL] })
    @nui.instance_variable_set(:@said, ["ひかるよ。"])
    told = told()
    @nui.send(:send_said)
    assert_equal [["skill.started", STARTED_SKILL], ["said", { "said" => ["ひかるよ。"] }]], told
    @nui.send(:send_said)
    assert_equal 2, told.size
  end

  def test_the_code_goes_on_when_the_server_cannot_be_told_of_the_skill
    @nui.instance_variable_set(:@skills, AppFakeSkills.new(0).tap { |s| s.started = [STARTED_SKILL] })
    told(failing: true)
    out, = capture_io { @nui.send(:tell_started_skills) }
    assert_match(/skill.started: could not connect/, out)
  end

  def test_does_not_connect_for_a_started_skill_without_wifi
    @nui.instance_variable_set(:@skills, AppFakeSkills.new(0).tap { |s| s.started = [STARTED_SKILL] })
    told = told()
    WiFiPower.lost = true
    @nui.send(:tell_started_skills)
    assert_empty told
  ensure
    WiFiPower.lost = false
  end

  RUN = { "id" => "0123456789abcdef", "name" => "ひかる", "result" => "done", "ms" => 1200 }

  def ran_skill
    skills = AppFakeSkills.new(0)
    skills.runs = [RUN]
    @nui.instance_variable_set(:@skills, skills)
    skills
  end

  # The code ended with this error of Runner.poll, or nil.
  def tend_ended_code(error)
    Runner.stub(:poll, error) { capture_io { @nui.send(:tend_code) } }
  end

  def test_tells_the_server_how_the_skills_went_once_the_code_ended
    told = told()
    @nui.define_singleton_method(:code_failed) { |_| nil }
    {
      nil => ["stopped", nil],
      "Timeout: the code ran longer than 25s" => ["timeout", nil],
      "だめ (RuntimeError)" => ["stopped", nil],
      "だめ (RuntimeError) in a task of the code" => ["error", "だめ (RuntimeError) in a task of the code"],
    }.each do |error, went|
      skills = ran_skill
      tend_ended_code(error)
      assert_equal [went], skills.ends
      assert_equal ["skill.ended", RUN], told.pop
      assert_empty told
    end
  end

  def test_does_not_take_how_the_skills_went_while_the_code_runs
    skills = ran_skill
    told
    Runner.stub(:running?, true) { tend_ended_code(nil) }
    assert_empty skills.ends
  end

  def test_a_tap_keeps_how_the_skills_went_until_the_next_time_it_sends
    told = told()
    skills = ran_skill
    @nui.instance_variable_set(:@hushed, true)
    @nui.send(:stop_hushed_code)
    tend_ended_code(nil)
    assert_equal [["stopped", nil]], skills.ends
    assert_empty told
    @nui.instance_variable_set(:@hushed, false)
    tend_ended_code(nil)
    assert_equal [["skill.ended", RUN]], told
  end

  def test_tells_how_the_skills_went_after_what_they_said
    told = told()
    ran_skill.started = [STARTED_SKILL]
    @nui.instance_variable_set(:@said, ["ひかるよ。"])
    tend_ended_code(nil)
    assert_equal %w[skill.started said skill.ended], told.map(&:first)
  end

  def test_tells_how_the_skills_of_a_replaced_code_went_while_the_next_runs
    told = told()
    ran_skill
    capture_io { @nui.send(:start_code, "ひかって", { "code" => "1", "seconds" => 2 }, true) }
    assert_empty told
    Runner.stub(:running?, true) { tend_ended_code(nil) }
    assert_equal [["skill.ended", RUN]], told
  end

  def test_a_skill_that_hands_over_with_think_is_done
    told
    skills = ran_skill
    @nui.instance_variable_set(:@think, "つぎは？")
    @nui.define_singleton_method(:think_live) { |_| nil }
    @nui.send(:think_again)
    assert_equal [["done", nil]], skills.ends
  end

  def test_the_next_code_stops_the_skills_of_the_code_before
    told
    skills = ran_skill
    capture_io { @nui.send(:start_code, "ひかって", { "code" => "1", "seconds" => 2 }, true) }
    assert_equal [["stopped", nil]], skills.ends
  end

  def test_the_nui_goes_on_when_the_server_cannot_be_told_how_the_skills_went
    ran_skill
    told(failing: true)
    @nui.send(:end_skills, "stopped")
    out, = capture_io { @nui.send(:tell_ended_skills) }
    assert_match(/skill.ended: could not connect/, out)
  end

  def test_a_tap_while_the_skills_come_stops_the_code
    skills(1000)
    @nui.instance_variable_get(:@imu).taps = [false, true]
    @nui.define_singleton_method(:hush) { @hushed = true }
    capture_io { @nui.send(:start_code, "ひかって", { "code" => 'Skill.run("ひかる")', "seconds" => 2 }, true) }
    assert_empty Runner.started
  end

  def test_a_skill_that_did_not_come_is_not_sent_to_fix
    @nui.instance_variable_set(:@fixable, true)
    @nui.define_singleton_method(:fix) { |*_| raise "sent to fix" }
    capture_io { @nui.send(:code_failed, "NameError: #{Skill::MISSING} \"ひかる\"") }
    fixed = []
    @nui.define_singleton_method(:fix) { |*args| fixed << args; nil }
    capture_io { @nui.send(:code_failed, "NameError: undefined local variable or method 'x'") }
    assert_equal 1, fixed.size
  end

  ERROR = "だめ (RuntimeError)"
  TIMEOUT = "Timeout: the code ran longer than 11s"

  # The LLM's code fails with this error, and fix gives the reply after `ms`.
  def fail_code(error, reply, ms = 0)
    Runner.started = []
    ch = channel(FakeChannel.new(0, []))
    ch.define_singleton_method(:poll) { Machine.millis >= ms ? reply : nil }
    @nui.instance_variable_set(:@skills, nil) unless @nui.instance_variable_get(:@skills)
    capture_io { @nui.send(:start_code, "ひかって", { "code" => "bad", "seconds" => 2 }, true) }
    Voice.said = []
    capture_io { tend_ended_code(error) }
    ch
  end

  def test_says_that_it_writes_a_failed_code_again
    { ERROR => Nui::REWRITING, TIMEOUT => Nui::REWRITING_TIMEOUT }.each do |error, words|
      ch = fail_code(error, { "code" => "good", "seconds" => 3 })
      assert_equal [:start_fix, { "transcript" => "ひかって", "code" => "bad", "error" => error }], ch.calls.first
      assert_equal [:finish, false], ch.calls.last
      assert_equal [words], Voice.said
      assert_equal [["bad", 2], ["good", 3]], Runner.started
    end
  end

  def test_tells_that_the_code_written_again_failed_too
    ch = fail_code(ERROR, { "code" => "good", "seconds" => 3 })
    Voice.said = []
    tend_ended_code(ERROR)
    assert_equal [Nui::NOT_REWRITTEN], Voice.said
    assert_equal 1, ch.calls.count { |c| c[0] == :start_fix }
    assert_equal 2, Runner.started.size
  end

  def test_tells_when_no_code_comes_from_fix
    [{ "code" => nil, "speech" => "えっと。" }, { "error" => "failed" }].each do |reply|
      fail_code(ERROR, reply)
      assert_equal [Nui::REWRITING, Nui::NOT_REWRITTEN], Voice.said
      assert_equal 1, Runner.started.size
    end
  end

  def test_tells_when_fix_cannot_be_reached
    @nui.instance_variable_set(:@fixable, true)
    channel(FakeChannel.new(0, [], failing: true))
    capture_io { @nui.send(:code_failed, ERROR) }
    assert_equal [Nui::NOT_REWRITTEN], Voice.said
  end

  def test_a_tap_stops_writing_the_code_again
    imu = @nui.instance_variable_get(:@imu)
    imu.define_singleton_method(:tapped?) { Machine.millis >= 2000 }
    @nui.instance_variable_set(:@turn, "t1")
    ch = nil
    Voice.stub(:stop, nil) { ch = fail_code(ERROR, { "code" => "good", "seconds" => 3 }, 60_000) }
    assert_equal [:finish, true], ch.calls.last
    assert_equal [Nui::REWRITING], Voice.said
    assert_equal 1, Runner.started.size
    assert_equal "t1", @nui.instance_variable_get(:@stopped_turn)
  end

  def test_the_servers_own_code_fails_without_a_word
    @nui.instance_variable_set(:@fixable, false)
    capture_io { @nui.send(:code_failed, ERROR) }
    assert_empty Voice.said
  end

  # As one during the words does, also when it comes right after them.
  def test_a_tap_right_after_the_words_stops_writing_the_code_again
    imu = @nui.instance_variable_get(:@imu)
    imu.define_singleton_method(:tapped?) { Machine.millis >= 100 }
    ch = nil
    Voice.stub(:stop, nil) { ch = fail_code(ERROR, { "code" => "good", "seconds" => 3 }, 1000) }
    assert_equal [:finish, true], ch.calls.last
    assert_equal 1, Runner.started.size
  end

  # The code ended with this error, after a skill that went so. in_skill is what
  # Runner knows of the exception.
  def fail_with_skill(error, went, in_skill)
    told
    @nui.instance_variable_set(:@fixable, true)
    skills = AppFakeSkills.new(0)
    skills.runs = [RUN.merge(went)]
    @nui.instance_variable_set(:@skills, skills)
    Voice.said = []
    fixes = @fixes = []
    @nui.define_singleton_method(:fix) { |*args| fixes << args; nil }
    Runner.in_skill = in_skill
    tend_ended_code(error)
  ensure
    Runner.in_skill = false
  end

  def test_tells_that_a_skill_failed_and_does_not_write_it_again
    [
      [ERROR, { "result" => "error", "error" => ERROR }, true, Nui::SKILL_FAILED],
      [TIMEOUT, { "result" => "timeout" }, true, Nui::SKILL_TIMEOUT],
    ].each do |error, went, in_skill, words|
      fail_with_skill(error, went, in_skill)
      assert_equal [words], Voice.said
      assert_empty @fixes
    end
  end

  def test_writes_a_code_again_that_failed_outside_its_skills
    in_task = "#{ERROR} in a task of the code"
    [
      [ERROR, { "result" => "done" }],
      # A task of the code failed while the skill ran: the server is told that
      # the skill ended with it, but it is not the skill's.
      [in_task, { "result" => "error", "error" => in_task }],
      [TIMEOUT, { "result" => "done" }],
    ].each do |error, went|
      fail_with_skill(error, went, false)
      assert_equal 1, @fixes.size
    end
  end

  def test_reads_the_channel_while_it_speaks
    ch = FakeChannel.new(0, [])
    @nui.instance_variable_set(:@pumping, ch)
    @nui.send(:pump_while_speaking)
    assert_equal [:pump], ch.calls
  end

  def test_reads_the_link_while_it_speaks_when_skills_are_coming
    skills = skills(2)
    @nui.instance_variable_set(:@pumping, nil)
    @nui.send(:pump_while_speaking)
    assert skills.fetching?
    @nui.send(:pump_while_speaking)
    refute skills.fetching?
    # Nothing to read once they have come.
    @nui.send(:pump_while_speaking)
    refute skills.fetching?
  end
end
