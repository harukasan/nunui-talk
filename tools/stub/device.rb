# Stubs of the device API in server/src/prompts/device-api.md.
# They only print the calls so generated code can be checked on the host.
# Task.new is the host PicoRuby's own (mruby-task), as on the device.

class Chime
  def self.ring
    puts "[Chime.ring]"
  end

  def self.ring_until_tap(seconds: 60)
    raise ArgumentError, "Chime.ring_until_tap takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
    puts "[Chime.ring_until_tap #{seconds}s] true"
    true
  end
end

# Keeps the timers of WORLD["timers"] and the code's, and rings none.
module Timer
  def self.start(seconds, name)
    raise ArgumentError, "Timer.start takes 1 to 86400 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 86_400)
    kana = name.is_a?(String) && name.size.between?(1, 30) &&
           name.chars.all? { |c| (c.ord.between?(0x3041, 0x30FC) && c != "・") || c.between?("0", "9") || c == "/" }
    raise ArgumentError, "Timer.start takes a name of 1 to 30 kana" unless kana
    raise "the nui keeps up to 10 timers" if WORLD["timers"].size >= 10
    puts "[Timer.start] #{seconds}s #{name}"
    WORLD["timers"] << [name, seconds]
    nil
  end

  def self.list
    puts "[Timer.list] #{WORLD["timers"].inspect}"
    WORLD["timers"].map { |timer| timer.dup }
  end

  def self.cancel(name = nil)
    before = WORLD["timers"].size
    WORLD["timers"] = name ? WORLD["timers"].reject { |timer| timer[0] == name } : []
    count = before - WORLD["timers"].size
    puts "[Timer.cancel] #{name.inspect} -> #{count}"
    count
  end
end

# Whether the nui holds a lightstick, at random so that both branches of the
# code run. As on the device, the hand (LINE_R) feels no touch with one.
LIGHT_ATTACHED = rand(2) == 0

module Light
  def self.color(r, g, b)
    raise ArgumentError, "Light.color takes 0 to 255" unless [r, g, b].all? { |v| v.is_a?(Integer) && v.between?(0, 255) }
    puts "[Light.color] #{r}, #{g}, #{b}"
  end

  def self.off
    puts "[Light.off]"
  end

  def self.brightness(level)
    raise ArgumentError, "Light.brightness takes 0 to 7" unless level.is_a?(Integer) && level.between?(0, 7)
    puts "[Light.brightness] #{level}"
  end

  def self.attached?
    puts "[Light.attached?] #{LIGHT_ATTACHED}"
    LIGHT_ATTACHED
  end
end

