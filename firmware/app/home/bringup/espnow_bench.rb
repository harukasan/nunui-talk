# Checks ESPNow on the device against another ESP32-S3 with tools/espnow-peer
# (such as an AtomS3U) next to it, in about 40s. Makes no sound. Each check
# prints ok or NG; "info" lines are only measured.
# Usage: stop the app with Ctrl-C on the serial console, with Wi-Fi connected,
# then in irb: load "/home/bringup/espnow_bench.mrb". Reboot the nui after it.
require "machine"
require "nui/board"
require "nui/device"
require "nui/runner"

KEY1 = "00112233445566778899aabbccddeeff"
KEY2 = "ffeeddccbbaa99887766554433221100"
# Nobody has this one.
NOBODY = "02:00:00:00:00:99"
$ng = 0

def check(label, ok)
  $ng += 1 unless ok
  puts "bench: #{ok ? 'ok' : 'NG'} #{label}"
end

def info(label)
  puts "bench: info #{label}"
end

def ms
  Machine.board_millis
end

def drain
  n = 0
  n += 1 while ESPNow.recv
  n
end

# Median, longest.
def spread(times)
  return "none" if times.empty?
  sorted = times.sort
  "median #{sorted[sorted.size / 2]}ms, longest #{sorted[-1]}ms"
end

# Sends data and has it sent back. Returns what came, or nil.
def echo(peer, data, seconds = 1)
  peer.send("echo:" + data)
  peer.recv(seconds: seconds)
end

def echoes(peer, label, n)
  sends = []
  trips = []
  arrived = 0
  same = 0
  i = 0
  while i < n
    started = ms
    arrived += 1 if peer.send("echo:#{label}#{i}")
    sends << ms - started
    if peer.recv(seconds: 1) == "#{label}#{i}"
      same += 1
      trips << ms - started
    end
    i += 1
  end
  check("#{label}: #{arrived}/#{n} arrived, #{same}/#{n} came back", arrived == n && same == n)
  info("#{label}: send #{spread(sends)}; there and back #{spread(trips)}")
end

# What code run by Runner comes to: nil, or its error.
def run_code(code)
  error = Runner.start(code, 10)
  while error.nil? && Runner.running?
    error = Runner.poll
    sleep_ms(20)
  end
  error
end

