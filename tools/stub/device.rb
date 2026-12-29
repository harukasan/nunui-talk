# Stubs of the device API in server/src/prompts/device-api.md.
# On the host (tools/run-code.sh) they print the calls so that generated code
# can be checked. In the simulator (server/src/clients/simulator/simulate.ts) a scenario,
# SIM_SCENARIO, defined before this file, gives what the world answers, and
# the calls are recorded with the virtual time of SimClock instead.
# Task.new is PicoRuby's own (mruby-task), as on the device.

module Stub
  SIM = Object.const_defined?(:SIM_SCENARIO)
  # As on the device (nui/runner.rb).
  MAX_TASKS = 4
  MAX_MS = 60 * 60 * 1000
  MAX_EVENTS = 500
  # How long the calls take on the virtual clock. say is a rough estimate
  # from the number of characters; a wait that gets something takes WAIT_MS,
  # one that gets nothing takes all its seconds.
  SAY_MS_PER_CHAR = 150
  CHIME_MS = 800
  LISTEN_MS = 3000
  ASK_MS = 2000
  WEB_SEARCH_MS = 20_000
  # As on the device (MAX_WEB_SEARCHES in app.rb).
  MAX_WEB_SEARCHES = 10
  WAIT_MS = 1000
  TAP_MS = 300
  # As Runner::STOP_WAIT_MS on the device.
  STOP_WAIT_MS = 200

  # Raised in the code's tasks to stop them, as Runner::Stop on the device.
  class Stop < Exception; end

  @events = []
  class << self
    # When elapsed_ms was first called on the host.
    attr_accessor :began
  end
  @holder = nil
  @tasks = []
  @main = SIM ? Task.current : nil
  @stopping = false
  # The virtual time that the requests took, and when the one going on began:
  # the nui leaves it out of the code's time limit (Runner.waited).
  @waited = 0
  @asked_at = nil

  def self.scenario(key, default)
    return default unless SIM
    value = SIM_SCENARIO[key]
    value.nil? ? default : value
  end

  # The next answer of a list in the scenario, or the default when it runs out.
  def self.next_answer(key, default)
    list = SIM_SCENARIO[key]
    return default unless list.is_a?(Array) && !list.empty?
    list.shift
  end

  # Counts a web search of the code: false for one more than the nui makes.
  def self.web_search?
    @web_searches = (@web_searches || 0) + 1
    @web_searches <= MAX_WEB_SEARCHES
  end

  # A scenario that answers what the nui never gets would test nothing.
  def self.check_found(found, fields, count)
    return if found.nil?
    ok =
      if fields
        found.is_a?(Array) && found.size.between?(1, count) && found.all? do |item|
          item.is_a?(Hash) && item.keys.sort == fields.keys.sort && item.values.all? { |v| v.is_a?(String) }
        end
      else
        found.is_a?(String)
      end
    return if ok
    raise ArgumentError, "the scenario's web_search must be null, " +
      (fields ? "or an array of 1 to #{count} objects with the strings #{fields.keys.inspect}" : "or a string without fields") +
      ": #{found.inspect}"
  end

  def self.max_ms
    max = scenario("max_ms", MAX_MS)
    max.is_a?(Integer) && max.between?(1, MAX_MS) ? max : MAX_MS
  end

  def self.now
    SIM ? SimClock.ms : 0
  end

  # Records a call: on the host, prints text; in the simulator, keeps the call
  # with its arguments and its result, if it has one, at the virtual time it
  # starts (for a call that waits, before the wait; for a request that waits
  # for another task's, once that has ended).
  def self.log(call, args, text, result = :none)
    unless SIM
      __stub_puts text
      return
    end
    event = { "ms" => now, "call" => call, "args" => plain(args) }
    event["result"] = plain(result) unless result == :none
    return if @stopping && @events.size >= MAX_EVENTS
    @events << event
    finish(true, nil, "truncated" => true) if @events.size >= MAX_EVENTS
  end

  # Moves the virtual clock, as the call takes that long on the nui. Nothing
  # on the host, where the stubs answer at once. A code that would run longer
  # than it may ends when the clock reaches the limit, with no exception that
  # it could rescue. Until then the other tasks run, and may end the code.
  def self.wait(ms)
    return unless SIM
    left = max_ms - now
    if ms > left && !@stopping
      __stub_sleep_ms(left) if left > 0
      finish(false, "the code ran longer than #{max_ms / 1000} seconds (TimeLimit)")
    end
    __stub_sleep_ms(ms) if ms > 0
  end

  # Runs the block as one request to the conversation loop, as DeviceRequest
  # on the device: one at a time, so a task that asks while another one's
  # request goes on waits until it ends, on the virtual clock.
  def self.request
    return yield unless SIM
    # While the code stops, the loop serves no request: the task waits until
    # it is terminated, and the request never happens.
    if @stopping
      while true
        __stub_sleep_ms(10)
      end
    end
    task = Task.current
    holder = @holder
    while holder && !holder.equal?(task) && holder.status != :DORMANT
      wait(10)
      holder = @holder
    end
    held = holder.equal?(task)
    @holder = task
    @asked_at = now unless held
    begin
      yield
    ensure
      unless held
        @waited += now - @asked_at
        @asked_at = nil
        @holder = nil
      end
    end
  end

  # How long the code waited for its requests, until now.
  def self.waited
    @asked_at ? @waited + now - @asked_at : @waited
  end

  # Checks the number of the code's running tasks before Task.new makes one,
  # as Runner.reserve_task does on the device, and forgets the ended ones.
  def self.reserve_task
    raise Stop, "the code is being stopped" if @stopping
    running = []
    i = 0
    while i < @tasks.size
      running << @tasks[i] if @tasks[i].status != :DORMANT
      i += 1
    end
    @tasks = running
    raise RuntimeError, "a code can run up to #{MAX_TASKS} tasks at once besides its own" if running.size >= MAX_TASKS
  end

  # Records a task of the code. Nothing switches tasks between reserve_task
  # and this, since the simulator switches only when a task waits.
  def self.add_task(task)
    @tasks << task
  end

  # Ends the simulation. On the device the conversation loop, a task that is
  # not the code's, stops all the code's tasks, the one that ended the code
  # too, so that their ensure clauses run. Here a task of its own does the
  # same, then prints the result for simulate.ts as the last line and ends
  # the program, while the caller waits to be stopped. ms is when the code
  # ended; events from the ensure clauses may come after it. Once stopping, a
  # second end (an exception or think in an ensure clause) changes nothing.
  def self.finish(ok, error = nil, extra = {})
    return if @stopping
    @stopping = true
    result = { "ok" => ok, "ms" => now, "waited" => waited }
    result["error"] = error if error
    extra.each { |key, value| result[key] = value }
    # The block of a task may run with another self, so it names Stub.
    events = @events
    Task.__stub_new do
      Stub.stop_tasks
      result["events"] = events
      __stub_puts "\x01sim #{JSON.generate(result)}"
      __stub_exit 0
    end
    while true
      __stub_sleep_ms(10)
    end
  end

  # Stops the code's tasks, its own too, at the end of the code.
  def self.stop_tasks
    tasks = @tasks.dup
    tasks << @main
    stop(tasks)
  end

  # Raises Stop in the tasks but the current one, so that their ensure clauses
  # run, and terminates those still running after STOP_WAIT_MS of the virtual
  # clock, as Runner.stop_tasks_of_code does on the device.
  def self.stop(tasks)
    me = Task.current
    running = []
    i = 0
    while i < tasks.size
      t = tasks[i]
      if !t.equal?(me) && t.status != :DORMANT
        t.raise(Stop, "the code was stopped")
        running << t
      end
      i += 1
    end
    waited = 0
    while waited < STOP_WAIT_MS && running?(running)
      __stub_sleep_ms(10)
      waited += 10
    end
    i = 0
    while i < running.size
      running[i].__stub_terminate if running[i].status != :DORMANT
      i += 1
    end
  end

  def self.running?(tasks)
    i = 0
    while i < tasks.size
      return true if tasks[i].status != :DORMANT
      i += 1
    end
    false
  end

  # The end of the code by an exception, in the form Runner.poll reports it.
  # Stop in the code's own task ends the code without an error, as on the
  # device.
  def self.fail(e)
    return finish(true) if e.is_a?(Stop)
    finish(false, "#{e.message} (#{e.class})")
  end

  def self.fail_task(e)
    return if e.is_a?(Stop)
    finish(false, "#{e.message} (#{e.class}) in a task of the code")
  end

  # Values that JSON can hold: symbols as strings, other objects inspected.
  def self.plain(value)
    case value
    when nil, true, false, Integer, Float then value
    # A copy, as the code may change the string after the call.
    when String then value.dup
    when Symbol then value.to_s
    when Array then value.map { |v| plain(v) }
    when Hash
      h = {}
      value.each { |k, v| h[k.to_s] = plain(v) }
      h
    else value.inspect
    end
  end
