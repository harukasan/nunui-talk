require "json"
require "nui/link"
require "nui/skill_cache"

# One call of the conversation loop (Nui in app.rb), in ぬいRPC on the
# connection that Link keeps (docs/rpc.md).
#
#   ch.start_talk(rate, stopped)   # opens the turn with a "talk" call
#   ch.start_think(text, stopped)
#   ch.start_hear(rate, request)   # request: choices, mode, start, said
#   ch.audio(pcm)
#   ch.end_audio(why)              # why: "tap" or "max"
#   ch.poll                        # nil or a Hash:
#     {"cancel" => true}                   the server heard the end
#     {"heard" => true, "turn" => id}      the speech was heard
#     {"partial" => true, "speech" => s}   the speech before the code
#     {"error" => message}                 the call failed
#     any other Hash                       the reply (transcript, speech, code…)
#   ch.pump                        # reads what has come while the nui speaks, and
#                                  # keeps it for poll
#   ch.finish(hushed: false)       # keeps the connection for the next call
#   ch.request(method, params)     # ask, fix: the result Hash, or nil
#   ch.tell(method, params)        # said

class RpcChannel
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
    start("talk", keeping_skills(params), true)
  end

  def start_think(text, stopped)
    params = { "text" => text }
    params["stopped"] = stopped if stopped
    start("think", keeping_skills(params), false)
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

  # The device API of a nui that keeps skills, and its PicoRuby, which the
  # server compiles the skills for (docs/rpc.md).
  def keeping_skills(params)
    return params unless @skills && @skills.revision
    params["api"] = SkillCache::API
    params["pr"] = @skills.revision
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
