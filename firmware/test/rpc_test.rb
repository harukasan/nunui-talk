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

  # Keeps what a fetch gives it.
  class Sink
    attr_reader :events

    def initialize = (@events = [])
    def start(result, bytes) = @events << [:start, result, bytes]
    def data(bytes) = @events << [:data, bytes]
    def done = @events << [:done]
    def failed(why) = @events << [:failed, why]
  end

  def test_a_fetch_gives_its_result_and_bytes_to_the_sink_and_nothing_to_the_caller
    sink = Sink.new
    id = @conn.fetch("code.get", { "id" => "abc" }, sink)
    assert_equal 1, @conn.fetching
    @socket.arrive({ "id" => id, "result" => { "picoruby" => "222e523" }, "bytes" => 6 })
    @socket.arrive_binary("MRB")
    @socket.arrive_binary("!!!")
    3.times { assert_nil @conn.poll }
    assert_equal [[:start, { "picoruby" => "222e523" }, 6], [:data, "MRB"], [:data, "!!!"], [:done]], sink.events
    assert_equal 0, @conn.fetching
  end

  def test_a_fetch_without_bytes_is_done_at_once
    sink = Sink.new
    id = @conn.fetch("code.get", {}, sink)
    @socket.arrive({ "id" => id, "result" => {}, "bytes" => 0 })
    @conn.poll
    assert_equal [[:start, {}, 0], [:done]], sink.events
  end

  def test_a_fetch_fails_on_an_error_or_a_result_without_an_attachment
    a = Sink.new
    b = Sink.new
    first = @conn.fetch("code.get", {}, a)
    second = @conn.fetch("code.get", {}, b)
    @socket.arrive({ "id" => first, "error" => "not_found", "message" => "no code" })
    @socket.arrive({ "id" => second, "result" => {} })
    2.times { @conn.poll }
    assert_equal [[:failed, "not_found: no code"]], a.events
    assert_equal [[:failed, "no attachment"]], b.events
  end

  def test_a_fetch_fails_on_more_bytes_than_its_result_said
    sink = Sink.new
    id = @conn.fetch("code.get", {}, sink)
    @socket.arrive({ "id" => id, "result" => {}, "bytes" => 2 })
    @socket.arrive_binary("MRB")
    2.times { @conn.poll }
    assert_equal [[:start, {}, 2], [:failed, "more bytes than the result said"]], sink.events
  end

  def test_the_fetches_fail_when_the_connection_closes
    sink = Sink.new
    id = @conn.fetch("code.get", {}, sink)
    @socket.arrive({ "id" => id, "result" => {}, "bytes" => 4 })
    @conn.poll
    @conn.finish
    assert_equal [[:start, {}, 4], [:failed, "the connection closed"]], sink.events
    assert @socket.finished
  end

  def test_a_forgotten_fetch_gets_nothing_more_and_its_bytes_are_dropped
    sink = Sink.new
    id = @conn.fetch("code.get", {}, sink)
    @socket.arrive({ "id" => id, "result" => {}, "bytes" => 6 })
    @socket.arrive_binary("MRB")
    2.times { @conn.poll }
    @conn.forget(id)
    assert_equal 0, @conn.fetching
    @socket.arrive_binary("!!!")
    ask = @conn.call("ask", {})
    @socket.arrive({ "id" => ask, "result" => {} })
    assert_nil @conn.poll
    assert_equal [:result, ask, {}], @conn.poll
    assert_equal [[:start, {}, 6], [:data, "MRB"]], sink.events
  end

  def test_other_calls_go_on_while_a_fetch_comes
    sink = Sink.new
    fetch = @conn.fetch("code.get", {}, sink)
    ask = @conn.call("ask", { "question" => "なに" })
    @socket.arrive({ "id" => fetch, "result" => {}, "bytes" => 3 })
    @socket.arrive_binary("MRB")
    @socket.arrive({ "id" => ask, "result" => { "answer" => "ごま" } })
    2.times { assert_nil @conn.poll }
    assert_equal [:result, ask, { "answer" => "ごま" }], @conn.poll
    assert_equal [:done], sink.events.last
  end

  class Receiver
    attr_reader :events

    def initialize = (@events = [])
    def result(result) = @events << [:result, result]
    def failed(why) = @events << [:failed, why]
  end

  def test_an_asked_call_gives_its_result_to_the_receiver_and_nothing_to_the_caller
    receiver = Receiver.new
    asked = @conn.ask("skill.coding_job_notices", {}, receiver)
    ask = @conn.call("ask", {})
    @socket.arrive({ "id" => asked, "result" => { "working" => true } })
    @socket.arrive({ "id" => ask, "result" => {} })
    assert_nil @conn.poll
    assert_equal [:result, ask, {}], @conn.poll
    @conn.finish
    assert_equal [[:result, { "working" => true }]], receiver.events
  end

  def test_an_asked_call_fails_on_an_error_or_when_the_connection_closes
    a = Receiver.new
    b = Receiver.new
    first = @conn.ask("skill.coding_job_notices", {}, a)
    @conn.ask("skill.coding_job_notices", {}, b)
    @socket.arrive({ "id" => first, "error" => "unknown_method" })
    assert_nil @conn.poll
    @conn.finish
    assert_equal [[:failed, "unknown_method"]], a.events
    assert_equal [[:failed, "the connection closed"]], b.events
  end

  def test_a_forgotten_asked_call_gets_nothing
    receiver = Receiver.new
    id = @conn.ask("skill.coding_job_notices", {}, receiver)
    @conn.forget(id)
    @socket.arrive({ "id" => id, "result" => {} })
    assert_nil @conn.poll
    @conn.finish
    assert_empty receiver.events
  end
end
