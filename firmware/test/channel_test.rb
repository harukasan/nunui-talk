require_relative "test_helper"
require_relative "fake_rpc_socket"
require "nui/channel"

module WiFiPower
  def self.reconnects = 0
end

class RpcChannelTest < Minitest::Test
  def setup
    Machine.millis = 0
    @sockets = []
    @link = Link.new("nui.test", 443, "/v1/rpc?v=1", nil, opener: proc {
      @sockets << FakeRpcSocket.new
      @sockets.last
    })
    @ch = RpcChannel.new(@link)
  end

  def socket = @sockets.last

  def test_talks_with_a_streamed_call
    @ch.start_talk(16000, "t0", "wake_word")
    @ch.audio("pcm")
    assert_equal({ "id" => 1, "method" => "talk", "params" => { "rate" => 16000, "started_by" => "wake_word", "stopped" => "t0", "api" => RpcChannel::API }, "stream" => true },
                 socket.sent[0])
    assert_equal ["pcm"], socket.binaries
  end

  def test_tells_how_much_of_the_audio_is_the_wake_word
    @ch.start_talk(16000, nil, "wake_word", 32_000)
    assert_equal 32_000, socket.sent[0]["params"]["wake_word_bytes"]
  end

  def test_gives_the_server_frames_as_messages
    @ch.start_talk(16000, nil, "tap")
    socket.arrive({ "method" => "cancel", "params" => { "id" => 1 } })
    socket.arrive({ "method" => "talk.heard", "params" => { "id" => 1, "turn" => "t1" } })
    socket.arrive({ "method" => "talk.speech", "params" => { "id" => 1, "speech" => "いち。" } })
    socket.arrive({ "id" => 1, "result" => { "transcript" => "かぞえて" } })
    assert_equal({ "cancel" => true }, @ch.poll)
    assert_equal({ "heard" => true, "turn" => "t1" }, @ch.poll)
    assert_equal({ "partial" => true, "speech" => "いち。" }, @ch.poll)
    assert_equal({ "transcript" => "かぞえて" }, @ch.poll)
    # The connection ended the audio by itself on cancel.
    assert_equal({ "method" => "end", "params" => { "id" => 1, "why" => "server" } }, socket.sent[1])
  end

  def test_sends_no_audio_after_cancel
    @ch.start_hear(16000, {})
    socket.arrive({ "method" => "cancel", "params" => { "id" => 1 } })
    @ch.poll
    @ch.audio("late")
    @ch.end_audio("tap")
    assert_empty socket.binaries
    assert_equal 2, socket.texts.size
  end

  def test_ends_the_audio_once
    @ch.start_talk(16000, nil, "tap")
    @ch.end_audio("tap")
    @ch.end_audio("tap")
    assert_equal [{ "id" => 1, "why" => "tap" }], socket.sent.select { |f| f["method"] == "end" }.map { |f| f["params"] }
  end

  def test_an_error_comes_as_error
    @ch.start_think("じゃんけん", nil)
    socket.arrive({ "id" => 1, "error" => "failed", "message" => "the LLM is down" })
    assert_equal({ "error" => "failed: the LLM is down" }, @ch.poll)
  end

  def test_hears_with_the_rate_in_the_params
    @ch.start_hear(16000, { "choices" => ["ぐー"] })
    assert_equal({ "id" => 1, "method" => "hear", "params" => { "choices" => ["ぐー"], "rate" => 16000 }, "stream" => true },
                 socket.sent[0])
  end

  def test_searches_the_web_without_audio
    @ch.start_web_search({ "question" => "てんき" })
    assert_equal({ "id" => 1, "method" => "web_search", "params" => { "question" => "てんき" } }, socket.sent[0])
    socket.arrive({ "id" => 1, "result" => { "items" => nil } })
    assert_equal({ "items" => nil }, @ch.poll)
  end

  def test_sends_a_failed_code_to_fix
    params = { "transcript" => "ひかって", "code" => "x", "error" => "e" }
    @ch.start_fix(params)
    assert_equal({ "id" => 1, "method" => "fix", "params" => params }, socket.sent[0])
  end

  def test_keeps_the_connection_after_a_call_that_ended
    @ch.start_think("じゃんけん", nil)
    socket.arrive({ "id" => 1, "result" => {} })
    @ch.poll
    @ch.finish
    assert @link.open?
  end

  def test_keeps_the_connection_after_a_tap_and_drops_the_rest
    @ch.start_think("じゃんけん", nil)
    @ch.finish(hushed: true)
    assert @link.open?
    socket.arrive({ "id" => 1, "result" => {} })
    assert_nil RpcChannel.new(@link).tap { |c| c.start_think("つぎ", nil) }.poll
  end

  def test_closes_the_connection_after_a_call_that_did_not_end
    @ch.start_think("じゃんけん", nil)
    @ch.finish
    refute @link.open?
  end

  def test_sends_the_call_again_once_when_the_socket_fails_at_the_start
    @link.connection
    first = socket
    # The socket passes the check before the call, and fails when it is sent.
    def first.send_text(text)
      raise "socket closed" if JSON.parse(text)["method"] == "talk"
      super
    end
    @ch.start_talk(16000, nil, "tap")
    assert_equal 2, @sockets.size
    assert_equal "talk", socket.sent[0]["method"]
  end

  def test_a_socket_that_fails_while_streaming_closes_the_connection
    @ch.start_talk(16000, nil, "tap")
    socket.broken = true
    assert_raises(RuntimeError) { @ch.audio("pcm") }
    refute @link.open?
  end

  def test_asks_and_tells_over_the_link
    @link.connection
    socket.server = ->(frame) { frame["method"] == "ask" ? [{ "id" => frame["id"], "result" => { "answer" => "ごま" } }] : [] }
    assert_equal({ "answer" => "ごま" }, @ch.request("ask", { "question" => "ご" }))
    @ch.tell("said", { "said" => ["やあ。"] })
    assert_equal %w[ask said], socket.sent.map { |f| f["method"] }
  end

  def test_an_error_of_the_server_to_a_request_is_nil
    @link.connection
    socket.server = ->(frame) { [{ "id" => frame["id"], "error" => "bad_params" }] }
    assert_nil @ch.request("fix", {})
  end

  # What the channel tells the skill cache.
  class FakeSkills
    attr_reader :learned, :fetched

    def initialize(revision) = (@revision = revision)
    def revision = @revision
    def learn(refs) = (@learned = refs)
    def fetch(conn) = (@fetched = conn)
  end

  def test_tells_the_server_that_the_nui_keeps_skills
    ch = RpcChannel.new(@link, skills: FakeSkills.new("222e523"))
    ch.start_talk(16000, nil, "tap")
    ch.start_think("じゃんけん", nil)
    assert_equal({ "rate" => 16000, "started_by" => "tap", "api" => RpcChannel::API, "pr" => "222e523" }, socket.sent[0]["params"])
    assert_equal({ "text" => "じゃんけん", "api" => RpcChannel::API, "pr" => "222e523" }, socket.sent[1]["params"])
  end

  def test_says_nothing_of_skills_without_the_revision
    ch = RpcChannel.new(@link, skills: FakeSkills.new(nil))
    ch.start_talk(16000, nil, "tap")
    assert_equal({ "rate" => 16000, "started_by" => "tap", "api" => RpcChannel::API }, socket.sent[0]["params"])
  end

  def test_fetches_the_skills_of_a_reply_as_soon_as_it_comes
    skills = FakeSkills.new("222e523")
    ch = RpcChannel.new(@link, skills: skills)
    ch.start_think("ひかって", nil)
    refs = [{ "name" => "ひかる", "id" => "0123456789abcdef", "seconds" => 2, "bytes" => 300 }]
    socket.arrive({ "id" => 1, "result" => { "code" => 'Skill.run("ひかる")', "skills" => refs } })
    assert_equal refs, ch.poll["skills"]
    assert_equal refs, skills.learned
    assert_same @link.connection, skills.fetched
  end

  def test_pump_reads_what_comes_while_the_nui_speaks_and_poll_gives_it_in_order
    skills = FakeSkills.new("222e523")
    ch = RpcChannel.new(@link, skills: skills)
    ch.start_talk(16000, nil, "tap")
    socket.arrive({ "method" => "talk.speech", "params" => { "id" => 1, "speech" => "いち。" } })
    socket.arrive({ "id" => 1, "result" => { "transcript" => "ひかって", "skills" => [] } })
    ch.pump
    ch.pump
    ch.pump
    assert_equal [], skills.learned
    assert_equal({ "partial" => true, "speech" => "いち。" }, ch.poll)
    assert_equal({ "transcript" => "ひかって", "skills" => [] }, ch.poll)
    assert_nil ch.poll
  end

  # The server may close the connection right after the reply, while the nui
  # still says the speech before it.
  def test_pump_raises_once_and_reads_no_more_when_the_connection_is_lost
    @ch.start_talk(16000, nil, "tap")
    socket.arrive({ "id" => 1, "result" => { "transcript" => "ひかって" } })
    @ch.pump
    reads = 0
    socket.define_singleton_method(:poll_frame) do
      reads += 1
      raise "Connection closed by server"
    end
    out, = capture_io do
      assert_raises(RuntimeError) { @ch.pump }
      5.times { @ch.pump }
    end
    assert_equal 1, reads
    assert_equal "nui: rpc closed (Connection closed by server)\n", out
    # The reply that came before is not lost.
    assert_equal({ "transcript" => "ひかって" }, @ch.poll)
    @ch.finish
    refute @link.open?
  end

  def test_poll_raises_why_the_connection_was_lost_before_the_reply
    @ch.start_talk(16000, nil, "tap")
    socket.broken = true
    capture_io { assert_raises(RuntimeError) { @ch.pump } }
    socket.broken = false
    error = assert_raises(RuntimeError) { @ch.poll }
    assert_equal "socket closed", error.message
  end

  def test_finish_after_a_loss_leaves_the_connection_opened_since
    @ch.start_think("じゃんけん", nil)
    socket.broken = true
    capture_io { assert_raises(RuntimeError) { @ch.poll } }
    capture_io { @link.connection }
    @ch.finish
    assert @link.open?
  end
end
