require "json"

# ぬいRPC (docs/rpc.md): the nui's calls to the server over one WebSocket.
# Knows only the frames: the socket is given, and needs send_text,
# send_binary, poll_frame and finish (nui/live_socket.rb, or a fake in tests).
#
#   conn = Rpc::Connection.new(socket)
#   id = conn.call("ask", { "question" => "…" })   # sends the call, returns its odd id
#   id = conn.call("talk", { "rate" => 16000 }, stream: true)
#   conn.data(pcm)                                  # a binary frame of the open attachment
#   conn.end_data(id, "tap")                        # the "end" notification
#   conn.notify("said", { "said" => lines })
#   conn.forget(id)                                 # drops what comes for this id from now on
#   id = conn.fetch("code.get", { "id" => "…" }, sink)
#                                   # a call whose result comes with an attachment:
#                                   # poll gives the sink the result and the bytes
#                                   # (see fetch), and nothing of it to the caller
#   id = conn.ask("skill.coding_job_notices", {}, receiver)
#                                   # a call that nobody waits for: poll gives its
#                                   # result to the receiver (see ask), and nothing
#                                   # of it to the caller
#   event = conn.poll                               # nil, or one of:
#     [:result, id, result]          the reply; result is a Hash or nil
#     [:error, id, name, message]    the call failed
#     [:notify, method, params]      a notification about a call, such as talk.heard
#     [:cancel, id]                  the server needs no more of the attachment;
#                                    the connection has sent "end" already
module Rpc
  # No reply came in time.
  class Timeout < StandardError; end

  # A call that the server answered with an error, such as "bad_params".
  class Error < StandardError
    attr_reader :name

    def initialize(name, message)
      @name = name
      super("#{name}#{message ? ": #{message}" : ''}")
    end
  end

  class Connection
    attr_reader :socket
    # Machine.board_millis when the last frame came from the server.
    attr_reader :received_at

    def initialize(socket)
      @socket = socket
      @next_id = 1
      # The ids of the calls that wait for their replies.
      @waiting = []
      # The id of the call whose attachment is open.
      @sending = nil
      # The sinks of the fetches that wait, by id, and the one whose
      # attachment is coming: [id, bytes still to come].
      @fetches = {}
      @receiving = nil
      # The receivers of the calls made with ask, by id.
      @receivers = {}
      @received_at = Machine.board_millis
    end

    # Sends a call and returns its id. With stream, binary frames of the
    # attachment follow with data, until end_data.
    def call(method, params = nil, stream: false)
      id = @next_id
      # The nui's calls have odd ids, the server's even ones.
      @next_id += 2
      frame = { "id" => id, "method" => method }
      frame["params"] = params if params
      frame["stream"] = true if stream
      @socket.send_text(JSON.generate(frame))
      @waiting << id
      @sending = id if stream
      id
    end

    def data(bytes)
      @socket.send_binary(bytes)
    end

    # Ends the open attachment of the call. why is "tap", "max" or "server".
    def end_data(id, why = nil)
      params = { "id" => id }
      params["why"] = why if why
      notify("end", params)
      @sending = nil if @sending == id
    end

    def notify(method, params = nil)
      frame = { "method" => method }
      frame["params"] = params if params
      @socket.send_text(JSON.generate(frame))
    end

    # Calls a method whose result comes with an attachment (code.get), and
    # gives what comes to sink, from poll:
    #   sink.start(result, bytes)  the result, and how many bytes follow
    #   sink.data(bytes)           a binary frame of them
    #   sink.done                  all the bytes came
    #   sink.failed(why)           an error, a result without bytes, or the
    #                              connection closed; nothing more comes
    # The server sends the whole attachment right after the result.
    def fetch(method, params, sink)
      id = call(method, params)
      @fetches[id] = sink
      id
    end

    # Calls a method and gives what comes to receiver, from poll, whoever polls:
    #   receiver.result(result)    the result, a Hash
    #   receiver.failed(why)       an error, or the connection closed
    def ask(method, params, receiver)
      id = call(method, params)
      @receivers[id] = receiver
      id
    end

    # How many fetches wait for their results or bytes.
    def fetching
      @fetches.size
    end

    # Stops waiting for the call: what comes for it is dropped, also the rest
    # of a fetch's attachment, and its sink gets nothing more.
    def forget(id)
      @fetches.delete(id)
      @receivers.delete(id)
      @waiting.delete(id)
    end

    def waiting?(id)
      @waiting.include?(id)
    end

    # Reads at most one frame, and returns what it means for the calls, or nil.
    # Raises when the socket has closed.
    def poll
      kind, payload = @socket.poll_frame
      return nil unless kind
      @received_at = Machine.board_millis
      return receive(payload) if kind == :binary
      frame = parse(payload)
      return nil unless frame
      id = frame["id"]
      method = frame["method"]
      return reply(frame, id) if method.nil?
      return answer_call(id, method) if id
      params = frame["params"]
      params = {} unless params.is_a?(Hash)
      if method == "cancel"
        cancelled = params["id"]
        return nil unless cancelled == @sending
        end_data(cancelled, "server")
        return [:cancel, cancelled]
      end
      # Only about the calls that wait.
      return nil unless @waiting.include?(params["id"])
      [:notify, method, params]
    end

    # The fetches and the calls of ask that wait fail, as nothing more comes
    # for them.
    def finish
      fail_fetches("the connection closed")
      fail_receivers("the connection closed")
      @socket.finish
    end

    private

    # A binary frame: the attachment of a fetch.
    def receive(payload)
      unless @receiving
        puts "nui: rpc: dropped #{payload.bytesize} binary bytes"
        return nil
      end
      id = @receiving[0]
      # nil once the fetch was forgotten: the bytes are dropped.
      sink = @fetches[id]
      left = @receiving[1] - payload.bytesize
      if left < 0
        @receiving = nil
        @fetches.delete(id)
        sink&.failed("more bytes than the result said")
        return nil
      end
      sink&.data(payload)
      @receiving[1] = left
      finish_receiving(id, sink) if left == 0
      nil
    end

    def finish_receiving(id, sink)
      @receiving = nil
      @fetches.delete(id)
      sink&.done
    end

    # The result or error of a fetch.
    def fetched(frame, id)
      sink = @fetches[id]
      if frame["error"]
        @fetches.delete(id)
        sink.failed("#{frame['error']}#{frame['message'] ? ": #{frame['message']}" : ''}")
        return nil
      end
      bytes = frame["bytes"]
      unless bytes.is_a?(Integer) && bytes >= 0
        @fetches.delete(id)
        sink.failed("no attachment")
        return nil
      end
      sink.start(frame["result"], bytes)
      if bytes == 0
        finish_receiving(id, sink)
      else
        @receiving = [id, bytes]
      end
      nil
    end

    def fail_fetches(why)
      fetches = @fetches
      @fetches = {}
      @receiving = nil
      fetches.each_value { |sink| sink.failed(why) }
    end

    def fail_receivers(why)
      receivers = @receivers
      @receivers = {}
      receivers.each_value { |receiver| receiver.failed(why) }
    end

    # The result or error of a call made with ask.
    def answered(frame, id)
      receiver = @receivers.delete(id)
      if frame["error"]
        receiver.failed("#{frame['error']}#{frame['message'] ? ": #{frame['message']}" : ''}")
      else
        result = frame["result"]
        receiver.result(result.is_a?(Hash) ? result : {})
      end
      nil
    end

    def parse(payload)
      frame = JSON.parse(payload)
      return frame if frame.is_a?(Hash)
      puts "nui: rpc: dropped a frame that is not an object"
      nil
    rescue => e
      puts "nui: rpc: dropped a frame: #{e.message}"
      nil
    end

    def reply(frame, id)
      return nil unless id && @waiting.include?(id)
      @waiting.delete(id)
      @sending = nil if @sending == id
      return fetched(frame, id) if @fetches.key?(id)
      return answered(frame, id) if @receivers.key?(id)
      return [:error, id, frame["error"], frame["message"]] if frame["error"]
      [:result, id, frame["result"]]
    end

    # The server makes no calls the nui answers yet.
    def answer_call(id, method)
      @socket.send_text(JSON.generate({ "id" => id, "error" => "unknown_method", "message" => method }))
      nil
    end
  end
end