# What the stubs that read the world answer, in one place, so that a
# simulator can put a scenario in. Events are [kind, ms] as on the device.
WORLD = {
  # The timers that run already, as [name, seconds left].
  "timers" => [["らーめん", 95], ["せんたく", 1200]],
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

module MotionSensor
  def self.orientation
    puts "[MotionSensor.orientation] #{WORLD["orientation"].inspect}"
    WORLD["orientation"]
  end

  def self.acceleration
    puts "[MotionSensor.acceleration] [0, 1000, 0]"
    [0, 1000, 0]
  end

  def self.start
    puts "[MotionSensor.start]"
    true
  end

  def self.poll
    event = WORLD["motion"].shift
    puts "[MotionSensor.poll] #{event.inspect}"
    event
  end

  def self.wait(seconds: 10)
    raise ArgumentError, "MotionSensor.wait takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
    event = WORLD["motion"].shift
    puts "[MotionSensor.wait #{seconds}s] #{event.inspect}"
    event
  end

  def self.stop
    puts "[MotionSensor.stop]"
  end
end

module Tap
  def self.count(seconds: 5, quiet_ms: 1500)
    raise ArgumentError, "Tap.count takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
    raise ArgumentError, "Tap.count takes quiet_ms of 300 to 5000" unless quiet_ms.is_a?(Integer) && quiet_ms.between?(300, 5000)
    puts "[Tap.count #{seconds}s] #{WORLD["taps"]}"
    WORLD["taps"]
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
      @heard = WORLD["notes"].dup
    end
    raise ArgumentError, "ToneListener.start takes min_ms: of 8 to 2000" if min_ms && !(min_ms.is_a?(Integer) && min_ms.between?(8, 2000))
    puts "[ToneListener.start] #{freqs ? "freqs=#{freqs.inspect}" : "notes=#{notes.inspect}"}"
    true
  end

  def self.poll
    event = @heard ? @heard.shift : nil
    puts "[ToneListener.poll] #{event.inspect}"
    event
  end

  def self.wait(seconds: 10)
    raise ArgumentError, "ToneListener.wait takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
    event = @heard ? @heard.shift : nil
    puts "[ToneListener.wait #{seconds}s] #{event.inspect}"
    event
  end

  def self.stop
    @heard = nil
    puts "[ToneListener.stop]"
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
  end

  @peers = {}
  @heard = {}

  def self.active?
    puts "[ESPNow.active?] true"
    true
  end

  # Never prints the key, as the output may be kept.
  def self.add_peer(mac, key: false)
    check_mac(mac)
    raise ArgumentError, "ESPNow.add_peer got nil as key:, so there is no such key" if key.nil?
    raise ArgumentError, "a key is 32 hex digits" if key && !(key.is_a?(String) && key.size == 32)
    raise ArgumentError, "ESPNow.add_peer cannot add a key for broadcast" if key && mac == BROADCAST
    raise Error, "ESPNow.add_peer takes up to 6 peers with a key, and 19 in all" if key && @peers.count { |m, k| k && m != mac } >= 6
    puts "[ESPNow.add_peer] #{mac}#{key ? " with a key" : ""}"
    @peers[mac] = key ? true : false
    Peer.new(mac, @peers[mac])
  end

  # WORLD["espnow"]["gateway"] is its address, or nil when there is none.
  def self.gateway
    mac = WORLD["espnow"]["gateway"]
    puts "[ESPNow.gateway] #{mac.inspect}"
    mac && add_peer(mac, key: "0" * 32)
  end

  def self.del_peer(mac)
    puts "[ESPNow.del_peer] #{mac}"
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
    puts "[ESPNow.send] #{mac} #{data.inspect} -> #{arrived}"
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
    puts "[ESPNow.recv#{mac ? " from #{mac}" : ""} #{seconds}s] #{message.inspect}"
    message
  end

  def self.check_mac(mac)
    hex = mac.is_a?(String) ? mac.delete(":-") : ""
    raise ArgumentError, "#{mac.inspect} is not a MAC address such as aa:bb:cc:dd:ee:ff" unless hex.size == 12
  end
end

module Touch
  def self.touched?
    puts "[Touch.touched?] #{!LIGHT_ATTACHED}"
    !LIGHT_ATTACHED
  end

  def self.wait(seconds: 10)
    raise ArgumentError, "Touch.wait takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
    puts "[Touch.wait #{seconds}s] #{!LIGHT_ATTACHED}"
    !LIGHT_ATTACHED
  end
end

def say(kana)
  puts "[say] #{kana}"
end

# Answers with a random choice, since stdin is the reply JSON in run-code.sh.
def listen(choices = nil, seconds: 8, number: false, word: false, start: nil)
  raise ArgumentError, "listen takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
  raise ArgumentError, "listen takes 1 to 10 choices" if choices && !choices.size.between?(1, 10)
  raise ArgumentError, "listen takes only one of choices, number: and word:" if [choices, number, word].select { |m| m }.size > 1
  raise ArgumentError, "listen takes start: as one kana, with word: true" if start && !(word && start.is_a?(String) && start.size == 1)
  heard =
    if choices then choices[rand(choices.size)]
    elsif number then rand(10) + 1
    elsif word then ["りんご", "ごりら", "らっぱ", "ぱんだ", "だるま", "まくら", "らいおん"][rand(7)]
    else "はい"
    end
  puts "[listen #{choices.inspect} number=#{number} word=#{word} #{seconds}s] #{heard.inspect}"
  heard
end

# Answers with a word, as the LLM would to a question for a word.
def ask(question)
  raise ArgumentError, "ask takes a question" if question.to_s.empty?
  answer = ["ごま", "るり", "まめ", "めだか"][rand(4)]
  puts "[ask] #{question} -> #{answer}"
  answer
end

# Ends the code, as the device stops it and replies to the text.
def think(text)
  raise ArgumentError, "think takes a text" if text.to_s.empty?
  puts "[think] #{text}"
  exit
end
