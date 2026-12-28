require "json"
require "nui/link"
require "nui/skill_cache"

# One call of the conversation loop (Nui in app.rb), over either line, so
# that the loop is the same for both:
#   LiveChannel: the old line, a WebSocket for each turn on /v1/live and
#                /v1/hear, and a POST for ask, fix and said.
#   RpcChannel:  ぬいRPC on the connection that Link keeps (docs/rpc.md).
#
#   ch.start_talk(rate, stopped)   # opens the turn (old: a new socket, new: a "talk" call)
#   ch.start_think(text, stopped)
#   ch.start_hear(rate, request)   # request: choices, mode, start, said
#   ch.audio(pcm)
#   ch.end_audio(why)              # why: "tap" or "max"
#   ch.poll                        # nil or a Hash, the same on both lines:
#     {"cancel" => true}                   the server heard the end (new line only)
#     {"heard" => true, "turn" => id}      the speech was heard
#     {"partial" => true, "speech" => s}   the speech before the code
#     {"error" => message}                 the call failed
#     any other Hash                       the reply (transcript, speech, code…)
#   ch.pump                        # reads what has come while the nui speaks, and
#                                  # keeps it for poll (new line only)
#   ch.finish(hushed: false)       # old: closes the socket, new: keeps the connection
#   ch.request(method, params)     # ask, fix: the result Hash, or nil
#   ch.tell(method, params)        # said

class LiveChannel
  HEAR_PATH = "/v1/hear"

  # opener makes the socket for a path; LiveSocket.open without it.
  def initialize(host, port, ssl_context, live_path, opener: nil)
    @host = host
    @port = port
    @ssl_context = ssl_context
    @live_path = live_path
    @opener = opener
    @ws = nil
  end

  def start_talk(rate, stopped)
    @ws = open(query(@live_path, rate, stopped))
  end

  # The text goes over /v1/live in place of the speech.
  def start_think(text, stopped)
    @ws = open(query(@live_path, 16000, stopped))
    @ws.send_text(JSON.generate({ "text" => text }))
  end

  def start_hear(rate, request)
    @ws = open(query(HEAR_PATH, rate, nil))
    @ws.send_text(JSON.generate(request))
  end

  def audio(pcm)
    @ws.send_binary(pcm)
  end

  def end_audio(why)
    @ws.send_text("end:#{why}")
  end

  def poll
    body = @ws.poll
    body ? JSON.parse(body) : nil
  end

  # The socket keeps what comes until poll reads it.
  def pump; end

  def finish(hushed: false)
    @ws&.finish
  end

  def request(method, params)
    status, body = post(method, params)
    return JSON.parse(body) if status == 200
    puts "nui: #{method}: server returned #{status} #{body}"
    nil
  end

  def tell(method, params)
    post(method, params)
    nil
  end

  private

  def open(path)
    @opener ? @opener.call(path) : LiveSocket.open(@host, @port, path, @ssl_context)
  end

  # The turn that a tap cut off goes to the server once, as ?stopped=.
  def query(path, rate, stopped)
    query = "#{path}?rate=#{rate}"
    query += "&stopped=#{stopped}" if stopped
    query
  end

  def post(method, params)
    post = StreamPost.new(@host, @port, "/v1/#{method}", "application/json", ssl_context: @ssl_context)
    post.write(JSON.generate(params))
    post.finish
  end
end

class RpcChannel
  # The device API that the nui has (`api` in docs/rpc.md): 2 keeps skills,
  # 3 has Skill.accept_proposal.
  API = 3

  # With skills (nui/skill_cache.rb), the nui keeps the skills that its codes
  # run: talk and think tell the server so, and the skills that a reply names
  # and the nui does not have are fetched as soon as the reply comes.
  def initialize(link, timeout_ms: 30_000, skills: nil)
    @link = link
    @timeout_ms = timeout_ms
    @skills = skills
    @conn = nil
    @id = nil
    # Whether the call's audio is still going out.
    @sending = false
    # Whether the call has its result or error.
    @done = false
    # What pump read, for poll.
    @kept = []
  end

  def start_talk(rate, stopped)
    params = { "rate" => rate }
    params["stopped"] = stopped if stopped
    start("talk", nui_params(params), true)
  end

  def start_think(text, stopped)
    params = { "text" => text }
    params["stopped"] = stopped if stopped
    start("think", nui_params(params), false)
  end

  def start_hear(rate, request)
    start("hear", request.merge({ "rate" => rate }), true)
  end

  def audio(pcm)
    @conn.data(pcm) if @sending
  rescue => e
    lost(e)
  end

  def end_audio(why)
    return unless @sending
    @sending = false
    @conn.end_data(@id, why)
  rescue => e
    lost(e)
  end

  def poll
    return @kept.shift unless @kept.empty?
    read
  end

  # While the nui speaks, what comes for the call is read and kept, so that
  # the skills of a reply that comes then are fetched at once.
  def pump
    return unless @conn
    message = read
    @kept << message if message
  end

  def read
    event = @conn.poll
    return nil unless event
    # Notifications come only for the calls that wait (Rpc::Connection#poll),
    # and this is the only one.
    return nil unless event[0] == :notify || event[1] == @id
    case event[0]
    when :cancel
      @sending = false
      { "cancel" => true }
    when :notify
      params = event[2]
      case event[1]
      when "talk.heard" then { "heard" => true, "turn" => params["turn"] }
      when "talk.speech" then { "partial" => true, "speech" => params["speech"] }
      end
    when :result
      @done = true
      reply = event[2] || {}
      fetch_skills(reply["skills"]) if @skills && reply["skills"]
      reply
    when :error
      @done = true
      { "error" => "#{event[2]}#{event[3] ? ": #{event[3]}" : ''}" }
    end
  rescue => e
    lost(e)
  end

  # A call that has ended leaves the connection for the next. One that a tap
  # stopped (hushed) goes on at the server, which nobody waits for: what comes
  # for it is dropped. Any other did not end, so the connection is closed.
  def finish(hushed: false)
    return unless @conn
    if @done
      @link.used
    elsif hushed
      @conn.forget(@id)
      @link.used
    else
      @link.drop("call #{@id} did not end")
    end
  end

  def request(method, params)
    @link.request(method, params, timeout_ms: @timeout_ms)
  rescue Rpc::Error => e
    puts "nui: #{method}: #{e.message}"
    nil
  end

  def tell(method, params)
    @link.tell(method, params)
  end

  private

  # The device API of the nui, and with skills its PicoRuby, which the server
  # compiles the skills for (docs/rpc.md). Without the PicoRuby, the server
  # sends the source of the skills as before.
  def nui_params(params)
    params["api"] = API
    params["pr"] = @skills.revision if @skills && @skills.revision
    params
  end

  def fetch_skills(refs)
    @skills.learn(refs)
    @skills.fetch(@conn)
  rescue => e
    # The code still starts, and Skill.run tells what is missing.
    puts "nui: skills: #{e.message}"
  end

  # A socket that fails before the call has gone out is opened again once,
  # and the call sent again: no audio has been read for it yet.
  def start(method, params, stream)
    tries = 0
    while true
      tries += 1
      begin
        @conn = @link.connection
        @id = @conn.call(method, params, stream: stream)
        @sending = stream
        return @id
      rescue => e
        @link.drop(e.message)
        raise if tries >= 2
      end
    end
  end

  def lost(error)
    @link.drop(error.message)
    raise error
  end
end