def bench
  drain
  check("active", ESPNow.active?)
  info("channel #{ESPNow.channel}")
  mac = nil
  started = ms
  while mac.nil? && ms - started < 15_000
    # Often, as the other board stays only 300ms on each channel.
    ESPNow.send(ESPNow::BROADCAST, "bench hello #{ESPNow.channel}")
    sleep_ms(80)
    from, data = ESPNow.recv
    mac = from if data == "bench here"
  end
  check("found the other board with a broadcast in #{ms - started}ms", !mac.nil?)
  return unless mac
  $mac = mac
  sleep_ms(300)
  drain

  # No key.
  peer = ESPNow.add_peer(mac)
  echoes(peer, "plain", 20)
  [1, 245, 246, 1000, 1465].each do |size|
    data = "\x00\xff" + "x" * (size - 1)
    data = data[0, size] if data.bytesize > size
    back = echo(peer, data)
    check("plain: #{data.bytesize} bytes there and back", back == data)
  end
  info("rssi #{peer.rssi}, table #{ESPNow.peers_table.values.inspect}")
  check("rssi is that of a board near by", peer.rssi && peer.rssi < 0 && peer.rssi > -90)

  # A key, after another peer with another key.
  ESPNow.add_peer(NOBODY, key: KEY2)
  peer.send("mode:1:0")
  check("the other board took the key", peer.recv(seconds: 1) == "ok")
  sleep_ms(100)
  peer = ESPNow.add_peer(mac, key: KEY1)
  echoes(peer, "keyed", 20)
  peer.send("echo:hello")
  message = ESPNow.recv(seconds: 1)
  check("keyed: secure", !message.nil? && message[1] == "hello" && message[2] == true)
  data = "\xff\x00" + "y" * 1447
  check("keyed: #{data.bytesize} bytes there and back", echo(peer, data) == data)

  # Not from the holder of the key.
  before = ESPNow.rejected
  peer.send("forge:3")
  sleep_ms(500)
  got = drain
  check("forged messages do not come in (#{got}; #{ESPNow.rejected - before} rejected by the HMAC)", got == 0)
  before = ESPNow.rejected
  peer.send("badtag:3")
  sleep_ms(500)
  got = drain
  check("a wrong HMAC is rejected (#{got} came, #{ESPNow.rejected - before} rejected)", got == 0 && ESPNow.rejected - before == 3)

  # The other board uses another key for 2s.
  peer.send("mode:2:2000")
  check("the other board changes its key", peer.recv(seconds: 1) == "ok")
  sleep_ms(100)
  acks = 0
  3.times { acks += 1 if peer.send("echo:wrong") }
  got = peer.recv(seconds: 1)
  check("another key: nothing comes back", got.nil?)
  info("another key: send was true #{acks}/3")
  sleep_ms(1500)
  check("the right key again", echo(peer, "again") == "again")

  # Out of reach.
  times = []
  peer.send("off:2500")
  sleep_ms(500)
  acks = 0
  5.times do
    started = ms
    acks += 1 if peer.send("echo:off")
    times << ms - started
  end
  check("the other board is off: send is false (#{acks}/5 true)", acks == 0)
  info("off: send #{spread(times)}")
  sleep_ms(2500)
  drain
  check("back after it was off", echo(peer, "back") == "back")

  # Many at once.
  dropped = ESPNow.dropped
  peer.send("burst:12:0")
  sleep_ms(1000)
  got = drain
  check("12 at once while the code sleeps: #{got} came", got == 12)
  dropped = ESPNow.dropped
  peer.send("burst:100:0")
  got = 0
  got += 1 while peer.recv(seconds: 1)
  check("100 in a row, read as they come: #{got} came", got == 100)
  info("dropped #{ESPNow.dropped - dropped}")
  dropped = ESPNow.dropped
  peer.send("burst:60:0")
  sleep_ms(2000)
  first = peer.recv
  got = first ? 1 + drain : 0
  dropped = ESPNow.dropped - dropped
  check("60 while the code sleeps: the last 32 stay (#{got} from #{first.inspect}, #{dropped} dropped)", got == 32 && first == "b28" && dropped == 28)

  # As the code of a skill, a few times, as ESP-NOW starts and stops each time.
  ESPNow.close
  code = <<~CODE
    peer = ESPNow.add_peer($mac, key: KEY1)
    raise "lost" unless peer.send("echo:skill")
    raise "nothing came back" unless peer.recv(seconds: 1) == "skill"
  CODE
  errors = []
  5.times { errors << run_code(code) }
  check("a code by Runner, 5 times (#{errors.compact.inspect})", errors.compact.empty?)
  lost = begin
    ESPNow.send(mac, "x")
    false
  rescue ESPNow::Error
    true
  end
  check("its peer is gone after it", lost)
  ESPNow.close

  # Beside the firmware's own use.
  ESPNow.start
  ESPNow.add_own_peer(mac, key: KEY1)
  ticket = ESPNow.post(mac, "echo:nunui-done 7")
  ESPNow.active?
  sleep_ms(300)
  check("the firmware's send: #{ESPNow.delivery(ticket).inspect}", ESPNow.delivery(ticket) == :delivered)
  check("the code does not get the firmware's message", ESPNow.recv.nil?)
  ESPNow.close
  own = ESPNow.recv_own
  check("the firmware gets it after the code ended", !own.nil? && own[1] == "nunui-done 7" && own[2] == true)
end

begin
  bench
rescue => e
  $ng += 1
  puts "bench: NG #{e.message} (#{e.class})"
end
puts "bench: done, #{$ng} NG"
