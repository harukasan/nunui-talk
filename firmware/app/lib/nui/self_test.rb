# Checks the parts of the nui one by one and prints one line for each:
#
#   selftest: PASS i2c.imu who_am_i=0x1a
#   selftest: FAIL mic.voice quiet=12 voice=14 (voice min=-60 max=58 mean=0 dev=14) (want 2x)
#   selftest: SKIP wake.model no "wake_word" in /etc/nui.json
#   selftest: done pass=13 fail=1 skip=1 in 9012ms
#
# The lines are the same each time, so that a person or an AI can run it after
# a change and compare. It speaks twice: a long vowel, so that the microphone
# hears the ATMC071 through the speaker, and the result at the end. Muted
# ("mute" in /etc/nui.json, see Voice), the nui's own speaker says neither:
# the checks that need its sound skip, and the result goes only to the relay
# board, if there is one.
#
# Type "selftest" on the serial console while the nui waits for a tap
# (Nui#tend_console, which calls SelfTest.serve), or in irb:
#   load "/home/selftest.mrb"
#
# Given the nui's own microphone, accelerometer, wake word and TLS context, it
# uses them and leaves them running. Without them (in irb), it starts its own
# microphone and accelerometer, and stops the microphone at the end.
require "i2c"
require "nui/link"

