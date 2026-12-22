require_relative "test_helper"
require_relative "fake_rpc_socket"
require "nui/link"

module WiFiPower
  class << self
    attr_accessor :reconnects
  end
end

class LinkTest < Minitest::Test
  def setup
    Machine.millis = 0
    WiFiPower.reconnects = 0
    @sockets = []
    @link = Link.new("nui.test", 443, Link.path("/v1/rpc"), nil, idle_ms: 60_000, opener: proc { open_socket })
  end

  # A socket whose server answers ping and ask at once.
  def open_socket
    socket = FakeRpcSocket.new
    socket.server = lambda do |frame|
      case frame["method"]
      when "ping" then [{ "id" => frame["id"] }]
      when "ask" then [{ "id" => frame["id"], "result" => { "answer" => "ごま" } }]
      when "fix" then [{ "id" => frame["id"], "error" => "bad_params", "message" => "code" }]
      else []
      end
    end
    @sockets << socket
    socket
  end

  def methods_sent(socket) = socket.sent.map { |f| f["method"] }

  def test_the_path_has_the_version
    assert_equal "/v1/rpc?v=1", Link.path("/v1/rpc")
  end

  def test_opens_when_a_call_needs_it
    refute @link.open?
    assert_equal({ "answer" => "ごま" }, @link.request("ask", { "question" => "ご" }))
    assert @link.open?
    assert_equal 1, @sockets.size
  end

  def test_reuses_the_connection_without_a_ping_soon_after
    @link.request("ask")
    Machine.millis += 1000
    @link.request("ask")
    assert_equal 1, @sockets.size
    assert_equal 1, @link.opens
    assert_equal %w[ask ask], methods_sent(@sockets[0])
  end

  def test_pings_a_quiet_connection_before_using_it_again
    @link.request("ask")
    Machine.millis += Link::CHECK_AFTER_MS
    @link.request("ask")
    assert_equal 1, @sockets.size
    assert_equal %w[ask ping ask], methods_sent(@sockets[0])
  end

  def test_connects_again_when_the_ping_has_no_answer
    @link.request("ask")
    @sockets[0].server = ->(_frame) { [] }
    Machine.millis += Link::CHECK_AFTER_MS
    @link.request("ask")
    assert_equal 2, @sockets.size
    assert @sockets[0].finished
    assert_equal %w[ask], methods_sent(@sockets[1])
  end

  def test_connects_again_when_the_ping_gets_an_error
    @link.request("ask")
    @sockets[0].server = ->(frame) { [{ "id" => frame["id"], "error" => "busy", "message" => "closing" }] }
    Machine.millis += Link::CHECK_AFTER_MS
    @link.tell("said", { "said" => ["いち。"] })
    assert_equal 2, @sockets.size
    assert @sockets[0].finished
    assert_equal %w[ask ping], methods_sent(@sockets[0])
    assert_equal %w[said], methods_sent(@sockets[1])
  end

  def test_connects_again_after_the_wifi_did
    @link.request("ask")
    WiFiPower.reconnects = 1
    @link.request("ask")
    assert_equal 2, @sockets.size
  end

  def test_counts_each_connection_it_opens
    assert_equal 0, @link.opens
    @link.request("ask")
    @sockets[0].broken = true
    @link.request("ask")
    assert_equal 2, @link.opens
  end

  def test_connects_again_when_the_server_has_closed
    @link.request("ask")
    @sockets[0].broken = true
    @link.request("ask")
    assert_equal 2, @sockets.size
  end

  def test_sends_a_call_again_once_when_the_socket_fails
    @link.request("ask")
    # The socket breaks after the check, when the call is sent.
    socket = @sockets[0]
    def socket.send_text(text)
      raise "socket closed" if JSON.parse(text)["method"] == "ask"
      super
    end
    assert_equal({ "answer" => "ごま" }, @link.request("ask"))
    assert_equal 2, @sockets.size
  end

  def test_raises_when_the_socket_fails_twice
    opened = 0
    link = Link.new("nui.test", 443, "/v1/rpc?v=1", nil, opener: proc {
      opened += 1
      socket = FakeRpcSocket.new
      socket.broken = true
      socket
    })
    assert_raises(RuntimeError) { link.request("ask") }
    assert_equal 2, opened
    refute link.open?
  end

  def test_raises_the_error_of_the_server_without_sending_again
    error = assert_raises(Rpc::Error) { @link.request("fix") }
    assert_equal "bad_params", error.name
    assert_equal 1, @sockets.size
    assert @link.open?
  end

  def test_gives_up_after_the_timeout_and_closes
    @link.request("ask")
    @sockets[0].server = ->(_frame) { [] }
    assert_raises(Rpc::Timeout) { @link.request("ask", nil, timeout_ms: 1000) }
    refute @link.open?
  end

  def test_tells_a_notification
    @link.tell("said", { "said" => ["やあ。"] })
    assert_equal [{ "method" => "said", "params" => { "said" => ["やあ。"] } }], @sockets[0].sent
  end

  def test_tend_closes_after_idle_ms
    @link.request("ask")
    Machine.millis += 59_000
    @link.tend
    assert @link.open?
    Machine.millis += 1000
    @link.tend
    refute @link.open?
    assert @sockets[0].finished
  end

  def test_tend_notices_a_closed_socket
    @link.request("ask")
    @sockets[0].broken = true
    Machine.millis += Link::TEND_EVERY_MS
    @link.tend
    refute @link.open?
  end

  def test_tend_drops_a_reply_that_nobody_waits_for
    conn = @link.connection
    id = conn.call("ask")
    conn.forget(id)
    Machine.millis += Link::TEND_EVERY_MS
    @link.tend
    assert @link.open?
    assert_nil conn.poll
  end

  def test_drop_closes_at_once
    @link.request("ask")
    @link.drop("shell")
    refute @link.open?
    assert @sockets[0].finished
  end
end