end

module Kernel
  alias __stub_puts puts
end

if Stub::SIM
  module Kernel
    alias __stub_sleep_ms sleep_ms
    alias __stub_exit exit

    # The static check refuses exit, but a code can still reach it by a
    # name it builds, which would end the program without the result.
    def exit(*)
      raise RuntimeError, "the code may not end the program"
    end

    def exit!(*)
      raise RuntimeError, "the code may not end the program"
    end

    def abort(*)
      raise RuntimeError, "the code may not end the program"
    end

    def sleep_ms(ms)
      raise ArgumentError, "sleep_ms takes milliseconds as an Integer of 0 or more" unless ms.is_a?(Integer) && ms >= 0
      Stub.wait(ms)
      nil
    end

    # What the code prints goes in the record, a line each, as on the nui's log.
    def puts(*values)
      values = [""] if values.empty?
      values.flatten.each { |v| Stub.log("puts", [v.to_s], nil) }
      nil
    end

    def print(*values)
      Stub.log("puts", [values.map { |v| v.to_s }.join], nil)
      nil
    end

    def p(*values)
      values.each { |v| Stub.log("puts", [v.inspect], nil) }
      values.size > 1 ? values : values[0]
    end
  end

  class Task
    alias __stub_terminate terminate

    # Stops the task so that its ensure clauses run, as on the device.
    def terminate
      return __stub_terminate if equal?(Task.current)
      Stub.stop([self])
      self
    end

    class << self
      alias __stub_new new

      # An exception in a task of the code ends the code, as on the device.
      def new(*args, **options, &block)
        Stub.reserve_task
        task = __stub_new(*args, **options) do
          begin
            block.call
          rescue Exception => e
            Stub.fail_task(e)
          end
        end
        Stub.add_task(task)
        task
      end
    end
  end
