require_relative "test_helper"
require_relative "fake_rpc_socket"
require "nui/channel"

module WiFiPower
  def self.reconnects = 0
end

# The socket of the old line: messages are strings, as on /v1/live.
class FakeLiveSocket
  attr_reader :texts, :binaries, :finished

  def initialize(messages)
    @messages = messages
    @texts = []
    @binaries = []
  end

  def send_text(text) = @texts << text
  def send_binary(bytes) = @binaries << bytes
  def poll = @messages.shift
  def finish = (@finished = true)
end

class StreamPost
  class << self
    attr_accessor :posts, :status
  end

  def initialize(host, port, path, content_type, ssl_context: nil)
    @post = [path, content_type, +""]
    self.class.posts << @post
  end

  def write(data) = @post[2] << data
  def finish = [self.class.status, '{"answer":"ごま"}']
end

class LiveChannelTest < Minitest::Test
  def setup
    @paths = []
    @socket = FakeLiveSocket.new(['{"heard":true,"turn":"t1"}', '{"transcript":"かぞえて","speech":"いち。"}'])
    @ch = LiveChannel.new("nui.test", 8787, nil, "/v1/live", opener: proc { |path|
      @paths << path
      @socket
    })
    StreamPost.posts = []
    StreamPost.status = 200
  end

  def test_talks_over_its_own_socket_on_live_path
    @ch.start_talk(16000, "t0")
    @ch.audio("pcm")
    @ch.end_audio("tap")
    assert_equal ["/v1/live?rate=16000&stopped=t0"], @paths
    assert_equal ["pcm"], @socket.binaries
    assert_equal ["end:tap"], @socket.texts
    assert_equal({ "heard" => true, "turn" => "t1" }, @ch.poll)
    assert_equal({ "transcript" => "かぞえて", "speech" => "いち。" }, @ch.poll)
    @ch.finish
    assert @socket.finished
  end

  def test_thinks_with_a_text
    @ch.start_think("じゃんけん", nil)
    assert_equal ["/v1/live?rate=16000"], @paths
    assert_equal ['{"text":"じゃんけん"}'], @socket.texts
  end

  def test_hears_on_v1_hear
    @ch.start_hear(16000, { "choices" => ["ぐー"] })
    assert_equal ["/v1/hear?rate=16000"], @paths
    assert_equal ['{"choices":["ぐー"]}'], @socket.texts
  end

  def test_asks_with_a_post
    assert_equal({ "answer" => "ごま" }, @ch.request("ask", { "question" => "ご" }))
    assert_equal [["/v1/ask", "application/json", '{"question":"ご"}']], StreamPost.posts
  end

  def test_a_failed_post_is_nil
    StreamPost.status = 502
    assert_nil @ch.request("fix", {})
  end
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
    @ch.start_talk(16000, "t0")
    @ch.audio("pcm")
    assert_equal({ "id" => 1, "method" => "talk", "params" => { "rate" => 16000, "stopped" => "t0", "api" => RpcChannel::API }, "stream" => true },
                 socket.sent[0])
    assert_equal ["pcm"], socket.binaries
  end

  def test_gives_the_server_frames_as_the_old_line_does
    @ch.start_talk(16000, nil)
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
    @ch.start_talk(16000, nil)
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
    @ch.start_talk(16000, nil)
    assert_equal 2, @sockets.size
    assert_equal "talk", socket.sent[0]["method"]
  end

  def test_a_socket_that_fails_while_streaming_closes_the_connection
    @ch.start_talk(16000, nil)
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
    ch.start_talk(16000, nil)
    ch.start_think("じゃんけん", nil)
    assert_equal({ "rate" => 16000, "api" => RpcChannel::API, "pr" => "222e523" }, socket.sent[0]["params"])
    assert_equal({ "text" => "じゃんけん", "api" => RpcChannel::API, "pr" => "222e523" }, socket.sent[1]["params"])
  end

  def test_says_nothing_of_skills_without_the_revision
    ch = RpcChannel.new(@link, skills: FakeSkills.new(nil))
    ch.start_talk(16000, nil)
    assert_equal({ "rate" => 16000, "api" => RpcChannel::API }, socket.sent[0]["params"])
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
    ch.start_talk(16000, nil)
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
end
