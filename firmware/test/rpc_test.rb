require_relative "test_helper"
require_relative "fake_rpc_socket"
require "nui/rpc"

class RpcTest < Minitest::Test
  def setup
    @socket = FakeRpcSocket.new
    @conn = Rpc::Connection.new(@socket)
  end

  def test_calls_have_odd_ids_that_grow
    assert_equal 1, @conn.call("ping")
    assert_equal 3, @conn.call("ask", { "question" => "なに" })
    assert_equal [{ "id" => 1, "method" => "ping" }, { "id" => 3, "method" => "ask", "params" => { "question" => "なに" } }],
                 @socket.sent
  end

  def test_a_streamed_call_says_so_and_sends_binary_frames
    id = @conn.call("talk", { "rate" => 16000 }, stream: true)
    @conn.data("pcm")
    @conn.end_data(id, "tap")
    assert_equal({ "id" => 1, "method" => "talk", "params" => { "rate" => 16000 }, "stream" => true }, @socket.sent[0])
    assert_equal ["pcm"], @socket.binaries
    assert_equal({ "method" => "end", "params" => { "id" => 1, "why" => "tap" } }, @socket.sent[1])
  end

  def test_gives_the_result_of_a_call_it_waits_for
    id = @conn.call("ask", { "question" => "なに" })
    @socket.arrive({ "id" => id, "result" => { "answer" => "ごま" } })
    assert_equal [:result, id, { "answer" => "ごま" }], @conn.poll
    refute @conn.waiting?(id)
  end

  def test_a_result_may_be_left_out
    id = @conn.call("ping")
    @socket.arrive({ "id" => id })
    assert_equal [:result, id, nil], @conn.poll
  end

  def test_gives_an_error
    id = @conn.call("ask")
    @socket.arrive({ "id" => id, "error" => "bad_params", "message" => "question" })
    assert_equal [:error, id, "bad_params", "question"], @conn.poll
  end

  def test_gives_the_notifications_of_a_call_it_waits_for
    id = @conn.call("talk", nil, stream: true)
    @socket.arrive({ "method" => "talk.heard", "params" => { "id" => id, "turn" => "t1" } })
    assert_equal [:notify, "talk.heard", { "id" => id, "turn" => "t1" }], @conn.poll
  end

  def test_drops_what_comes_for_a_forgotten_call
    id = @conn.call("talk", nil, stream: true)
    @conn.forget(id)
    @socket.arrive({ "method" => "talk.speech", "params" => { "id" => id, "speech" => "いち。" } })
    @socket.arrive({ "id" => id, "result" => {} })
    assert_nil @conn.poll
    assert_nil @conn.poll
  end

  def test_answers_cancel_with_end_and_tells_it
    id = @conn.call("talk", nil, stream: true)
    @socket.arrive({ "method" => "cancel", "params" => { "id" => id } })
    assert_equal [:cancel, id], @conn.poll
    assert_equal({ "method" => "end", "params" => { "id" => id, "why" => "server" } }, @socket.sent.last)
  end

  def test_drops_a_cancel_for_an_attachment_that_has_ended
    id = @conn.call("talk", nil, stream: true)
    @conn.end_data(id, "tap")
    @socket.arrive({ "method" => "cancel", "params" => { "id" => id } })
    assert_nil @conn.poll
    assert_equal 2, @socket.texts.size
  end

  def test_answers_unknown_method_to_a_call_from_the_server
    @socket.arrive({ "id" => 2, "method" => "code.run" })
    assert_nil @conn.poll
    assert_equal({ "id" => 2, "error" => "unknown_method", "message" => "code.run" }, @socket.sent.last)
  end

  def test_drops_frames_it_cannot_read
    @socket.arrive("not json")
    @socket.arrive("[1, 2]")
    @socket.arrive_binary("\x00\x01")
    3.times { assert_nil @conn.poll }
  end

  def test_notes_when_a_frame_came
    Machine.millis = 1000
    @socket.arrive({ "id" => 9, "result" => {} })
    @conn.poll
    assert_equal 1000, @conn.received_at
  end

  def test_sends_a_notification
    @conn.notify("said", { "said" => ["やあ。"] })
    assert_equal [{ "method" => "said", "params" => { "said" => ["やあ。"] } }], @socket.sent
  end
end