end

class Chime
  def self.ring
    Stub.request do
      Stub.log("Chime.ring", [], "[Chime.ring]")
      Stub.wait(Stub::CHIME_MS)
    end
    nil
  end
end

# Whether the nui holds a lightstick: the scenario's "light", or at random on
# the host so that both branches of the code run. As on the device, the hand
# (LINE_R) feels no touch with one.
LIGHT_ATTACHED = Stub::SIM ? Stub.scenario("light", false) == true : rand(2) == 0

module Light
  def self.color(r, g, b)
    raise ArgumentError, "Light.color takes 0 to 255" unless [r, g, b].all? { |v| v.is_a?(Integer) && v.between?(0, 255) }
    Stub.log("Light.color", [r, g, b], "[Light.color] #{r}, #{g}, #{b}")
  end

  def self.off
    Stub.log("Light.off", [], "[Light.off]")
  end

  def self.brightness(level)
    raise ArgumentError, "Light.brightness takes 0 to 7" unless level.is_a?(Integer) && level.between?(0, 7)
    Stub.log("Light.brightness", [level], "[Light.brightness] #{level}")
  end

  def self.attached?
    Stub.log("Light.attached?", [], "[Light.attached?] #{LIGHT_ATTACHED}", LIGHT_ATTACHED)
    LIGHT_ATTACHED
  end
end

