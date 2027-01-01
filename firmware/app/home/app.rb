# nunui: talk to the nui, and the nui answers with code to run.
# Tap the head (or say the wake word, see nui/wake.rb) to start talking, and
# tap again (or wait MAX_SECONDS) to send it.
# The server also hears when the speech ends.
# The talks and the calls that the code makes go over ぬいRPC (nui/channel.rb),
# on one connection that stays open while the nui goes on calling (nui/link.rb).
# With "role": "relay", this is the relay board instead (nui/relay_board.rb).
require "gpio"
require "machine"
require "json"
require "network"
require "nui/board"
require "nui/voice"
require "nui/voice_relay"
require "nui/relay_board"

config = begin
  File.exist?("/etc/nui.json") ? JSON.parse(File.open("/etc/nui.json", "r") { |f| f.read }) : nil
rescue => e
  puts "nui: cannot read /etc/nui.json: #{e.message}"
  nil
end
relay_board = config && config["role"] == "relay"
# Before anything speaks, as the nui speaks when it starts.
if config && config["mute"]
  Voice.mute = true
  puts "nui: muted (\"mute\" in /etc/nui.json), printing what it would say"
end

# The relay board needs none of these.
unless relay_board
  require "nui/tls"
  require "nui/imu"
  require "nui/lightstick"
  require "nui/touch_pad"
  require "nui/device"
  require "nui/runner"
  require "nui/live_socket"
  require "nui/link"
  require "nui/skill_cache"
  require "nui/channel"
  require "nui/skill_coding_job_watch"
  require "nui/wake"
  require "nui/console"
  require "nui/self_test"
end