class SelfTest
  PREFIX = "selftest:"
  HEAP_MIN_FREE = 64 * 1024
  PM1_ADDR = 0x6E
  PM1_ID = [0x50, 0x20]
  # Lying or sitting still, the accelerometer reads about 1g.
  GRAVITY_MIN_MG = 700
  GRAVITY_MAX_MG = 1300
  # 100ms at 16kHz
  CHUNK_BYTES = 3200
  # 1s, for the microphone it starts itself
  MIC_BUFFER_BYTES = 32000
  LISTEN_MS = 500
  MIC_SETTLE_MS = 1000
  # Gives up on samples that do not come, so that a dead microphone fails the
  # check instead of stopping the nui.
  LISTEN_TIMEOUT_MS = LISTEN_MS * 4
  # A long vowel, so that the speaker plays through the whole listening.
  SPEECH = "あーーーーーーーーーーーーーーーーーーーーー。"
  # The ATMC071 answers ">" when it has spoken. Sooner, it did not speak.
  # With the microphone, it must still be speaking when the recording ends,
  # which is later. The vowel takes about 1.8s (measured 2026-12-20).
  SPEECH_MIN_MS = 500
  SPEECH_DELAY_MS = 200
  # The voice must move the samples this many times more than the quiet room.
  VOICE_RATIO = 2
  WAKE_MS = 1000
  # The model runs every 30ms (README): at least half of those runs must come.
  WAKE_MIN_RUNS = WAKE_MS / 30 / 2
  # And each run must take less than 30ms.
  WAKE_MAX_US = 30_000
  # A slower answer fails. The sockets have no timeout, so it is measured when
  # the answer comes.
  SERVER_SLOW_MS = 10_000
  # littlefs on the ESP32 has blocks of one flash sector
  # (picoruby-littlefs/ports/esp32/flash_hal.c).
  STORAGE_BLOCK_BYTES = 4096
  CONFIG_PATH = "/etc/nui.json"
  WIFI_CONFIG_PATH = "/etc/network/wifi.yml"
  # Said at the end, so that the result is known without a PC.
  ALL_PASSED = "じこしんだん、ぜんぶ/おっけー。"
  SOME_FAILED = "じこしんだん、だめな/ところが/あったよ。"
  MUTED = "muted (\"mute\" in /etc/nui.json)"

  # Answers a line typed on the serial console (Nui#tend_console). Prints an
  # unknown command, and a "done error" line if the run itself broke.
  def self.serve(line, config, out: nil, **parts)
    unless line == "selftest"
      text = "nui: unknown command #{line.inspect} (try selftest)"
      out ? out.call(text) : puts(text)
      return false
    end
    new(config, out: out, **parts).run
    true
  rescue StandardError, ScriptError => e
    text = "#{PREFIX} done error #{e.message} (#{e.class})"
    out ? out.call(text) : puts(text)
    true
  end

  def initialize(config, mic: nil, imu: nil, wake: nil, ssl_context: nil, out: nil)
    @config = config || {}
    @mic = mic
    @imu = imu
    @wake = wake
    @ssl_context = ssl_context
    @out = out
  end

  # Runs every check and returns the number that failed.
  def run
    @counts = { "PASS" => 0, "FAIL" => 0, "SKIP" => 0 }
    started = Machine.board_millis
    say("begin")
    own_mic = @mic.nil?
    begin
      check("integer") { integers }
      check("config") { config_files }
      check("storage") { storage }
      check("i2c.pm1") { pm1 }
      check("i2c.imu") { imu_id }
      check("imu.gravity") { gravity }
      check("atmc.version") { atmc_version }
      check("atmc.error") { atmc_error }
      check("mic.start") { start_mic }
      check("mic.quiet") { quiet }
      check("wake.model") { wake_model }
      check("atmc.speak") { speak }
      check("mic.voice") { voice }
      check("wifi") { wifi }
      check("gateway") { gateway }
      check("server") { server }
      check("rpc") { rpc }
      check("heap") { heap }
    ensure
      stop_own_mic if own_mic
    end
    say("done pass=#{@counts['PASS']} fail=#{@counts['FAIL']} skip=#{@counts['SKIP']} " \
        "in #{Machine.board_millis - started}ms")
    announce
    @counts["FAIL"]
  end

  # Raised by a check that cannot run here.
  class Skip < StandardError; end

  # Each check returns the detail of a PASS, or raises for a FAIL or a SKIP.
  # Errors that are not StandardError (NotImplementedError) fail it too, so
  # that the rest still run.
  def check(name)
    detail = yield
    report("PASS", name, detail)
  rescue Skip => e
    report("SKIP", name, e.message)
  rescue StandardError, ScriptError => e
    # A check raises RuntimeError with what it saw. Other errors tell their class.
    report("FAIL", name, e.class == RuntimeError ? e.message : "#{e.message} (#{e.class})")
  end

  def report(status, name, detail)
    @counts[status] += 1
    say("#{status} #{name}#{detail.to_s.empty? ? '' : ' '}#{detail}")
  end

  def say(line)
    line = "#{PREFIX} #{line}"
    @out ? @out.call(line) : puts(line)
  end

  def announce
    paused { Voice.say(@counts["FAIL"] == 0 ? ALL_PASSED : SOME_FAILED) }
  rescue StandardError, ScriptError => e
    say("could not say the result: #{e.message} (#{e.class})")
  end

  # Reads the settings again, as the nui only reads them when it starts.
  def config_files
    raise "no #{CONFIG_PATH}" unless File.exist?(CONFIG_PATH)
    parsed = JSON.parse(File.open(CONFIG_PATH, "r") { |f| f.read })
    raise "#{CONFIG_PATH} is not an object" unless parsed.is_a?(Hash)
    raise "no #{WIFI_CONFIG_PATH}" unless File.exist?(WIFI_CONFIG_PATH)
    "#{CONFIG_PATH} (#{parsed.size} keys), #{WIFI_CONFIG_PATH}"
  end

  def integers
    # Compared as text, as a wrong VM could get the literals wrong as well.
    cases = [
      ["2**30", 2**30, "1073741824"],
      ["2**31", 2**31, "2147483648"],
      ["2**32-1", 2**32 - 1, "4294967295"],
      ["-2**31", -2**31, "-2147483648"],
      ["0xFFFFFFFF&0xFF00FF00", 0xFFFFFFFF & 0xFF00FF00, "4278255360"],
      ["(2**31).class", (2**31).class, "Integer"],
      ["[2**31].pack(N)", [2**31].pack("N").bytes, "[128, 0, 0, 0]"],
      ["pack(V).unpack(V)", [0xFFFFFFFF].pack("V").unpack("V")[0], "4294967295"],
    ]
    wrong = cases.reject { |_, value, text| value.inspect == text }
    unless wrong.empty?
      raise wrong.map { |name, value, text| "#{name}=#{value.inspect} (want #{text})" }.join(", ")
    end
    "#{cases.size} cases"
  end

  # The M5PM1 on the module's own bus, which main.c set up and let go.
  def pm1
    i2c = I2C.new(unit: :ESP32_I2C0, frequency: 100_000, sda_pin: Board::PM1_SDA, scl_pin: Board::PM1_SCL)
    id = i2c.read(PM1_ADDR, 2, 0x00).bytes
    raise "id=#{hex(id)} (want #{hex(PM1_ID)})" unless id == PM1_ID
    # Each transfer needs 0.5 to 1ms after the last (README).
    sleep_ms(1)
    vbat = i2c.read(PM1_ADDR, 2, 0x22).unpack("v")[0]
    sleep_ms(1)
    usb = i2c.read(PM1_ADDR, 2, 0x26).unpack("v")[0]
    "id=#{hex(id)} vbat=#{vbat}mV usb=#{usb}mV"
  end

  def imu_id
    @imu ||= Imu.new
    id = @imu.who_am_i
    raise "who_am_i=0x#{id.to_s(16)} (want 0x#{MMA8451Q::WHO_AM_I.to_s(16)})" unless id == MMA8451Q::WHO_AM_I
    "who_am_i=0x#{id.to_s(16)}"
  end

  def gravity
    raise Skip, "no accelerometer" unless @imu
    x, y, z = @imu.acceleration
    mg = isqrt(x * x + y * y + z * z)
    detail = "x=#{x} y=#{y} z=#{z} |g|=#{mg}mg"
    raise "#{detail} (want #{GRAVITY_MIN_MG} to #{GRAVITY_MAX_MG}mg, keep it still)" unless mg >= GRAVITY_MIN_MG && mg <= GRAVITY_MAX_MG
    detail
  end

  def atmc_version
    started = Machine.board_millis
    version = Voice.version
    raise "empty answer" if version.to_s.empty?
    "#{version.inspect} in #{Machine.board_millis - started}ms"
  end

  # A command it does not know comes back as E251, which tells that it reads
  # what the ESP32 sends and answers with its errors too.
  def atmc_error
    Voice.command("#Q")
    raise "no error for #Q (want E251)"
  rescue Voice::Error => e
    raise "#{e.message} for #Q (want E251)" unless e.message.start_with?("E251")
    e.message
  end

  def start_mic
    return "running" if @mic
    @mic = PDMMic.new(clk: Board::MIC_CLK, data: Board::MIC_DATA, gain: Board::MIC_GAIN,
                      buffer_bytes: MIC_BUFFER_BYTES).start
    # The filter settles: 300ms still left the mean at 364 (measured 2026-12-20).
    sleep_ms(MIC_SETTLE_MS)
    "started"
  end

  def quiet
    raise Skip, "no microphone" unless @mic
    @quiet = level(record)
    level = @quiet
    raise "all samples are #{level[:min]} (DATA stuck?)" if level[:min] == level[:max]
    describe(level)
  end

  def wake_model
    path = @config["wake_word"]
    raise Skip, "no \"wake_word\" in /etc/nui.json" unless path
    raise Skip, "no microphone" unless @mic
    # Without the nui's Wake (in irb, or when the nui failed to load it),
    # loads the model here, which tells why it fails.
    own = @wake.nil?
    if own
      WakeWord.load(path)
      WakeWord.enabled = true
    end
    begin
      WakeWord.reset
      WakeWord.take_stats
      sleep_ms(WAKE_MS)
      runs, average_us, max_us = WakeWord.take_stats
      detail = "#{path} runs=#{runs} avg=#{average_us}us max=#{max_us}us in #{WAKE_MS}ms"
      raise "#{detail} (want #{WAKE_MIN_RUNS} runs or more)" if runs < WAKE_MIN_RUNS
      raise "#{detail} (want under #{WAKE_MAX_US}us)" if max_us >= WAKE_MAX_US
      detail
    ensure
      WakeWord.unload(WakeWord::WORD) if own
    end
  end

  # Speaks, listens while it does, and waits for ">", which comes when the
  # ATMC071 has spoken.
  def speak
    @voice = nil
    raise Skip, MUTED if Voice.muted?
    paused do
      started = Machine.board_millis
      Voice.start(SPEECH)
      if @mic
        sleep_ms(SPEECH_DELAY_MS)
        pcm = record
        # The recording is longer than SPEECH_MIN_MS, so ">" must not have come
        # yet. Asked before level, which takes longer than the vowel (1.7s for
        # 500ms on the device, measured 2026-12-20).
        unless Voice.speaking?
          Voice.wait
          raise "answered within #{Machine.board_millis - started}ms, before the recording ended"
        end
        @voice = level(pcm)
      end
      Voice.wait
      elapsed = Machine.board_millis - started
      raise "answered in #{elapsed}ms (want #{SPEECH_MIN_MS}ms or more)" if elapsed < SPEECH_MIN_MS
      "spoke for #{elapsed}ms"
    end
  end

  # The microphone hears the speaker: the feedback from the ATMC071 to the mic.
  def voice
    raise Skip, MUTED if Voice.muted?
    raise Skip, "no microphone" unless @mic
    raise Skip, "atmc.speak did not get to listen" unless @voice && @quiet
    detail = "quiet=#{@quiet[:dev]} voice=#{@voice[:dev]} (voice #{describe(@voice)})"
    raise "#{detail} (want #{VOICE_RATIO}x)" if @voice[:dev] < @quiet[:dev] * VOICE_RATIO || @voice[:dev] == 0
    detail
  end

  # Network::WiFi.link_connected? logs a warning each time while the Wi-Fi is lost.
  def wifi
    raise "lost (WiFiPower.lost?)" if WiFiPower.lost?
    raise "not initialized" unless Network::WiFi.initialized?
    raise "not connected" unless Network::WiFi.link_connected?
    "connected, #{WiFiPower.reconnects} reconnects"
  end

  # The gateway on a computer's USB, when the nui is connected through it. The
  # message is for its firmware, which reads nothing of it: that it arrived is
  # all there is to know.
  def gateway
    raise Skip, "no \"gateway_key\" in /etc/nui.json" unless @config["gateway_key"]
    begin
      peer = ESPNow.gateway
      raise Skip, "connected through the network in wifi.yml" unless peer
      raise "no answer over ESP-NOW" unless peer.send("nunui-selftest")
      "connected through it, and it hears ESP-NOW"
    ensure
      # Code that runs now may use ESP-NOW, and Runner closes it at its end.
      ESPNow.close unless Object.const_defined?(:Runner) && Runner.running?
    end
  end

  # GET /healthz, which the server answers without a client certificate.
  # The nui's own TLS context is used if given, as parsing the certificates
  # again takes heap.
  def server
    host = @config["host"]
    raise Skip, "no \"host\" in /etc/nui.json" unless host
    port = @config["port"]
    context = @ssl_context || TLS.context(@config)
    started = Machine.board_millis
    status_line = WiFiPower.awake do
      socket = context ? SSLSocket.open(host, port, context) : TCPSocket.new(host, port)
      begin
        socket.write("GET /healthz HTTP/1.1\r\nHost: #{host}\r\nConnection: close\r\n\r\n")
        socket.gets
      ensure
        socket.close
      end
    end
    elapsed = Machine.board_millis - started
    raise "no answer in #{elapsed}ms" if status_line.nil? || status_line.empty?
    status = status_line.split(" ")[1].to_i
    raise "status #{status} in #{elapsed}ms (want 200)" unless status == 200
    raise "took #{elapsed}ms (want under #{SERVER_SLOW_MS}ms)" if elapsed > SERVER_SLOW_MS
    "200 in #{elapsed}ms"
  end

  # Calls ping over ぬいRPC twice on one connection: the first time includes
  # the TLS handshake, and the second shows a call on a reused connection.
  def rpc
    path = @config["rpc_path"]
    raise Skip, "no \"rpc_path\" in /etc/nui.json" unless path
    raise Skip, "no \"host\" in /etc/nui.json" unless @config["host"]
    # In irb (load "/home/selftest.mrb"), the app has not loaded it.
    require "nui/live_socket" unless Object.const_defined?(:LiveSocket)
    context = @ssl_context || TLS.context(@config)
    link = Link.new(@config["host"], @config["port"], Link.path(path), context)
    begin
      WiFiPower.awake do
        started = Machine.board_millis
        link.request("ping", nil, timeout_ms: SERVER_SLOW_MS)
        first = Machine.board_millis - started
        opens = link.opens
        started = Machine.board_millis
        link.request("ping", nil, timeout_ms: SERVER_SLOW_MS)
        # A ping over a new connection would show its handshake as the reuse.
        raise "the connection was not reused (opened again)" unless link.opens == opens
        "ping in #{first}ms with the connection, #{Machine.board_millis - started}ms after"
      end
    ensure
      link.drop
    end
  end

  # How much of the storage (littlefs) is free, for the code that the nui
  # keeps. Only told, as nothing needs a size yet.
  def storage
    raise Skip, "no VFS" unless Object.const_defined?(:VFS)
    volume = nil
    VFS::VOLUMES.each { |v| volume ||= v if v[:driver].respond_to?(:sector_count) }
    raise Skip, "no littlefs volume" unless volume
    count = volume[:driver].sector_count
    "free=#{count[:free] * STORAGE_BLOCK_BYTES} total=#{count[:total] * STORAGE_BLOCK_BYTES} bytes"
  end

  def heap
    GC.start
    stats = PicoRubyVM.memory_statistics
    free = stats[:free]
    raise Skip, "no statistics from #{stats[:allocator]}" unless free
    detail = "free=#{free} used=#{stats[:used]} total=#{stats[:total]} max_free=#{stats[:max_free]}"
    raise "#{detail} (want #{HEAP_MIN_FREE} free)" if free < HEAP_MIN_FREE
    detail
  end

  private

  # A microphone that fails to stop must not keep the "done" line from coming.
  def stop_own_mic
    @mic&.stop
  rescue StandardError, ScriptError => e
    say("could not stop the microphone: #{e.message} (#{e.class})")
  ensure
    @mic = nil
  end

  # Pauses the wake word while it speaks, so that the nui does not hear itself.
  def paused
    return @wake.paused { yield } if @wake
    yield
  end

  # Reads LISTEN_MS of the microphone and returns the PCM. Drops what was
  # recorded before, and the overflow that nobody reading it while the nui
  # waited left behind.
  def record
    @mic.clear
    @mic.overflowed?
    want = @mic.rate * 2 * LISTEN_MS / 1000
    pcm = String.new
    started = Machine.board_millis
    while pcm.bytesize < want
      if Machine.board_millis - started > LISTEN_TIMEOUT_MS
        raise "#{pcm.bytesize} of #{want} bytes from the microphone in #{LISTEN_TIMEOUT_MS}ms"
      end
      part = @mic.read([CHUNK_BYTES, want - pcm.bytesize].min)
      part.empty? ? sleep_ms(5) : pcm << part
    end
    pcm
  end

  # Returns min, max, mean and the mean distance from the mean of the PCM.
  def level(pcm)
    samples = pcm.unpack("v*").map { |v| v >= 0x8000 ? v - 0x10000 : v }
    sum = 0
    samples.each { |v| sum += v }
    mean = sum / samples.size
    dev = 0
    samples.each { |v| dev += (v - mean).abs }
    { min: samples.min, max: samples.max, mean: mean, dev: dev / samples.size }
  end

  def describe(level)
    "min=#{level[:min]} max=#{level[:max]} mean=#{level[:mean]} dev=#{level[:dev]}"
  end

  def hex(bytes)
    bytes.map { |b| "0x#{b.to_s(16)}" }.join(",")
  end

  # The integer square root (Newton's method), to stay with integers.
  def isqrt(n)
    return 0 if n <= 0
    x = n
    y = (x + 1) / 2
    while y < x
      x = y
      y = (x + n / x) / 2
    end
    x
  end
end