# What the stubs that read the world answer, in one place. The simulator
# takes them from the scenario, where nothing happens unless it says so.
# Events are [kind, ms] as on the device.
WORLD =
  if Stub::SIM
    espnow = Stub.scenario("espnow", {})
    {
      "orientation" => Stub.scenario("orientation", "head_up").to_s.to_sym,
      "motion" => Stub.scenario("motion", []).map { |kind, ms| [kind.to_s.to_sym, ms] },
      "taps" => Stub.scenario("taps", 0),
      "notes" => Stub.scenario("notes", []),
      "tones" => Stub.scenario("tones", []),
      "espnow" => { "recv" => espnow["recv"] || [], "send" => espnow["send"] || [], "gateway" => espnow["gateway"] },
    }
  else
    {
      "orientation" => :head_up,
      "motion" => [[:face_up, 3000], [:shaking, 1200], [:swinging, 600]],
      "taps" => 3,
      # What ToneListener hears, as [value, ms]: "notes" for start(notes:), "tones"
      # (indices into freqs:) for start(freqs:). With freqs: in groups, each value
      # becomes the index in each group (the same index, within the group's size).
      "notes" => [[nil, 500], [60, 400], [nil, 80], [62, 400], [64, 450], [nil, 1000]],
      "tones" => [[0, 300], [nil, 200], [1, 300]],
      # ESPNow: "recv" is what comes, as [mac, data] (secure and rssi may follow),
      # "send" whether each send arrives, in turn (true once it runs out), and
      # "gateway" the address of the gateway that the nui is connected through.
      "espnow" => { "recv" => [["02:00:00:00:00:01", "hello"]], "send" => [], "gateway" => nil },
    }
  end

module MotionSensor
  def self.orientation
    Stub.log("MotionSensor.orientation", [], "[MotionSensor.orientation] #{WORLD["orientation"].inspect}", WORLD["orientation"])
    WORLD["orientation"]
  end

  def self.acceleration
    Stub.log("MotionSensor.acceleration", [], "[MotionSensor.acceleration] [0, 1000, 0]", [0, 1000, 0])
    [0, 1000, 0]
  end

  def self.start
    Stub.log("MotionSensor.start", [], "[MotionSensor.start]")
    true
  end

  def self.poll
    event = WORLD["motion"].shift
    Stub.log("MotionSensor.poll", [], "[MotionSensor.poll] #{event.inspect}", event)
    event
  end

  def self.wait(seconds: 10)
    raise ArgumentError, "MotionSensor.wait takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
    event = WORLD["motion"].shift
    Stub.log("MotionSensor.wait", [seconds], "[MotionSensor.wait #{seconds}s] #{event.inspect}", event)
    Stub.wait(event ? Stub::WAIT_MS : seconds * 1000)
    event
  end

  def self.stop
    Stub.log("MotionSensor.stop", [], "[MotionSensor.stop]")
  end
end

module Tap
  def self.count(seconds: 5, quiet_ms: 1500)
    raise ArgumentError, "Tap.count takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
    raise ArgumentError, "Tap.count takes quiet_ms of 300 to 5000" unless quiet_ms.is_a?(Integer) && quiet_ms.between?(300, 5000)
    # A number, or in the simulator a list of counts for one call each.
    taps = 0
    Stub.request do
      taps = WORLD["taps"]
      taps = taps.empty? ? 0 : taps.shift if taps.is_a?(Array)
      Stub.log("Tap.count", [seconds, quiet_ms], "[Tap.count #{seconds}s] #{taps}", taps)
      Stub.wait(taps > 0 ? taps * Stub::TAP_MS + quiet_ms : seconds * 1000)
    end
    taps
  end
end