class Nui
  # Long enough to explain a skill. The server ends it sooner when no words
  # come (NO_WORDS_SECONDS in server/src/controllers/talk.ts).
  MAX_SECONDS = 90
  CHUNK_BYTES = 3200 # 100ms at 16kHz
  START_CHIME = 1
  # A start chime (about 0.8s) that has not ended after this has failed.
  CHIME_TIMEOUT_MS = 5000
  # What the nui says while it waits for the LLM, so that the speaker knows it
  # is thinking: one of THINKING first, then of STILL. FILLER_GAPS_MS are the
  # silences before the first ones, and after them each is 3 to 5s at random.
  # A short reply such as to こんにちは comes within 3s, so the first waits longer.
  THINKING = ["うーんと。", "かんがえちゅう。", "ちょっと/まってね。", "えーっとね。", "どうしよーかな。"]
  STILL = ["もうちょっと/まってね。", "いま/かんがえてるよ。", "もうすこしだよ。", "うーん、まだかなー。"]
  FILLER_GAPS_MS = [3500, 3000, 5000, 5000]
  # Said first in place of THINKING while the code's web_search goes on.
  SEARCHING = ["しらべちゅう。", "いま/しらべてるよ。", "しらべてるから、ちょっと/まってね。"]
  # The most web searches of one code: each costs money.
  MAX_WEB_SEARCHES = 10
  # Said when the nui is ready, after it starts.
  READY = "じゅんび/できたよ。あたまを/ぽんって/してね。"
  # Said in place of READY and WIFI_BACK when it is connected through the
  # gateway (gateway/ in this repository).
  GATEWAY_READY = "げーとうぇいに/つながったよ。あたまを/ぽんって/してね。"
  GATEWAY_BACK = "げーとうぇいに/つながったよ。"
  # The most lines of say kept for the server at once.
  MAX_SAID = 100
  REPLY_TIMEOUT_MS = 30_000
  # The server searches the web, and then the LLM thinks of the answer
  # (TOTAL_MS in server/src/clients/openai/web-search.ts).
  WEB_SEARCH_TIMEOUT_MS = 60_000
  # The longest wait for the server to start making a skill, which takes under
  # a second. The nui finds out later whether it did (SkillCodingJobWatch#check).
  ACCEPT_TIMEOUT_MS = 10_000
  SORRY = "ごめんね、うまく/きこえなかった。"
  # Said as the code that the LLM wrote failed, while the LLM writes it again,
  # and when that one failed too or did not come.
  REWRITING = "えらーに/なったよ、かきなおすね。"
  REWRITING_TIMEOUT = "じかんが/かかりすぎたよ、かきなおすね。"
  NOT_REWRITTEN = "ごめんね、えらーで/うまく/うごかせなかったよ。"
  # Said as a skill failed, which the nui does not have written again.
  SKILL_FAILED = "わざが/えらーで/とまったよ。"
  SKILL_TIMEOUT = "わざに/じかんが/かかりすぎて、とめたよ。"
  # Said to a tap while the Wi-Fi is lost.
  NO_WIFI = "わいふぁいに/つながっていないよ。"
  # Said when the Wi-Fi is back.
  WIFI_BACK = "わいふぁいに/つながったよ。"
  # A tap this soon after the speech ended is one meant to end it, which came
  # a little late, and does not stop the reply.
  LATE_TAP_MS = 1500
  # How long a code waits for the skills that it runs and are still coming,
  # after the nui has said the speech.
  SKILL_WAIT_MS = 5000

  def initialize(config, imu, stick)
    @config = config
    @host = config["host"]
    @port = config["port"]
    @ssl_context = TLS.context(config)
    # Closed after rpc_idle seconds without a call.
    @link = Link.new(@host, @port, Link::PATH, @ssl_context, idle_ms: (config["rpc_idle"] || 60) * 1000)
    # The nui keeps the skills that its codes run, up to skill_bytes in all
    # (nui/skill_cache.rb).
    @skills = open_skills(config)
    Skill.cache = @skills
    # Asks whether the skill that the server makes is done.
    @job_watch = SkillCodingJobWatch.new(@link)
    # The channel whose call is open while the nui speaks, read as it speaks.
    @pumping = nil
    @imu = imu
    @stick = stick
    # The code sets the lightstick itself (Light in nui/device.rb).
    Light.stick = stick
    MotionSensor.imu = imu
    @touch = begin
      TouchPad.new
    rescue => e
      puts "nui: no touch: #{e.message}"
      nil
    end
    # The text that the code passed on with think, until the loop replies to it.
    @think = nil
    # Set when a tap stopped the nui while it spoke: the rest of the reply and
    # its code are dropped, and that tap starts the next talk.
    @hushed = false
    # When the start chime of a talk began, until it has ended.
    @chime_at = nil
    # The server's id of the last turn, and of the one that a tap cut off,
    # which the next talk tells the server so that it does not take the turn
    # as said in full.
    @turn = nil
    @stopped_turn = nil
    # What the code said with say, until it goes to the server with the next
    # listen, or when the code ends.
    @said = []
    # How the skills of the codes that ended went, until the server is told.
    @ended_skills = []
    # How often the code has searched the web.
    @web_searches = 0
    @mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, gain: Board::MIC_GAIN,
                      buffer_bytes: Board::MIC_BUFFER_BYTES).start
    # Listens in the microphone's samples, so after it has started.
    @wake = Wake.start(config)
    puts "nui: the Wi-Fi will not be connected again once lost" unless WiFiPower.keep_connected
    @reconnects = WiFiPower.reconnects
    @online = true
    @console = Console.new(STDIN)
  end

  def run
    puts "nui: ready (server #{@ssl_context ? 'https' : 'http'}://#{@host}:#{@port}#{Link::PATH})"
    # A shake while it started is no tap to stop READY.
    @imu.clear_taps
    speak(ESPNow.on_gateway? ? GATEWAY_READY : READY)
    # The nui may have started again while the server made a skill.
    @job_watch.start
    while true
      until (started_by = talk_starter)
        return if interrupted?
        tend_hand
        tend_code
        tend_link
        tend_wifi
        tend_skill_job
        tend_console
        sleep_ms(20)
      end
      # Before the branch: a tap that stopped NO_WIFI would else keep it set,
      # and the loop above would not wait for the next tap.
      @hushed = false
      if WiFiPower.lost?
        puts "nui: tapped without Wi-Fi"
        notice(NO_WIFI)
      else
        # The nui does not listen for the word while it talks, as its own voice
        # and the speaker's could pass for it.
        wake_paused do
          WiFiPower.awake do
            begin
              # What is said over the chime is kept, as children speak as soon as
              # it starts. The server does not take the chime for speech.
              discard_recorded
              reply = talk_live(started_by)
              respond(reply) if reply
            rescue => e
              puts "nui: #{e.message} (#{e.class})"
              speak(SORRY)
            end
          end
        end
      end
      @imu.clear_taps
    end
  end

  # The lightstick and the touch pad share the hand, and the code's tasks set
  # the lightstick too, so the loop looks after them under Light::LOCK. While a
  # task holds it, the loop leaves them until its next round.
  # Without a block, as it runs on every turn of the loop. Skips the turn
  # while a code's task holds the lock.
  def tend_hand
    lock = Light::LOCK
    begin
      return unless lock.try_lock
      @stick&.poll
      @touch&.poll
    ensure
      lock.unlock
    end
  end

  # Ctrl-C on the serial console ends the app, so that R2P2 starts the shell.
  # /home/app.mrb runs on R2P2's main task, where nothing else looks for it.
  # poll_signal clears a Ctrl-Z (:TSTP) too, which the nui has no use for.
  # A Ctrl-C that came while Console read the input in raw mode is in the
  # input instead (Console#interrupted?).
  def interrupted?
    return false unless Machine.poll_signal == :INT || @console.interrupted?
    puts "nui: Ctrl-C, starting the shell"
    leave_for_shell
    true
  end

  # Leaves nothing running for the shell: no one would poll the server's code
  # or answer what it asks, and a script there that starts the microphone
  # would get this one, with its gain, old samples and wake word models.
  def leave_for_shell
    Runner.stop
    @link.drop("shell")
    Wake.unload if @wake
    @wake = nil
    @mic.stop
  end

  # The station connects again by itself (WiFiPower.keep_connected). Says so
  # once it is back. The count tells it also when the Wi-Fi was lost and back
  # within one talk.
  # Network::WiFi.link_connected? is not for this loop: the driver logs a
  # warning each time it is asked while the Wi-Fi is lost.
  def tend_wifi
    online = !WiFiPower.lost?
    if @online && !online
      @lost_at = Machine.board_millis
      puts "nui: Wi-Fi lost"
    end
    @online = online
    return unless online && WiFiPower.reconnects != @reconnects
    @reconnects = WiFiPower.reconnects
    puts "nui: Wi-Fi back#{@lost_at ? " in #{Machine.board_millis - @lost_at}ms" : ''}"
    @lost_at = nil
    notice(ESPNow.on_gateway? ? GATEWAY_BACK : WIFI_BACK)
  end

  # Closes the ぬいRPC connection once it has been idle, and notices when the
  # server has closed it.
  def tend_link
    @link.tend
  end

  # Lines typed on the serial console. "selftest" checks the parts with the
  # nui's own microphone, accelerometer, wake word and TLS context
  # (nui/self_test.rb).
  # Without a block, as it runs on every turn of the loop.
  def tend_console
    while (line = @console.gets_line)
      next unless SelfTest.serve(line, @config, mic: @mic, imu: @imu, wake: @wake, ssl_context: @ssl_context)
      # The self-test's speech shakes the head, which the accelerometer would
      # take for taps.
      @imu.clear_taps
    end
  end

  # Streams the microphone to the server. The server replies when it hears
  # the speech end. A second tap ends it there, for a room too noisy for the
  # server to hear the end, and the server replies to the speech until the tap.
  # The start chime rings meanwhile: the ATMC071 plays it by itself, also while
  # connecting holds every Ruby task. After the chime, a short speech on a new
  # connection would be over before the nui has connected and sent it.
  # started_by is "tap" or "wake_word", which the server records.
  def talk_live(started_by)
    # Until heard comes, a tap cuts off no turn of the server's.
    @turn = nil
    ch = open_channel
    max = @mic.rate * 2 * MAX_SECONDS
    begin
      start_chime
      connecting = Machine.board_millis
      wake_word_bytes = started_by == "wake_word" ? @wake.audio_bytes : 0
      ch.start_talk(@mic.rate, take_stopped, started_by, wake_word_bytes)
      send_wake_word(ch, wake_word_bytes)
      started_at = Machine.board_millis
      ended, body, sent = stream_mic(ch, max)
      stopped = Machine.board_millis
    ensure
      finish_chime
    end
    unless body
      sent = send_rest(sent, recorded_bytes(max)) { |pcm| ch.audio(pcm) }
      ch.end_audio(ended)
    end
    puts "nui: connected in #{started_at - connecting}ms, sent #{sent} bytes in #{stopped - started_at}ms, " \
         "ended by #{ended}#{@mic.overflowed? ? ', overflowed' : ''}"
    live_reply(ch, body, stopped)
  ensure
    ch&.finish(hushed: @hushed)
  end

  # The voice that called the nui goes before the speech, as a short speech
  # alone tells the server little about whose voice it is.
  def send_wake_word(ch, left)
    while left > 0
      pcm = @wake.take_audio(CHUNK_BYTES)
      break if pcm.empty?
      ch.audio(pcm)
      left -= pcm.bytesize
    end
  end

  # The channel of the next call.
  def open_channel
    RpcChannel.new(@link, timeout_ms: REPLY_TIMEOUT_MS, skills: @skills)
  end

  # Without a cache, the server sends the source of the skills as before.
  def open_skills(config)
    SkillCache.new(limit_bytes: config["skill_bytes"] || SkillCache::DEFAULT_LIMIT_BYTES)
  rescue => e
    puts "nui: no skill cache: #{e.message} (#{e.class})"
    nil
  end

  # The turn that a tap cut off, which the next talk tells the server once.
  def take_stopped
    stopped = @stopped_turn
    @stopped_turn = nil
    stopped
  end

  # Replies to what the code heard and passed on with think, as if it had
  # been said: the text goes to the server in place of the speech.
  def think_live(text)
    @turn = nil
    ch = open_channel
    ch.start_think(text, take_stopped)
    live_reply(ch, nil, Machine.board_millis)
  ensure
    ch&.finish(hushed: @hushed)
  end

  # The reply to a talk, with body the message that ended the recording.
  # "heard" comes when the speech ended. The speech may come before the LLM
  # has written the code, so the nui speaks while the rest is on its way.
  def live_reply(ch, body, stopped)
    said = false
    @pumping = ch
    while true
      reply = body || next_message(ch, !said, true)
      body = nil
      return nil unless reply
      # The server heard the end, and the recording has stopped already.
      next if reply["cancel"]
      if reply["heard"]
        @turn = reply["turn"]
        next
      end
      puts "nui: #{reply['partial'] ? 'speech' : 'reply'} in #{Machine.board_millis - stopped}ms after the end"
      break unless reply["partial"]
      speak(reply["speech"])
      return nil if @hushed
      said = true
    end
    if reply["error"]
      puts "nui: server error #{reply['error']}"
      speak(SORRY) unless said
      return nil
    end
    reply["said"] = said
    reply
  ensure
    @pumping = nil
  end

  # Streams the microphone until the server sends a message, a tap, or max
  # bytes. Returns how it ended, the message, and the bytes sent.
  def stream_mic(ch, max)
    sent = 0
    while sent < max
      # The chime could pass for a tap until it ends.
      return ["tap", nil, sent] if !chiming? && @imu.tapped?
      body = ch.poll
      return ["server", body, sent] if body
      pcm = @mic.read(CHUNK_BYTES)
      if pcm.empty?
        sleep_ms(10)
      else
        ch.audio(pcm)
        sent += pcm.bytesize
      end
    end
    ["max", nil, sent]
  end

  # For listen in the code: rings the start chime and asks the server what the
  # speaker says. Returns the choice, or the transcript without choices, and
  # nil if nothing was heard. A tap ends it there, for a room too noisy to hear
  # the end, and the server hears the speech until the tap.
  # mode is "number" or "word" to hear that, or nil. start is the kana that a
  # word should start with.
  # With other, what was heard is the answer when it was none of the choices.
  def hear(choices, seconds, mode, start = nil, other = false)
    # The answer could contain the wake word, which would start another talk.
    reply = wake_paused { WiFiPower.awake { hear_reply(choices, seconds, mode, start) } }
    if reply.nil? || reply["error"]
      nil
    elsif choices && (reply["choice"] || !other)
      reply["choice"]
    elsif mode
      reply[mode]
    else
      reply["transcript"].to_s.empty? ? nil : reply["transcript"]
    end
  end

  def hear_reply(choices, seconds, mode, start = nil)
    # Keeps what is said over the chime, as in run.
    discard_recorded
    speaking { Voice.chime(START_CHIME) }
    ch = open_channel
    request = {}
    request["choices"] = choices if choices
    request["mode"] = mode if mode
    request["start"] = start if start
    # What the code said before it listened, shown before the answer. Kept
    # until the call has gone out, so that a failed connection loses none.
    request["said"] = @said unless @said.empty?
    ch.start_hear(@mic.rate, request)
    @said = [] if request["said"]
    max = @mic.rate * 2 * seconds
    ended, body, sent = stream_mic(ch, max)
    stopped = Machine.board_millis
    # A tap during the TLS handshake comes before anything was sent.
    unless body
      sent = send_rest(sent, recorded_bytes(max)) { |pcm| ch.audio(pcm) }
      ch.end_audio(ended)
    end
    puts "nui: listened for #{sent} bytes, ended by #{ended}#{@mic.overflowed? ? ', overflowed' : ''}"
    # After "cancel", the answer is still to come.
    reply = body && !body["cancel"] ? body : next_message(ch)
    puts "nui: heard #{reply.inspect} in #{Machine.board_millis - stopped}ms after the end"
    reply
  ensure
    ch&.finish
  end

  # The silence before the filler after the given number of them.
  def filler_gap(fillers)
    FILLER_GAPS_MS[fillers] || 3000 + rand(2001)
  end

  # Waits for the next message. With thinking, the nui says that it is
  # thinking while it waits, first one of `first` and then of STILL.
  # With stoppable, a tap stops the reply (hush) and it returns nil.
  def next_message(ch, thinking = false, stoppable = false, first = THINKING, timeout_ms = REPLY_TIMEOUT_MS,
                   late_ms = LATE_TAP_MS)
    waiting = Machine.board_millis
    quiet = waiting
    fillers = 0
    gap = filler_gap(fillers)
    # Before the first speech, a late tap that meant to end the speech.
    late_until = thinking ? waiting + late_ms : waiting
    until (body = ch.poll)
      # Read even when too early, so that a late tap is dropped.
      if stoppable && @imu.tapped? && Machine.board_millis >= late_until
        hush
        return nil
      end
      now = Machine.board_millis
      raise "no reply in #{timeout_ms}ms" if now - waiting > timeout_ms
      if thinking && now - quiet > gap
        words = fillers == 0 ? first : STILL
        speak(words[rand(words.size)])
        return nil if @hushed
        fillers += 1
        gap = filler_gap(fillers)
        quiet = Machine.board_millis
      end
      sleep_ms(20)
    end
    body
  end

  # Sends what was said before the tap and still waits in the buffer, such as
  # the speech during the TLS handshake, up to `upto` bytes in all.
  def send_rest(sent, upto)
    while sent < upto
      bytes = [CHUNK_BYTES, upto - sent].min
      pcm = @mic.read(bytes)
      break if pcm.empty?
      yield pcm
      sent += pcm.bytesize
      break if pcm.bytesize < bytes
    end
    sent
  end

  # The bytes recorded since the chime until now, at most max. Over TLS the
  # nui sends only a little faster than it records, so after a tap that came
  # during the handshake, sending until the buffer was empty took up to 8s.
  def recorded_bytes(max)
    # 32 bytes a millisecond at 16kHz, which keeps the samples whole.
    [(Machine.board_millis - @recording_since) * (@mic.rate * 2 / 1000), max].min
  end

  def respond(reply)
    puts "nui: #{reply['transcript']} -> #{reply['speech']}"
    speak(reply["speech"]) unless reply["said"]
    return if @hushed
    if reply["stop"]
      Runner.stop
      end_skills("stopped")
    end
    start_code(reply["transcript"].to_s, reply, true) if reply["code"]
  end

  # The code runs next to this loop. fixable is whether the LLM writes it again
  # when it fails: true, false for a code of the server's own, or :rewritten for
  # one that it wrote again already, so that a code that keeps failing does not
  # keep calling the LLM.
  def start_code(transcript, reply, fixable)
    send_said
    @skills&.code_starts
    wait_for_skills
    return if @hushed
    fetch_missing_skills(reply["skills"])
    return if @hushed
    @code_turn = @turn
    @web_searches = 0
    @transcript = transcript
    @fixable = fixable
    puts "nui: running the code for #{reply['seconds'].inspect}s"
    # Stopped here and not by start, so that the skills of the code before are
    # not taken for those of this one.
    Runner.stop
    end_skills("stopped")
    error = Runner.start(reply["code"], reply["seconds"])
    code_failed(error) if error
  end

  def code_failed(error)
    puts "nui: #{error}"
    # The skill did not come: the code is not what is wrong.
    return if error.include?(Skill::MISSING)
    return unless @fixable
    timeout = timeout?(error)
    # The LLM would see only the call of the skill, not what is wrong in it.
    return speak(timeout ? SKILL_TIMEOUT : SKILL_FAILED) if Runner.failed_in_skill?
    return speak(NOT_REWRITTEN) if @fixable == :rewritten
    fixed = fix(@transcript, Runner.code, error, timeout ? REWRITING_TIMEOUT : REWRITING)
    return if @hushed
    return speak(NOT_REWRITTEN) unless fixed && fixed["code"]
    start_code(@transcript, fixed, :rewritten)
  end

  # Does what the code asks for, and fixes the code once it fails.
  def tend_code
    # Looked at first: a skill that asks for something has started before it.
    asked = DeviceRequest.pending?
    # Of a code that this one replaced: what it said has been sent.
    tell_ended_skills if Runner.running?
    tell_started_skills
    serve_request if asked
    think_again if @think
    error = Runner.poll
    end_skills(result_of(error), error) unless Runner.running?
    # Not after a tap stopped the code, so that listening starts at once.
    send_said unless @hushed || Runner.running?
    code_failed(error) if error
  rescue => e
    puts "nui: #{e.message} (#{e.class})"
  end

  # The time the code waited for it does not count for the code's time limit,
  # also the time before it, while the nui was talking.
  def serve_request
    DeviceRequest.serve do |kind, *args|
      case kind
      when :chime then chime(Chime::NUMBER)
      when :say
        speak(args[0])
        if @hushed
          stop_hushed_code
        elsif @said.size < MAX_SAID
          @said << args[0]
        end
      when :listen then hear(args[0], args[1], args[2], args[3], args[4])
      when :ask then answer(args[0])
      when :web_search
        found = web_search_for(args[0], args[1], args[2], args[3])
        stop_hushed_code if @hushed
        found
      when :accept_proposal then accept_proposal(args[0])
      when :answer_question then answer_question(args[0], args[1])
      when :delete_skill then delete_skill(args[0])
      when :touched then @touch&.touched? || false
      when :tap_count then Tap.count_on(@imu, args[0], args[1])
      when :think then @think = args[0]
      end
    end
  ensure
    Runner.waited(Machine.board_millis - DeviceRequest.asked_at)
  end

  # A tap stopped the nui while it did what the code asked for, so the code
  # stops too, and the turn that cut off is the code's.
  def stop_hushed_code
    Runner.stop
    end_skills("stopped")
    @stopped_turn = @code_turn
  end

  def chime(number)
    speaking { Voice.chime(number) }
  rescue Voice::Error => e
    puts "nui: chime: #{e.message}"
  end

  # The code ended itself with think: the nui replies to the text as to speech.
  # Not named think or ask, which are the code's own in nui/device.rb.
  def think_again
    text = @think
    @think = nil
    Runner.stop
    # The skill that called think has done what it does.
    end_skills("done")
    send_said
    WiFiPower.awake do
      reply = think_live(text)
      respond(reply) if reply
    end
  rescue => e
    puts "nui: think: #{e.message} (#{e.class})"
    speak(SORRY)
  end

  # Sends what the code said after its last listen, once it has ended or is
  # replaced, for the dashboard. Lost if the server cannot be reached.
  def send_said
    tell_started_skills
    unless @said.empty?
      said = @said
      @said = []
      WiFiPower.awake { open_channel.tell("said", { "said" => said }) }
    end
    tell_ended_skills
  rescue => e
    puts "nui: said: #{e.message} (#{e.class})"
  end

  # The code has ended: takes how its skills went, for tell_ended_skills. Those
  # that had not returned went as `result` says. Called on every turn of the
  # loop while no code runs.
  def end_skills(result, error = nil)
    ended = @skills&.take_ended(result, result == "error" ? error : nil)
    # Those of a code before that are still here could not be sent.
    @ended_skills = ended if ended
  end

  # How the skills that had not returned went, by what Runner.poll gave as the
  # code ended. An exception of the code itself was not theirs, as Skill.run
  # tells the cache of those.
  def result_of(error)
    return "stopped" if error.nil?
    return "timeout" if timeout?(error)
    error.end_with?(Runner::IN_TASK) ? "error" : "stopped"
  end

  # Whether Runner.poll says that the code ran too long.
  def timeout?(error)
    error.start_with?("Timeout:")
  end

  # Tells the server how the skills of the code went, to make them better. Lost
  # if the server cannot be reached.
  def tell_ended_skills
    while (skill = @ended_skills.shift)
      WiFiPower.awake { open_channel.tell("skill.ended", skill) } unless WiFiPower.lost?
    end
  rescue => e
    puts "nui: skill.ended: #{e.message} (#{e.class})"
  end

  # Tells the server which skills the code has started, for the dashboard. Lost
  # if the server cannot be reached.
  def tell_started_skills
    while (skill = @skills&.take_started)
      WiFiPower.awake { open_channel.tell("skill.started", skill) } unless WiFiPower.lost?
    end
  rescue => e
    puts "nui: skill.started: #{e.message} (#{e.class})"
  end

  # The LLM's short answer to the code's question, or nil.
  def answer(question)
    WiFiPower.awake do
      reply = open_channel.request("ask", { "question" => question })
      reply ? reply["answer"] : nil
    end
  rescue => e
    puts "nui: ask: #{e.message} (#{e.class})"
    nil
  end

  # What the server found on the web for the code, as an Array of Hashes, or nil.
  # It takes long, so the nui says that it is looking, and a tap stops it and
  # the code.
  # Not named web_search, which is the code's own in nui/device.rb.
  def web_search_for(question, fields, count, no_repeat)
    if @web_searches >= MAX_WEB_SEARCHES
      puts "nui: web_search: more than #{MAX_WEB_SEARCHES} in one code"
      return nil
    end
    @web_searches += 1
    params = { "question" => question, "count" => count, "no_repeat" => no_repeat }
    params["fields"] = fields if fields
    WiFiPower.awake do
      ch = open_channel
      begin
        ch.start_web_search(params)
        # Read while the nui speaks, as in live_reply.
        @pumping = ch
        reply = next_message(ch, true, true, SEARCHING, WEB_SEARCH_TIMEOUT_MS)
        puts "nui: web_search: #{reply['error']}" if reply && reply["error"]
        reply ? reply["items"] : nil
      ensure
        @pumping = nil
        ch.finish(hushed: @hushed)
      end
    end
  rescue => e
    puts "nui: web_search: #{e.message} (#{e.class})"
    nil
  end

  # Whether the server accepted the proposal and started making the skill.
  def accept_proposal(id)
    WiFiPower.awake do
      reply = open_channel.request("skill.accept_proposal", { "id" => id }, ACCEPT_TIMEOUT_MS)
      accepted = reply ? reply["accepted"] == true : false
      @job_watch.start if accepted
      accepted
    end
  rescue => e
    puts "nui: skill.accept_proposal: #{e.message} (#{e.class})"
    # The connection may be dead unseen: the check opens another.
    @link.drop("no answer")
    @job_watch.check(id)
    nil
  end

  # Whether the server took the answer to its question about the skill.
  def answer_question(id, answer)
    WiFiPower.awake do
      reply = open_channel.request("skill.answer_question", { "id" => id, "answer" => answer })
      reply ? reply["accepted"] == true : false
    end
  rescue => e
    puts "nui: skill.answer_question: #{e.message} (#{e.class})"
    false
  end

  # Whether the server deleted the skill.
  def delete_skill(name)
    WiFiPower.awake do
      reply = open_channel.request("skill.delete", { "name" => name })
      reply ? reply["deleted"] == true : false
    end
  rescue => e
    puts "nui: skill.delete: #{e.message} (#{e.class})"
    false
  end

  # Says that the skill the server made is done, once it is, and runs the
  # server's code that asks what is not clear about it. Not while a code runs,
  # which may speak or listen.
  def tend_skill_job
    return if Runner.running? || WiFiPower.lost?
    news = @job_watch.tend
    return unless news
    puts "nui: skill job: #{news['speech'] || 'a question'}"
    notice(news["speech"]) if news["speech"]
    return unless news["code"]
    start_code("", news, false)
    # The code is of no turn that a tap could stop.
    @code_turn = nil
  end

  # The code written again by the LLM, as a reply, or nil. The nui says `words`
  # while it waits, and a tap stops it.
  def fix(transcript, code, error, words)
    WiFiPower.awake do
      ch = open_channel
      begin
        ch.start_fix({ "transcript" => transcript, "code" => code, "error" => error })
        # Read while the nui speaks, as in live_reply.
        @pumping = ch
        speak(words)
        # A tap late for `words` stops it too, as one during them does.
        reply = @hushed ? nil : next_message(ch, true, true, THINKING, REPLY_TIMEOUT_MS, 0)
        puts "nui: fix: #{reply['error']}" if reply && reply["error"]
        reply
      ensure
        @pumping = nil
        ch.finish(hushed: @hushed)
        # The turn that the tap cut off is the code's.
        @stopped_turn = @code_turn if @hushed
      end
    end
  rescue => e
    puts "nui: fix: #{e.message} (#{e.class})"
    nil
  end

  # The skills that the reply's code runs and are still coming, fetched since
  # the reply came. A tap stops the wait, and the code with it.
  def wait_for_skills
    return unless @skills&.fetching?
    waiting = Machine.board_millis
    while @skills.fetching?
      if @imu.tapped?
        hush
        return
      end
      if Machine.board_millis - waiting > SKILL_WAIT_MS
        puts "nui: skills still coming after #{SKILL_WAIT_MS}ms"
        return
      end
      @link.pump
      sleep_ms(10)
    end
    puts "nui: waited #{Machine.board_millis - waiting}ms for the skills"
  end

  # Fetches once more the skills of the reply that did not come, as when the
  # server closed the connection right after the reply. Opens a connection for
  # it, as no other may be open.
  def fetch_missing_skills(refs)
    return if @skills.nil? || refs.nil? || @skills.fetching?
    @skills.learn(refs)
    return unless @skills.fetching?
    puts "nui: fetching the missing skills again"
    WiFiPower.awake do
      @skills.fetch(@link.connection)
      wait_for_skills
    end
  rescue => e
    # The code still starts, and Skill.run tells what is missing.
    puts "nui: skills: #{e.message} (#{e.class})"
  end

  # Reads what comes while the nui speaks: the reply on the open channel, and
  # the skills on their way, so that they have come when the speech ends.
  def pump_while_speaking
    if @pumping
      @pumping.pump
    elsif @skills&.fetching?
      @link.pump
    end
  rescue => e
    puts "nui: while speaking: #{e.message} (#{e.class})"
  end

  # A tap while it speaks stops the nui at once, and the relay board with it
  # (Voice.stop sends "$"). The rest of the reply and its code are dropped, and
  # the nui listens, as the tap was to say something. A tap in the pause before
  # it counts too, as speaking clears the taps.
  def speak(kana)
    return if kana.to_s.empty? || @hushed
    return hush if @imu.tapped?
    speaking do
      Voice.start(kana)
      started = Machine.board_millis
      while Voice.speaking? && Machine.board_millis - started < Voice::TIMEOUT_MS
        if @imu.tapped?
          hush
          break
        end
        pump_while_speaking
        sleep_ms(10)
      end
      # Raises if the ATMC071 has not answered, or did not like the kana.
      Voice.wait(0) unless @hushed
    end
  rescue Voice::Error => e
    puts "nui: could not say #{kana.inspect}: #{e.message}"
  end

  # Says what is not part of a talk, such as NO_WIFI. A tap stops it like any
  # speech, but does not mark the last turn as cut off, as it was said in full.
  def notice(kana)
    stopped = @stopped_turn
    speak(kana)
    @stopped_turn = stopped
  end

  # Code from an earlier talk goes on: only the code's own say stops it
  # (serve_request).
  def hush
    puts "nui: stopped by a tap"
    Voice.stop
    @hushed = true
    @stopped_turn = @turn
    nil
  end

  # The speaker shakes the head, so a tap needs a harder hit while it plays,
  # and the nui's own voice must not pass for the wake word.
  def speaking
    @imu.tap_threshold_mg = Board::TAP_THRESHOLD_SPEAKING_MG
    wake_paused { yield }
  ensure
    @imu.tap_threshold_mg = Board::TAP_THRESHOLD_MG
    @imu.clear_taps
  end

  # Rings the start chime and returns at once. The caller has paused the wake
  # word, and calls finish_chime in the end.
  def start_chime
    @chime_at = Machine.board_millis
    @imu.tap_threshold_mg = Board::TAP_THRESHOLD_SPEAKING_MG
    Voice.start_chime(START_CHIME)
  end

  # Whether the start chime still rings. Finishes it once it has ended.
  def chiming?
    return false unless @chime_at
    return true if Voice.speaking? && Machine.board_millis - @chime_at < CHIME_TIMEOUT_MS
    finish_chime
    false
  end

  # Waits until the start chime has ended, and hears taps again. A chime that
  # failed does not end the talk, which has started.
  def finish_chime
    return unless @chime_at
    left = CHIME_TIMEOUT_MS - (Machine.board_millis - @chime_at)
    @chime_at = nil
    begin
      Voice.wait(left > 0 ? left : 0)
    rescue Voice::Error => e
      puts "nui: chime: #{e.message}"
    end
    @imu.tap_threshold_mg = Board::TAP_THRESHOLD_MG
    @imu.clear_taps
  end

  # What starts a talk now, or nil: "tap", also for one that stopped the nui
  # as it spoke, or "wake_word".
  def talk_starter
    return "tap" if @hushed || @imu.tapped?
    "wake_word" if woken?
  end

  # Whether the wake word was heard since the last check.
  def woken?
    return false unless @wake&.heard?
    puts "nui: heard #{@wake.word.inspect}"
    true
  end

  def wake_paused
    return yield unless @wake
    @wake.paused { yield }
  end

  # Drops what the microphone recorded before the chime.
  # In C, as the 30s buffer is full after a while, and reading it out from
  # Ruby took up to 300 strings.
  def discard_recorded
    @mic.clear
    @mic.overflowed?
    @recording_since = Machine.board_millis
  end
