require_relative "test_helper"
require_relative "fake_rpc_socket"
require "nui/link"
require "nui/skill_coding_job_watch"

module WiFiPower
  class << self
    attr_accessor :reconnects

    def awake = yield
  end
end

# With the real Link and Rpc::Connection on a fake socket.
class SkillCodingJobWatchTest < Minitest::Test
  CHECK_MS = SkillCodingJobWatch::CHECK_MS
  RETRY_MS = SkillCodingJobWatch::RETRY_MS
  ANSWER_MS = SkillCodingJobWatch::ANSWER_MS
  DONE = { "speech" => "ひかるの/わざが/できたよ。", "working" => false }
  WORKING = { "speech" => nil, "working" => true }

  def setup
    Machine.millis = 1000
    WiFiPower.reconnects = 0
    @sockets = []
    @link = Link.new("nui.test", 443, Link::PATH, nil, opener: proc { @sockets << FakeRpcSocket.new; @sockets.last })
    @watch = SkillCodingJobWatch.new(@link)
  end

  # One turn of the loop, ms later. Taking time in it would be waiting.
  def tend_after(ms)
    Machine.millis += ms
    before = Machine.millis
    news = nil
    capture_io { news = @watch.tend }
    assert_equal before, Machine.millis
    news
  end

  def asked = @sockets.flat_map(&:sent).select { |f| f["method"] == "skill.coding_job_news" }

  def answer(result) = @sockets.last.arrive({ "id" => asked.last["id"], "result" => result })

  def test_asks_without_waiting_and_tells_the_speech_when_it_comes
    @watch.start
    assert_nil tend_after(CHECK_MS - 1)
    assert_empty asked
    assert_nil tend_after(1)
    assert_equal 1, asked.size
    # The loop goes on while the answer is on its way, and asks once.
    assert_nil tend_after(20)
    assert_nil tend_after(20)
    answer(DONE)
    assert_equal DONE, tend_after(20)
    assert_nil tend_after(CHECK_MS)
    assert_equal 1, asked.size
  end

  def test_asks_again_while_the_server_works_without_a_ping
    @watch.start
    3.times do
      tend_after(CHECK_MS)
      answer(WORKING)
      assert_nil tend_after(20)
    end
    assert_equal 3, asked.size
    assert_equal 1, @sockets.size
    assert_equal 3, @sockets[0].sent.size
  end

  def test_gives_the_code_that_asks_and_goes_on_asking
    @watch.start
    tend_after(CHECK_MS)
    question = { "speech" => nil, "code" => "say(\"なんもん？\")", "seconds" => 5, "working" => true }
    answer(question)
    assert_equal question, tend_after(20)
    tend_after(CHECK_MS)
    assert_equal 2, asked.size
  end

  def test_asks_nothing_before_a_job_starts
    assert_nil tend_after(CHECK_MS)
    assert_empty @sockets
  end

  # The nui starts it when it starts too, mostly with no job.
  def test_asks_once_when_the_server_makes_nothing
    @watch.start
    tend_after(CHECK_MS)
    answer({ "speech" => nil, "code" => nil, "seconds" => nil, "working" => false })
    assert_nil tend_after(20)
    assert_nil tend_after(CHECK_MS)
    assert_nil tend_after(RETRY_MS)
    assert_equal 1, asked.size
  end

  # The server has marked the notice as sent, so that it does not come again.
  def test_keeps_the_answer_that_comes_during_a_talk
    @watch.start
    tend_after(CHECK_MS)
    conn = @link.connection
    talk = conn.call("talk", {})
    answer(DONE)
    @sockets[0].arrive({ "id" => talk, "result" => { "speech" => "はい。" } })
    assert_nil conn.poll
    assert_equal [:result, talk, { "speech" => "はい。" }], conn.poll
    assert_equal DONE, tend_after(20_000)
  end

  def test_reads_what_came_while_the_loop_was_busy_before_it_gives_up
    @watch.start
    tend_after(CHECK_MS)
    @sockets[0].arrive({ "method" => "talk.speech", "params" => { "id" => 99 } })
    answer(DONE)
    assert_nil tend_after(60_000)
    assert_equal DONE, tend_after(20)
    refute @sockets[0].finished
  end

  def test_closes_a_connection_that_does_not_answer_and_asks_again
    @watch.start
    tend_after(CHECK_MS)
    tend_after(ANSWER_MS - 1)
    refute @sockets[0].finished
    tend_after(1)
    assert @sockets[0].finished
    tend_after(RETRY_MS - 1)
    assert_equal 1, @sockets.size
    tend_after(1)
    assert_equal 2, @sockets.size
    assert_equal 2, asked.size
  end

  def test_asks_again_after_the_connection_closed_or_an_error
    @watch.start
    tend_after(CHECK_MS)
    @sockets[0].broken = true
    tend_after(20)
    tend_after(RETRY_MS)
    assert_equal 2, asked.size
    @sockets[1].arrive({ "id" => asked.last["id"], "error" => "failed" })
    tend_after(20)
    tend_after(RETRY_MS)
    assert_equal 3, asked.size
    # The question itself cannot go out.
    answer(WORKING)
    tend_after(20)
    @sockets[1].broken = true
    tend_after(CHECK_MS)
    tend_after(RETRY_MS)
    assert_equal 3, @sockets.size
    assert_equal 4, asked.size
  end

  def test_connects_again_after_the_wifi_did
    @watch.start
    tend_after(CHECK_MS)
    answer(WORKING)
    tend_after(20)
    WiFiPower.reconnects += 1
    tend_after(CHECK_MS)
    assert_equal 2, @sockets.size
    assert_equal 2, asked.size
  end

  def test_does_not_ask_for_ever
    @watch.start
    400.times { tend_after(ANSWER_MS) }
    assert_operator Machine.millis, :>, SkillCodingJobWatch::CHECKS_MS + 60_000
    count = asked.size
    assert_operator count, :>, 10
    tend_after(CHECK_MS)
    assert_equal count, asked.size
  end

  # The next job was accepted while the answer about the last was on its way.
  def test_goes_on_for_a_job_that_started_after_the_question
    @watch.start
    tend_after(CHECK_MS)
    Machine.millis += 100
    @watch.start
    answer(DONE)
    assert_equal DONE, tend_after(20)
    tend_after(CHECK_MS)
    assert_equal 2, asked.size
  end

  MAKING = { "speech" => "ひかるの/わざ、つくり/はじめたよ。", "working" => true }
  NOT_MADE = { "speech" => "ひかるの/わざわ、つくれて/ないみたい。", "working" => false }

  def checked = @sockets.flat_map(&:sent).select { |f| f["method"] == "skill.check_proposal" }

  def answer_check(result) = @sockets.last.arrive({ "id" => checked.last["id"], "result" => result })

  def test_checks_the_proposal_first_and_then_asks_for_the_news
    [MAKING, NOT_MADE, { "speech" => nil, "working" => false }].each do |result|
      setup
      @watch.check("p1")
      tend_after(CHECK_MS)
      assert_equal [{ "id" => "p1" }], checked.map { |f| f["params"] }
      assert_empty asked
      answer_check(result)
      news = tend_after(20)
      result["speech"] ? assert_equal(result, news) : assert_nil(news)
      # A job that is over tells how it went in the news.
      tend_after(CHECK_MS)
      assert_equal 1, asked.size
      answer(DONE)
      assert_equal DONE, tend_after(20)
      tend_after(CHECK_MS)
      assert_equal [1, 1], [checked.size, asked.size]
    end
  end

  def test_checks_again_when_the_check_fails
    @watch.check("p1")
    tend_after(CHECK_MS)
    capture_io { @link.drop("lost") }
    tend_after(RETRY_MS)
    assert_equal 2, checked.size
    assert_empty asked
  end

  def test_checks_after_the_answer_to_an_earlier_question
    @watch.start
    tend_after(CHECK_MS)
    @watch.check("p1")
    answer(DONE)
    assert_equal DONE, tend_after(20)
    tend_after(CHECK_MS)
    assert_equal 1, checked.size
  end

  def test_a_job_that_started_later_is_not_the_one_to_check
    @watch.check("p1")
    @watch.start
    tend_after(CHECK_MS)
    assert_empty checked
    assert_equal 1, asked.size
  end
end