module ToneListener
  def self.start(freqs: nil, notes: nil, min_ms: nil, cents: 40)
    raise ArgumentError, "ToneListener.start takes either freqs: or notes:" if freqs.nil? == notes.nil?
    if freqs
      grouped = freqs.is_a?(Array) && freqs[0].is_a?(Array)
      groups = grouped ? freqs : [freqs]
      all = groups.all? { |g| g.is_a?(Array) && !g.empty? } ? groups.flatten : []
      ok = freqs.is_a?(Array) && !freqs.empty? && groups.size <= 4 && (grouped || freqs.size <= 8) &&
           !all.empty? && all.size <= 16 && all.uniq.size == all.size &&
           all.all? { |f| f.is_a?(Integer) && f.between?(100, 20_000) }
      raise ArgumentError, "ToneListener.start takes freqs: as 1 to 8 Integers of 100 to 20000Hz, or groups of them (16 in all, 4 groups)" unless ok
      @heard = WORLD["tones"].map do |value, ms|
        next [value, ms] if value.nil? || !grouped
        [groups.map { |g| value % g.size }, ms]
      end
    else
      ok = notes.is_a?(Range) && notes.first.is_a?(Integer) && notes.first >= 36 && notes.last <= 108 && notes.first < notes.last
      raise ArgumentError, "ToneListener.start takes notes: as a Range in 36..108" unless ok
      raise ArgumentError, "ToneListener.start takes cents: of 10 to 50" unless cents.is_a?(Integer) && cents.between?(10, 50)
      @heard = WORLD["notes"].dup
    end
    ok = @heard.all? { |event| event.is_a?(Array) && event.size == 2 && event[1].is_a?(Integer) && event[1] >= 0 }
    raise ArgumentError, "the scenario's notes and tones must be [value, ms], ms an Integer: #{@heard.inspect}" unless ok
    @next = 0
    @next_ms = Stub.now
    @logged = false
    raise ArgumentError, "ToneListener.start takes min_ms: of 8 to 2000" if min_ms && !(min_ms.is_a?(Integer) && min_ms.between?(8, 2000))
    options = freqs ? { "freqs" => freqs } : { "notes" => notes }
    options["min_ms"] = min_ms if min_ms
    options["cents"] = cents
    Stub.log("ToneListener.start", [options],
             "[ToneListener.start] #{freqs ? "freqs=#{freqs.inspect}" : "notes=#{notes.inspect}"}")
    true
  end

  # What is heard goes by on the virtual clock from start on, one after the
  # other, then silence: an event comes once its sound has ended, as on the
  # device. On the host, where the clock stands still, each call takes one.
  def self.poll
    event = @heard && (!Stub::SIM || ends_in <= 0) ? take : nil
    Stub.log("ToneListener.poll", [], "[ToneListener.poll] #{event.inspect}", event)
    event
  end

  def self.wait(seconds: 10)
    raise ArgumentError, "ToneListener.wait takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
    ms = @heard ? ends_in : seconds * 1000
    event = ms <= seconds * 1000 && @heard ? take : nil
    Stub.log("ToneListener.wait", [seconds], "[ToneListener.wait #{seconds}s] #{event.inspect}", event)
    Stub.wait(event ? [ms, 0].max : seconds * 1000)
    event
  end

  # Recorded only when the value changes, as a code asks many times a second.
  def self.current
    run = @heard ? (Stub::SIM ? run_at(Stub.now) : take || [nil, 0]) : nil
    value = run ? run[0] : :stopped
    unless value == @logged
      @logged = value
      Stub.log("ToneListener.current", [], "[ToneListener.current] #{run.inspect}", run)
    end
    run
  end

  # How long until the next event has ended; for ever when there is none.
  def self.ends_in
    event = @heard[@next]
    event ? @next_ms + event[1] - Stub.now : Stub::MAX_MS * 2
  end

  def self.take
    event = @heard[@next]
    return nil unless event
    @next += 1
    @next_ms += event[1]
    event
  end

  # The run that goes on at the time, and how long it has lasted by then.
  def self.run_at(now)
    from = @next_ms
    i = 0
    while i < @next
      from -= @heard[i][1]
      i += 1
    end
    silent_from = nil
    @heard.each do |value, ms|
      silent_from = value.nil? ? silent_from || from : nil
      return [value, now - (silent_from || from)] if now < from + ms
      from += ms
    end
    [nil, now - (silent_from || from)]
  end

  def self.stop
    @heard = nil
    Stub.log("ToneListener.stop", [], "[ToneListener.stop]")
  end
end

module ESPNow
  class Error < StandardError; end
  BROADCAST = "ff:ff:ff:ff:ff:ff"

  class Peer
    attr_reader :mac

    def initialize(mac, secure)
      @mac = mac
      @secure = secure
    end

    def secure? = @secure
    def send(data) = ESPNow.send(@mac, data)
    def recv(seconds: 0) = (message = ESPNow.take(@mac, seconds)) && message[1]
    def rssi = ESPNow.peers_table[@mac]&.first
    def remove = ESPNow.del_peer(@mac)
    def inspect = "#<ESPNow::Peer #{@mac}>"
  end

  @peers = {}
  @heard = {}

  def self.active?
    Stub.log("ESPNow.active?", [], "[ESPNow.active?] true", true)
    true
  end

  # Never prints or records the key, as the output may be kept.
  def self.add_peer(mac, key: false)
    check_mac(mac)
    raise ArgumentError, "ESPNow.add_peer got nil as key:, so there is no such key" if key.nil?
    raise ArgumentError, "a key is 32 hex digits" if key && !(key.is_a?(String) && key.size == 32)
    raise ArgumentError, "ESPNow.add_peer cannot add a key for broadcast" if key && mac == BROADCAST
    raise Error, "ESPNow.add_peer takes up to 6 peers with a key, and 19 in all" if key && @peers.count { |m, k| k && m != mac } >= 6
    Stub.log("ESPNow.add_peer", [mac, key ? "a key" : false], "[ESPNow.add_peer] #{mac}#{key ? " with a key" : ""}")
    @peers[mac] = key ? true : false
    Peer.new(mac, @peers[mac])
  end

  # WORLD["espnow"]["gateway"] is its address, or nil when there is none.
  def self.gateway
    mac = WORLD["espnow"]["gateway"]
    Stub.log("ESPNow.gateway", [], "[ESPNow.gateway] #{mac.inspect}", mac)
    mac && add_peer(mac, key: "0" * 32)
  end

  def self.del_peer(mac)
    Stub.log("ESPNow.del_peer", [mac], "[ESPNow.del_peer] #{mac}")
    return false unless @peers.key?(mac)
    @peers.delete(mac)
    true
  end

  def self.send(mac, data)
    check_mac(mac)
    raise ArgumentError, "ESPNow.send takes a String that is not empty (JSON.generate makes one)" unless data.is_a?(String) && !data.empty?
    raise Error, "#{mac} is not a peer: call ESPNow.add_peer first" unless mac == BROADCAST || @peers.key?(mac)
    limit = @peers[mac] ? 1454 : 1470
    raise ArgumentError, "ESP-NOW sends up to #{limit} bytes: #{data.bytesize} bytes" if data.bytesize > limit
    arrived = WORLD["espnow"]["send"].empty? ? true : WORLD["espnow"]["send"].shift
    Stub.log("ESPNow.send", [mac, data], "[ESPNow.send] #{mac} #{data.inspect} -> #{arrived}", arrived)
    arrived
  end

  def self.recv(seconds: 0) = take(nil, seconds)

  def self.any? = !WORLD["espnow"]["recv"].empty?

  def self.peers_table = @heard

  # The first message, or with mac, the first from it.
  def self.take(mac, seconds)
    raise ArgumentError, "recv takes 0 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(0, 60)
    waiting = WORLD["espnow"]["recv"]
    i = waiting.index { |m| mac.nil? || m[0] == mac }
    message = i && waiting.delete_at(i)
    if message
      message = [message[0], message[1], message[2] || @peers[message[0]] || false, message[3] || -50]
      @heard[message[0]] = [message[3], 0]
    end
    Stub.log("ESPNow.recv", mac ? [mac, seconds] : [seconds],
             "[ESPNow.recv#{mac ? " from #{mac}" : ""} #{seconds}s] #{message.inspect}", message)
    Stub.wait(message ? 0 : seconds * 1000)
    message
  end

  def self.check_mac(mac)
    hex = mac.is_a?(String) ? mac.delete(":-") : ""
    raise ArgumentError, "#{mac.inspect} is not a MAC address such as aa:bb:cc:dd:ee:ff" unless hex.size == 12
  end
end

module Touch
  # In the simulator, the scenario's "touch" answers each call in turn.
  def self.touched?
    touched = false
    Stub.request do
      touched = !LIGHT_ATTACHED && (!Stub::SIM || Stub.next_answer("touch", false) == true)
      Stub.log("Touch.touched?", [], "[Touch.touched?] #{touched}", touched)
    end
    touched
  end

  def self.wait(seconds: 10)
    raise ArgumentError, "Touch.wait takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
    # On the device each look at the pad is a request, so it waits for the
    # request of another task, but holds none while it waits.
    touched = false
    Stub.request do
      touched = !LIGHT_ATTACHED && (!Stub::SIM || Stub.next_answer("touch", false) == true)
      Stub.log("Touch.wait", [seconds], "[Touch.wait #{seconds}s] #{touched}", touched)
    end
    Stub.wait(touched ? Stub::WAIT_MS : seconds * 1000)
    touched
  end
end

# What say raises on the device (nui/voice.rb): it says up to MAX_BYTES of
# kana at a time, counted after Voice.normalize.
class Voice
  class Error < StandardError; end

  MAX_BYTES = 1023

  # Kana that AquesTalk lacks and symbols it writes another way, as in
  # Voice.normalize.
  VU = { "ゔぁ" => "ば", "ゔぃ" => "び", "ゔぇ" => "べ", "ゔぉ" => "ぼ", "ゔゅ" => "びゅ", "ゔ" => "ぶ" }
  CHARS = {
    "ぢ" => "じ", "づ" => "ず", "ゐ" => "い", "ゑ" => "え", "ゕ" => "か", "ゖ" => "け",
    "！" => "。", "!" => "。", "?" => "？",
  }
  BREAKS = ["\r", "\n", "\t"]
  SPACES = [" ", "　"]
  ENDS = ["。", "？", "、"]

  # The kana as Voice.normalize on the device makes it, which says it: keep
  # the two the same.
  def self.normalize(kana)
    chars = kana.chars
    out = ""
    number = ""
    in_tag = false
    i = 0
    while i < chars.size
      c = chars[i]
      if in_tag
        in_tag = false if c == ">"
        out << c unless BREAKS.include?(c)
      elsif digit?(c) || (c == "." && !number.empty? && !number.include?(".") && digit?(chars[i + 1]))
        number << c
      else
        out << number_tag(number)
        number = ""
        if c == "-" && digit?(chars[i + 1])
          out << "まいなす" unless i > 0 && digit?(chars[i - 1])
        elsif c == "."
          out << "。"
        elsif c == "<" && (chars[i + 1, 3] || []).join == "NUM"
          in_tag = true
          out << c
        elsif c != "<" && c != ">" && !BREAKS.include?(c) && !SPACES.include?(c)
          h = hiragana(c)
          out << (CHARS[h] || h)
        end
      end
      i += 1
    end
    out << number_tag(number)
    VU.each { |from, to| out = out.split(from, -1).join(to) } if out.include?("ゔ")
    out << "。" unless out.empty? || out.end_with?(*ENDS)
    out
  end

  def self.digit?(c)
    !c.nil? && c >= "0" && c <= "9"
  end

  def self.number_tag(number)
    number.empty? ? "" : "<NUMK VAL=#{number}>"
  end

  def self.hiragana(c)
    code = c.ord
    code >= 0x30A1 && code <= 0x30F6 ? (code - 0x60).chr("UTF-8") : c
  end
end

# Not recorded, as the record has the time of every call. In the simulator a
# calculation takes no time; on the host it is the time since the first call.
def elapsed_ms
  return Stub.now if Stub::SIM
  now = Machine.board_millis
  Stub.began ||= now
  now - Stub.began
end

def say(kana)
  Stub.request do
    Stub.log("say", [kana], "[say] #{kana}")
    bytes = Voice.normalize(kana.to_s).bytesize
    raise Voice::Error, "too long (#{bytes} bytes)" if bytes > Voice::MAX_BYTES
    Stub.wait(kana.to_s.size * Stub::SAY_MS_PER_CHAR)
  end
  nil
end

# On the host, answers with a random choice, since stdin is the reply JSON in
# run-code.sh. In the simulator, the scenario's "listen" answers in turn, and
# nil (not heard) once it runs out.
def listen(choices = nil, seconds: 8, number: false, word: false, start: nil, other: false)
  raise ArgumentError, "listen takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
  raise ArgumentError, "listen takes 1 to 10 choices" if choices && !choices.size.between?(1, 10)
  raise ArgumentError, "listen takes only one of choices, number: and word:" if [choices, number, word].select { |m| m }.size > 1
  raise ArgumentError, "listen takes start: as one kana, with word: true" if start && !(word && start.is_a?(String) && start.size == 1)
  raise ArgumentError, "listen takes other: with choices" if other && !choices
  heard = nil
  Stub.request do
    # Taken once the request starts, as a task stopped while it waits for
    # another's request asks nothing on the device.
    heard =
      if Stub::SIM then Stub.next_answer("listen", nil)
      elsif choices then choices[rand(choices.size)]
      elsif number then rand(10) + 1
      elsif word then ["りんご", "ごりら", "らっぱ", "ぱんだ", "だるま", "まくら", "らいおん"][rand(7)]
      else "はい"
      end
    options = { "seconds" => seconds }
    options["number"] = true if number
    options["other"] = true if other
    if word
      options["word"] = true
      options["start"] = start
    end
    args = [choices, options]
    Stub.log("listen", args, "[listen #{choices.inspect} number=#{number} word=#{word} #{seconds}s] #{heard.inspect}", heard)
    Stub.wait(heard.nil? ? seconds * 1000 : Stub::LISTEN_MS)
  end
  heard
end

# On the host, answers with a word, as the LLM would to a question for a word.
# In the simulator, the scenario's "ask" answers in turn, then nil.
def ask(question)
  raise ArgumentError, "ask takes a question" if question.to_s.empty?
  answer = nil
  Stub.request do
    answer = Stub::SIM ? Stub.next_answer("ask", nil) : ["ごま", "るり", "まめ", "めだか"][rand(4)]
    Stub.log("ask", [question], "[ask] #{question} -> #{answer}", answer)
    Stub.wait(Stub::ASK_MS)
  end
  answer
end

# On the host, finds the name of each field with a number. In the simulator,
# the scenario's "web_search" answers in turn, then nil: a String without
# fields, and with them an Array of Hashes that have every field, as the server
# sends them.
def web_search(question, fields = nil, count: 1, no_repeat: false)
  raise ArgumentError, "web_search takes a question of 1 to 2000 characters" unless question.to_s.size.between?(1, 2000)
  raise ArgumentError, "web_search takes count: 1 to 5" unless count.is_a?(Integer) && count.between?(1, 5)
  raise ArgumentError, "web_search takes count: with fields" if count > 1 && !fields
  if fields
    ok = fields.is_a?(Hash) && fields.size.between?(1, 8) && fields.all? do |name, about|
      name.is_a?(String) && name.size.between?(1, 32) && about.is_a?(String) && about.size.between?(1, 200)
    end
    raise ArgumentError, "web_search takes a Hash of 1 to 8 fields as \"name\" => \"what goes in it\"" unless ok
  end
  found = nil
  Stub.request do
    if Stub.web_search?
      if Stub::SIM
        found = Stub.next_answer("web_search", nil)
        Stub.check_found(found, fields, count)
      else
        found = fields ? (1..count).map { |i| fields.to_h { |name, _| [name, "#{name}#{i}"] } } : "しらべた/こたえ"
      end
    end
    options = { "count" => count, "no_repeat" => no_repeat ? true : false }
    Stub.log("web_search", [question.to_s, fields, options], "[web_search] #{question} #{fields.inspect} count=#{count} -> #{found.inspect}", found)
    Stub.wait(Stub::WEB_SEARCH_MS)
  end
  found
end

# Ends the code, as the device stops it and replies to the text.
def think(text)
  raise ArgumentError, "think takes a text" if text.to_s.empty?
  Stub.request do
    Stub.log("think", [text], "[think] #{text}")
    Stub.finish(true, nil, "think" => text) if Stub::SIM
  end
  exit unless Stub::SIM
end

# The skills of the nui are not here: only the call is recorded.
module Skill
  def self.run(name, **args)
    raise ArgumentError, "Skill.run takes the name of a skill as a String" unless name.is_a?(String) && !name.empty?
    Stub.log("Skill.run", args.empty? ? [name] : [name, args], "[Skill.run] #{name}#{args.empty? ? "" : " #{args.inspect}"}")
    nil
  end

  # What the code was called with: the scenario's "args".
  def self.args
    args = {}
    Stub.scenario("args", {}).each { |name, value| args[name.to_sym] = value }
    args
  end

  # No server here to start making the skill: the call is recorded, and it
  # did not start.
  def self.accept_proposal(id)
    raise ArgumentError, "Skill.accept_proposal takes the id of a proposal" if id.to_s.empty? || id.to_s.size > 64
    Stub.request do
      Stub.log("Skill.accept_proposal", [id.to_s], "[Skill.accept_proposal] #{id}", false)
    end
    false
  end

  # No server here that waits for the answer: the call is recorded, and it was
  # not taken.
  def self.answer_question(id, answer)
    raise ArgumentError, "Skill.answer_question takes the id of a question" if id.to_s.empty? || id.to_s.size > 64
    Stub.request do
      Stub.log("Skill.answer_question", [id.to_s, answer], "[Skill.answer_question] #{id} #{answer.inspect}", false)
    end
    false
  end

  # Nor to delete a skill: the call is recorded, and none was deleted.
  def self.delete(name)
    raise ArgumentError, "Skill.delete takes the name of a skill" if name.to_s.empty? || name.to_s.size > 100
    Stub.request do
      Stub.log("Skill.delete", [name.to_s], "[Skill.delete] #{name}", false)
    end
    false
  end
end