end

# The relay board has no accelerometer, so it does not start the shell upside down.
if relay_board
  RelayBoard.open_voice(config)
  if Network::WiFi.initialized? && Network::WiFi.link_connected?
    RelayBoard.new(config).run
  else
    puts "relay board: no Wi-Fi, starting the shell"
    begin
      Voice.reset
      Voice.say("わいふぁいに/つながっていません。")
    rescue Voice::Error
    end
  end
else
  imu = Imu.new
  begin
    Voice.reset
    Voice.volume = Board::VOICE_VOLUME
  rescue Voice::Error => e
    puts "nui: could not set the volume: #{e.message}"
  end
  # Shows how the nui stands, as the shell is for when it starts upside down.
  puts "nui: acceleration #{imu.acceleration.inspect} mg"
  if imu.upside_down?
    puts "nui: started upside down, starting the shell"
  elsif !config
    puts "nui: no /etc/nui.json, starting the shell"
  elsif !(Network::WiFi.initialized? && Network::WiFi.link_connected?)
    puts "nui: no Wi-Fi, starting the shell"
    begin
      Voice.say("わいふぁいに/つながっていません。")
    rescue Voice::Error
    end
  else
    stick = begin
      Lightstick.new
    rescue => e
      puts "nui: no lightstick: #{e.message}"
      nil
    end
    # Says it all on the relay board too, with "relay_to" in /etc/nui.json, or
    # on the gateway's computer.
    begin
      Voice.relay = VoiceRelay.from(config)
    rescue => e
      puts "nui: no relay: #{e.message} (#{e.class})"
    end
    Nui.new(config, imu, stick).run
  end
end
