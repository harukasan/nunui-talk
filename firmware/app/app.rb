# nunui: talk to the nui, and the nui answers with code to run.
# Tap the head to start talking, and tap again (or wait MAX_SECONDS) to send it.
# With "live_path" in /etc/nui.json, the server also hears when the speech ends.
require "gpio"
require "machine"
require "json"
require "network"
load "/home/nui/board.mrb"
load "/home/nui/stream_post.mrb"
load "/home/nui/tls.mrb"
load "/home/nui/voice.mrb"
load "/home/nui/imu.mrb"
load "/home/nui/lightstick.mrb"
load "/home/nui/device.mrb"
load "/home/nui/runner.mrb"
load "/home/nui/live_socket.mrb"

class Nui
  MAX_SECONDS = 30
  CHUNK_BYTES = 3200 # 100ms at 16kHz
  START_CHIME = 1
  REPLY_TIMEOUT_MS = 30_000
  SORRY = "ごめんね、うまく/きこえなかった。"

  def initialize(config, imu, stick)
    @host = config["host"]
    @port = config["port"]
    @talk_path = config["talk_path"] || "/v1/talk"
    @live_path = config["live_path"]
    @ssl_context = TLS.context(config)
    @imu = imu
    @stick = stick
    @mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, gain: Board::MIC_GAIN,
                      buffer_bytes: Board::MIC_BUFFER_BYTES).start
  end

  def run
    puts "nui: ready (server #{@ssl_context ? 'https' : 'http'}://#{@host}:#{@port}#{@live_path || @talk_path})"
    while true
      until @imu.tapped?
        @stick&.poll
        tend_code
        sleep_ms(20)
      end
      WiFiPower.awake do
        begin
          # The chime would be recorded, and its sound shakes the head, so let it end first.
          speaking { Voice.chime(START_CHIME) }
          reply = @live_path ? talk_live : talk
          respond(reply) if reply
        rescue => e
          puts "nui: #{e.message} (#{e.class})"
          say(SORRY)
        end
      end
      @imu.clear_taps
    end
  end

  # Streams the microphone to the server until the next tap.
  def talk
    discard_recorded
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
    sent = send_rest(sent, max) { |pcm| post.write(pcm) }
    stopped = Machine.board_millis
    puts "nui: connected in #{started_at - connecting}ms, sent #{sent} bytes in #{stopped - started_at}ms#{@mic.overflowed? ? ', overflowed' : ''}"
    status, body = post.finish
    puts "nui: response #{status} in #{Machine.board_millis - stopped}ms after the tap"
    unless status == 200
      puts "nui: server returned #{status} #{body}"
      say(SORRY)
      return nil
    end
    JSON.parse(body)
  end

  # Streams the microphone over a WebSocket. The server replies when it hears
  # the speech end, so the second tap only ends it early.
  def talk_live
    discard_recorded
    connecting = Machine.board_millis
    ws = LiveSocket.open(@host, @port, "#{@live_path}?rate=#{@mic.rate}", @ssl_context)
    sent = 0
    max = @mic.rate * 2 * MAX_SECONDS
    started_at = Machine.board_millis
    ended = "max"
    body = nil
    while sent < max
      if @imu.tapped?
        ended = "tap"
        break
      end
      body = ws.poll
      if body
        ended = "server"
        break
      end
      pcm = @mic.read(CHUNK_BYTES)
      if pcm.empty?
        sleep_ms(10)
      else
        ws.send_binary(pcm)
        sent += pcm.bytesize
      end
    end
    stopped = Machine.board_millis
    unless body
      sent = send_rest(sent, max) { |pcm| ws.send_binary(pcm) }
      ws.send_text("end")
    end
    puts "nui: connected in #{started_at - connecting}ms, sent #{sent} bytes in #{stopped - started_at}ms, " \
         "ended by #{ended}#{@mic.overflowed? ? ', overflowed' : ''}"
    # The speech may come first, before the LLM has written the code, so the
    # nui speaks while the rest of the reply is on its way.
    said = false
    while true
      reply = JSON.parse(body || next_message(ws))
      body = nil
      puts "nui: #{reply['partial'] ? 'speech' : 'reply'} in #{Machine.board_millis - stopped}ms after the end"
      break unless reply["partial"]
      say(reply["speech"])
      said = true
    end
    if reply["error"]
      puts "nui: server error #{reply['error']}"
      say(SORRY) unless said
      return nil
    end
    reply["said"] = said
    reply
  ensure
    ws&.finish
  end

  def next_message(ws)
    waiting = Machine.board_millis
    until (body = ws.poll)
      raise "no reply in #{REPLY_TIMEOUT_MS}ms" if Machine.board_millis - waiting > REPLY_TIMEOUT_MS
      sleep_ms(20)
    end
    body
  end

  # Sends what was said before the tap and still waits in the buffer, such as
  # the speech during the TLS handshake. It goes out faster than it was recorded.
  def send_rest(sent, max)
    while sent < max
      pcm = @mic.read(CHUNK_BYTES)
      break if pcm.empty?
      yield pcm
      sent += pcm.bytesize
      break if pcm.bytesize < CHUNK_BYTES
    end
    sent
  end

  def respond(reply)
    puts "nui: #{reply['transcript']} -> #{reply['speech']}"
    say(reply["speech"]) unless reply["said"]
    Runner.stop if reply["stop"]
    start_code(reply["transcript"].to_s, reply, true) if reply["code"]
  end

  # The code runs next to this loop. Only the first failure is sent to /v1/fix,
  # so that a code that keeps failing does not keep calling the LLM.
  def start_code(transcript, reply, fixable)
    @transcript = transcript
    @fixable = fixable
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

  # Plays the chimes that the code asks for, and fixes the code once it fails.
  def tend_code
    speaking { Chime.play_requested } if Chime.requested?
    error = Runner.poll
    code_failed(error) if error
  rescue => e
    puts "nui: #{e.message} (#{e.class})"
  end

  def fix(transcript, code, error)
    post = StreamPost.new(@host, @port, "/v1/fix", "application/json", ssl_context: @ssl_context)
    post.write(JSON.generate({ "transcript" => transcript, "code" => code, "error" => error }))
    status, body = post.finish
    status == 200 ? JSON.parse(body) : nil
  end

  def say(kana)
    return if kana.to_s.empty?
    speaking { Voice.say(kana) }
  rescue Voice::Error => e
    puts "nui: could not say #{kana.inspect}: #{e.message}"
  end

  # The speaker shakes the head, so a tap needs a harder hit while it plays.
  def speaking
    @imu.tap_threshold_mg = Board::TAP_THRESHOLD_SPEAKING_MG
    yield
  ensure
    @imu.tap_threshold_mg = Board::TAP_THRESHOLD_MG
    @imu.clear_taps
  end

  # Drops what the microphone recorded before the tap.
  def discard_recorded
    while @mic.read(CHUNK_BYTES).bytesize == CHUNK_BYTES
    end
    @mic.overflowed?
  end
end

imu = Imu.new
begin
  Voice.reset
  Voice.volume = Board::VOICE_VOLUME
rescue Voice::Error => e
  puts "nui: could not set the volume: #{e.message}"
end
if imu.upside_down?
  puts "nui: started upside down, starting the shell"
elsif !File.exist?("/etc/nui.json")
  puts "nui: /etc/nui.json does not exist, starting the shell"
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
  Nui.new(JSON.parse(File.open("/etc/nui.json", "r") { |f| f.read }), imu, stick).run
end
