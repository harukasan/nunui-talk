# nunui: talk to the nui, and the nui answers with code to run.
# Tap the head (or say the wake word, see nui/wake.rb) to start talking, and
# tap again (or wait MAX_SECONDS) to send it.
# With "live_path" in /etc/nui.json, the server also hears when the speech ends.
# With "rpc_path", the talks and the calls that the code makes go over ぬいRPC
# (nui/link.rb), on one connection that stays open while the nui goes on
# calling. Both lines look the same to this loop (nui/channel.rb).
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
  require "nui/stream_post"
  require "nui/tls"
  require "nui/imu"
  require "nui/lightstick"
  require "nui/touch_pad"
  require "nui/device"
  require "nui/runner"
  require "nui/live_socket"
  require "nui/link"
  require "nui/channel"
  require "nui/wake"
  require "nui/console"
  require "nui/self_test"
end

class Nui
  MAX_SECONDS = 30
  CHUNK_BYTES = 3200 # 100ms at 16kHz
  START_CHIME = 1
  # What the nui says while it waits for the LLM, so that the speaker knows it
  # is thinking: one of THINKING first, then of STILL. FILLER_GAPS_MS are the
  # silences before the first ones, and after them each is 3 to 5s at random.
  # A short reply such as to こんにちは comes within 3s, so the first waits longer.
  THINKING = ["うーんと。", "かんがえちゅう。", "ちょっと/まってね。", "えーっとね。", "どうしよーかな。"]
  STILL = ["もうちょっと/まってね。", "いま/かんがえてるよ。", "もうすこしだよ。", "うーん、まだかなー。"]
  FILLER_GAPS_MS = [3500, 3000, 5000, 5000]
  # Said when the nui is ready, after it starts.
  READY = "じゅんび/できたよ。あたまを/ぽんって/してね。"
  # Said in place of READY and WIFI_BACK when it is connected through the
  # gateway (gateway/ in this repository).
  GATEWAY_READY = "げーとうぇいに/つながったよ。あたまを/ぽんって/してね。"
  GATEWAY_BACK = "げーとうぇいに/つながったよ。"
  # The most lines of say kept for the server at once.
  MAX_SAID = 100
  REPLY_TIMEOUT_MS = 30_000
  SORRY = "ごめんね、うまく/きこえなかった。"
  # Said to a tap while the Wi-Fi is lost.
  NO_WIFI = "わいふぁいに/つながっていないよ。"
  # Said when the Wi-Fi is back.
  WIFI_BACK = "わいふぁいに/つながったよ。"
  # A tap this soon after the speech ended is one meant to end it, which came
  # a little late, and does not stop the reply.
  LATE_TAP_MS = 1500
  # When a timer is up, the nui rings RING_CHIMES chimes and says the timers'
  # names, again and again with RING_GAP_MS between, in which it hears the wake
  # word. It gives up when no one has stopped it for RING_MAX_MS.
  RING_CHIMES = 3
  RING_GAP_MS = 1500
  RING_MAX_MS = 5 * 60 * 1000
  # Taps this soon after the one that stopped the ringing belong to it
  # (ぽんぽん), and do not start a talk.
  RING_SETTLE_MS = 1000

  def initialize(config, imu, stick)
    @config = config
    @host = config["host"]
    @port = config["port"]
    @talk_path = config["talk_path"] || "/v1/talk"
    @live_path = config["live_path"]
    @ssl_context = TLS.context(config)
    # Closed after rpc_idle seconds without a call.
    @link = if config["rpc_path"]
      Link.new(@host, @port, Link.path(config["rpc_path"]), @ssl_context, idle_ms: (config["rpc_idle"] || 60) * 1000)
    end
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
    # The server's id of the last turn on /v1/live, and of the one that a tap
    # cut off, which the next talk tells the server so that it does not take
    # the turn as said in full.
    @turn = nil
    @stopped_turn = nil
    # What the code said with say, until it goes to the server with the next
    # listen, or when the code ends.
    @said = []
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
    puts "nui: ready (server #{@ssl_context ? 'https' : 'http'}://#{@host}:#{@port}#{@live_path || @talk_path}" \
         "#{@link ? ", rpc #{@config['rpc_path']}" : ''})"
    # A shake while it started is no tap to stop READY.
    @imu.clear_taps
    speak(ESPNow.on_gateway? ? GATEWAY_READY : READY)
    while true
      woken = false
      until @hushed || @imu.tapped? || (woken = woken?)
        return if interrupted?
        tend_hand
        tend_timers
        # The code waits while a timer rings, so that a tap means the timer.
        tend_code unless @ringing
        tend_link
        tend_wifi
        tend_console
        sleep_ms(20)
      end
      # Before the branch: a tap that stopped NO_WIFI would else keep it set,
      # and the loop above would not wait for the next tap.
      @hushed = false
      if @ringing
        # A tap only stops the ringing. The wake word starts a talk too.
        stop_ringing(woken ? "the wake word" : "a tap")
        next unless woken
      end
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
              speaking { Voice.chime(START_CHIME) }
              reply = @link || @live_path ? talk_live : talk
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
    @link&.drop("shell")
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

  # Rings the timers whose time is up (Timer in nui/device.rb), one round a
  # turn, so that the loop goes on between the rounds.
  def tend_timers
    names = Timer.take_due
    if names
      puts "nui: timer up: #{names.join(', ')}"
      @ringing = @ringing ? @ringing + names : names
      @rang_at = Machine.board_millis
      @next_ring = @rang_at
      # For the dashboard, once and not on each round.
      i = 0
      while i < names.size && @said.size < MAX_SAID
        @said << timer_line(names[i])
        i += 1
      end
    end
    return unless @ringing
    now = Machine.board_millis
    if now - @rang_at > RING_MAX_MS
      puts "nui: no one stopped the timer in #{RING_MAX_MS / 1000}s"
      @ringing = nil
    elsif now >= @next_ring
      if ring_once(@ringing)
        stop_ringing("a tap")
      else
        @next_ring = Machine.board_millis + RING_GAP_MS
      end
    end
  end

  def timer_line(name)
    "#{name}の/たいまーだよ。"
  end

  def stop_ringing(by)
    puts "nui: timer stopped by #{by} after #{Machine.board_millis - @rang_at}ms"
    @ringing = nil
    return if by != "a tap"
    sleep_ms(RING_SETTLE_MS)
    @imu.clear_taps
  end

  # RING_CHIMES chimes, and then a line for each of the timers' names, as all
  # in one line could be longer than the ATMC071 takes. A tap stops it at once.
  # Whether it was tapped.
  def ring_once(names)
    tapped = false
    speaking do
      i = 0
      while i < RING_CHIMES && !tapped
        Voice.start_chime(Chime::NUMBER)
        tapped = tapped_while_speaking?
        i += 1
      end
      i = 0
      while i < names.size && !tapped
        tapped = say_timer(names[i])
        i += 1
      end
      Voice.stop if tapped
    end
    tapped
  rescue Voice::Error => e
    puts "nui: could not ring: #{e.message}"
    false
  end

  # Says whose time is up, or without the name when the ATMC071 cannot read
  # it, so that the other timers are still said. Whether it was tapped.
  def say_timer(name)
    begin
      Voice.start(timer_line(name))
      return tapped_while_speaking?
    rescue Voice::Error => e
      puts "nui: could not say #{name.inspect}: #{e.message}"
    end
    Voice.start("たいまーだよ。")
    tapped_while_speaking?
  end

  # Chime.ring_until_tap in the code.
  def ring_until_tap(seconds)
    started = Machine.board_millis
    while Machine.board_millis - started < seconds * 1000
      tapped = ring_once([])
      quiet = Machine.board_millis
      while !tapped && Machine.board_millis - quiet < RING_GAP_MS
        tapped = @imu.tapped?
        sleep_ms(20)
      end
      if tapped
        sleep_ms(RING_SETTLE_MS)
        @imu.clear_taps
        return true
      end
    end
    false
  end

  # Closes the ぬいRPC connection once it has been idle, and notices when the
  # server has closed it.
  def tend_link
    @link&.tend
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

  # Streams the microphone to the server until the next tap.
  def talk
    connecting = Machine.board_millis
    post = StreamPost.new(@host, @port, @talk_path, "audio/pcm; rate=#{@mic.rate}; channels=1", ssl_context: @ssl_context)
    sent = 0
    max = @mic.rate * 2 * MAX_SECONDS
    started_at = Machine.board_millis
    while sent < max && !@imu.tapped?
      pcm = @mic.read(CHUNK_BYTES)
      if pcm.empty?
        sleep_ms(10)
      else
        post.write(pcm)
        sent += pcm.bytesize
      end
    end
    sent = send_rest(sent, recorded_bytes(max)) { |pcm| post.write(pcm) }
    stopped = Machine.board_millis
    puts "nui: connected in #{started_at - connecting}ms, sent #{sent} bytes in #{stopped - started_at}ms#{@mic.overflowed? ? ', overflowed' : ''}"
    status, body = post.finish
    # Nothing was said while it waited, so a tap then stops nothing.
    @imu.clear_taps
    puts "nui: response #{status} in #{Machine.board_millis - stopped}ms after the tap"
    unless status == 200
      puts "nui: server returned #{status} #{body}"
      speak(SORRY)
      return nil
    end
    JSON.parse(body)
  end

  # Streams the microphone over a WebSocket. The server replies when it hears
  # the speech end. A second tap ends it there, for a room too noisy for the
  # server to hear the end, and the server replies to the speech until the tap.
  def talk_live
    # Until heard comes, a tap cuts off no turn of the server's.
    @turn = nil
    connecting = Machine.board_millis
    ch = open_channel
    ch.start_talk(@mic.rate, take_stopped)
    max = @mic.rate * 2 * MAX_SECONDS
    started_at = Machine.board_millis
    ended, body, sent = stream_mic(ch, max)
    stopped = Machine.board_millis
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

  # The line of the next call: ぬいRPC with rpc_path, or else /v1/live and
  # /v1/hear with a socket each, and a POST for ask, fix and said.
  def open_channel
    return RpcChannel.new(@link, timeout_ms: REPLY_TIMEOUT_MS) if @link
    LiveChannel.new(@host, @port, @ssl_context, @live_path)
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
    unless @link || @live_path
      puts "nui: think needs rpc_path or live_path"
      speak(SORRY)
      return nil
    end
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
  end

  # Streams the microphone until the server sends a message, a tap, or max
  # bytes. Returns how it ended, the message, and the bytes sent.
  def stream_mic(ch, max)
    sent = 0
    while sent < max
      return ["tap", nil, sent] if @imu.tapped?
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
  def hear(choices, seconds, mode, start = nil)
    # The answer could contain the wake word, which would start another talk.
    reply = wake_paused { WiFiPower.awake { hear_reply(choices, seconds, mode, start) } }
    if reply.nil? || reply["error"]
      nil
    elsif choices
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
  # thinking while it waits, first one of THINKING and then of STILL.
  # With stoppable, a tap stops the reply (hush) and it returns nil.
  def next_message(ch, thinking = false, stoppable = false)
    waiting = Machine.board_millis
    quiet = waiting
    fillers = 0
    gap = filler_gap(fillers)
    # Before the first speech, a late tap that meant to end the speech.
    late_until = thinking ? waiting + LATE_TAP_MS : waiting
    until (body = ch.poll)
      # Read even when too early, so that a late tap is dropped.
      if stoppable && @imu.tapped? && Machine.board_millis >= late_until
        hush
        return nil
      end
      now = Machine.board_millis
      raise "no reply in #{REPLY_TIMEOUT_MS}ms" if now - waiting > REPLY_TIMEOUT_MS
      if thinking && now - quiet > gap
        words = fillers == 0 ? THINKING : STILL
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
    Runner.stop if reply["stop"]
    start_code(reply["transcript"].to_s, reply, true) if reply["code"]
  end

  # The code runs next to this loop. Only the first failure is sent to /v1/fix,
  # so that a code that keeps failing does not keep calling the LLM.
  def start_code(transcript, reply, fixable)
    send_said
    @code_turn = @turn
    @transcript = transcript
    @fixable = fixable
    # The fixed code starts the timers of the one that failed again.
    fixable ? Timer.mark : Timer.rollback
    puts "nui: running the code for #{reply['seconds'].inspect}s"
    error = Runner.start(reply["code"], reply["seconds"])
    code_failed(error) if error
  end

  def code_failed(error)
    puts "nui: #{error}"
    return unless @fixable
    fixed = fix(@transcript, Runner.code, error)
    start_code(@transcript, fixed, false) if fixed && fixed["code"]
  end

  # Does what the code asks for, and fixes the code once it fails.
  def tend_code
    serve_request if DeviceRequest.pending?
    think_again if @think
    error = Runner.poll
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
      when :ring_until_tap then ring_until_tap(args[0])
      when :say
        speak(args[0])
        if @hushed
          # The tap stopped the code's say, so the code stops too, and the
          # turn that cut off is the code's.
          Runner.stop
          @stopped_turn = @code_turn
        elsif @said.size < MAX_SAID
          @said << args[0]
        end
      when :listen then hear(args[0], args[1], args[2], args[3])
      when :ask then answer(args[0])
      when :touched then @touch&.touched? || false
      when :tap_count then Tap.count_on(@imu, args[0], args[1])
      when :think then @think = args[0]
      end
    end
  ensure
    Runner.waited(Machine.board_millis - DeviceRequest.asked_at)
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
    return if @said.empty?
    said = @said
    @said = []
    WiFiPower.awake { open_channel.tell("said", { "said" => said }) }
  rescue => e
    puts "nui: said: #{e.message} (#{e.class})"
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

  def fix(transcript, code, error)
    WiFiPower.awake do
      open_channel.request("fix", { "transcript" => transcript, "code" => code, "error" => error })
    end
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
      hush if tapped_while_speaking?
    end
  rescue Voice::Error => e
    puts "nui: could not say #{kana.inspect}: #{e.message}"
  end

  # Waits until the Voice has finished what it started, or until a tap, which
  # leaves it speaking. Whether it was tapped.
  def tapped_while_speaking?
    started = Machine.board_millis
    while Voice.speaking? && Machine.board_millis - started < Voice::TIMEOUT_MS
      return true if @imu.tapped?
      sleep_ms(10)
    end
    # Raises if the ATMC071 has not answered, or did not like the kana.
    Voice.wait(0)
    false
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
    # Says it all on the relay board too, with "relay_to" in /etc/nui.json.
    begin
      Voice.relay = VoiceRelay.from(config)
    rescue => e
      puts "nui: no relay: #{e.message} (#{e.class})"
    end
    Nui.new(config, imu, stick).run
  end
end
