# nunui: hold the button and talk, and the nui answers with code to run.
# Hold the button while booting to skip this and get the shell.
require "gpio"
require "machine"
require "json"
load "/home/nui/stream_post.mrb"
load "/home/nui/tls.mrb"
load "/home/nui/device.mrb"
load "/home/nui/runner.mrb"

class Nui
  BUTTON_PIN = 42
  MAX_SECONDS = 30
  CHUNK_BYTES = 3200 # 100ms at 16kHz
  RELEASE_MS = 200 # the button must stay released this long to end the recording

  def initialize(config)
    @host = config["host"]
    @port = config["port"]
    @talk_path = config["talk_path"] || "/v1/talk"
    @ssl_context = TLS.context(config)
    @button = GPIO.new(BUTTON_PIN, GPIO::IN | GPIO::PULL_UP)
    @mic = PDMMic.new(clk: 40, data: 41).start
  end

  def pressed?
    @button.low?
  end

  def run
    puts "nui: ready (server #{@ssl_context ? 'https' : 'http'}://#{@host}:#{@port})"
    while true
      sleep_ms(20) until pressed?
      begin
        reply = talk
        respond(reply) if reply
      rescue => e
        puts "nui: #{e.message} (#{e.class})"
      end
      sleep_ms(20) while pressed?
    end
  end

  # Streams the microphone to the server while the button is held.
  def talk
    discard_recorded
    post = StreamPost.new(@host, @port, @talk_path, "audio/pcm; rate=#{@mic.rate}; channels=1", ssl_context: @ssl_context)
    sent = 0
    max = @mic.rate * 2 * MAX_SECONDS
    started_at = Machine.board_millis
    released_at = nil
    glitches = 0
    while sent < max
      if pressed?
        glitches += 1 if released_at
        released_at = nil
      else
        released_at ||= Machine.board_millis
        break if Machine.board_millis - released_at >= RELEASE_MS
      end
      pcm = @mic.read(CHUNK_BYTES)
      if pcm.empty?
        sleep_ms(10)
      else
        post.write(pcm)
        sent += pcm.bytesize
      end
    end
    released = Machine.board_millis
    puts "nui: sent #{sent} bytes in #{released - started_at}ms, #{glitches} glitches#{@mic.overflowed? ? ', overflowed' : ''}"
    status, body = post.finish
    puts "nui: response #{status} in #{Machine.board_millis - released}ms after release"
    unless status == 200
      puts "nui: server returned #{status} #{body}"
      return nil
    end
    JSON.parse(body)
  end

  def respond(reply)
    puts "nui: #{reply['transcript']} -> #{reply['speech']}"
    code = reply["code"]
    return unless code
    started = Machine.board_millis
    error = Runner.run(code)
    puts "nui: ran the code in #{Machine.board_millis - started}ms"
    return unless error
    puts "nui: #{error}"
    fixed = fix(reply["transcript"].to_s, code, error)
    Runner.run(fixed["code"]) if fixed && fixed["code"]
  end

  def fix(transcript, code, error)
    post = StreamPost.new(@host, @port, "/v1/fix", "application/json", ssl_context: @ssl_context)
    post.write(JSON.generate({ "transcript" => transcript, "code" => code, "error" => error }))
    status, body = post.finish
    status == 200 ? JSON.parse(body) : nil
  end

  # Drops what the microphone recorded while the button was not pressed.
  def discard_recorded
    while @mic.read(CHUNK_BYTES).bytesize == CHUNK_BYTES
    end
    @mic.overflowed?
  end
end

if GPIO.new(Nui::BUTTON_PIN, GPIO::IN | GPIO::PULL_UP).low?
  puts "nui: button held at boot, starting the shell"
elsif !File.exist?("/etc/nui.json")
  puts "nui: /etc/nui.json does not exist, starting the shell"
else
  Nui.new(JSON.parse(File.open("/etc/nui.json", "r") { |f| f.read })).run
end
