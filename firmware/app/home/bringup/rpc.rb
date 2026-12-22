# Checks ぬいRPC (nui/link.rb, nui/channel.rb) against the server in
# /etc/nui.json without speaking: ask, fix, said and think over one connection
# that is reused, checked with a ping after a quiet while, and closed when idle.
# Needs "rpc_path" in /etc/nui.json. It calls the LLM a few times.
# Usage: stop the app with Ctrl-C on the serial console, then in irb: load "/home/bringup/rpc.mrb"
# Each line starts with ok or NG. Takes about 90 seconds.
require "machine"
require "json"
require "nui/tls"
require "nui/live_socket"
require "nui/link"
require "nui/channel"

def check(label, ok)
  puts "rpc: #{ok ? 'ok' : 'NG'} #{label}"
end

# Runs the block awake, as the app does, and returns its result and the ms.
def timed
  started = Machine.board_millis
  result = WiFiPower.awake { yield }
  [result, Machine.board_millis - started]
end

# The messages of a think until its reply, as the conversation loop reads them.
def think_reply(ch, timeout_ms)
  started = Machine.board_millis
  heard = false
  while Machine.board_millis - started < timeout_ms
    message = ch.poll
    if message.nil?
      sleep_ms(20)
    elsif message["heard"]
      heard = true
    elsif !message["partial"]
      return [heard, message]
    end
  end
  [heard, nil]
end

config = JSON.parse(File.open("/etc/nui.json", "r") { |f| f.read })
path = config["rpc_path"]
raise "no \"rpc_path\" in /etc/nui.json" unless path
link = Link.new(config["host"], config["port"], Link.path(path), TLS.context(config), idle_ms: 60_000)

begin
  # 1. The first call connects.
  answer, first = timed { link.request("ask", { "question" => "「ご」ではじまることばをひとつ" }) }
  check("ask answered in #{first}ms with a new connection (#{answer.inspect})",
        answer.is_a?(Hash) && !answer["answer"].to_s.empty? && link.opens == 1)

  # 2. The next one reuses it, without the handshake.
  answer, again = timed { link.request("ask", { "question" => "「ま」ではじまることばをひとつ" }) }
  check("ask answered in #{again}ms on the same connection (first #{first}ms)",
        answer.is_a?(Hash) && link.opens == 1)

  # 3. fix returns a fixed code.
  fixed, ms = timed do
    link.request("fix", { "transcript" => "3までかぞえて", "code" => "3.times { |i| say(x) }",
                          "error" => "undefined local variable or method 'x' (NameError)" })
  end
  check("fix returned a code in #{ms}ms (#{fixed.is_a?(Hash) ? fixed['code'].inspect : fixed.inspect})",
        fixed.is_a?(Hash) && fixed["code"].is_a?(String) && link.opens == 1)

  # 4. said is a notification: the ping after it tells that the server read it.
  _, ms = timed do
    link.tell("said", { "said" => ["らいとの/てすと。"] })
    link.request("ping")
  end
  check("said and a ping in #{ms}ms on the same connection", link.opens == 1)

  # 5. think replies as a talk does, with talk.heard first.
  ch = RpcChannel.new(link, timeout_ms: 30_000)
  result, ms = timed do
    ch.start_think("じゃんけんがしたい", nil)
    think_reply(ch, 30_000)
  end
  heard, reply = result
  ch.finish
  check("think replied in #{ms}ms after talk.heard=#{heard} (#{reply ? reply['speech'].inspect : 'no reply'})",
        heard && reply && !reply["error"] && !reply["speech"].to_s.empty? && link.opens == 1)

  # 6. After 6s of quiet, with the Wi-Fi saving power, a ping checks the
  #    connection before it is used again.
  sleep_ms(Link::CHECK_AFTER_MS + 1000)
  answer, ms = timed { link.request("ask", { "question" => "「り」ではじまることばをひとつ" }) }
  check("ask after #{Link::CHECK_AFTER_MS + 1000}ms of quiet in #{ms}ms on the same connection",
        answer.is_a?(Hash) && link.opens == 1)

  # 7. 60s without a call closes it, and the next call connects again.
  started = Machine.board_millis
  while link.open? && Machine.board_millis - started < 70_000
    link.tend
    sleep_ms(200)
  end
  idle = Machine.board_millis - started
  check("closed after #{idle}ms without a call (want about 60000)", !link.open? && idle >= 59_000)
  answer, ms = timed { link.request("ping") }
  check("the next call connected again in #{ms}ms", link.opens == 2)
rescue => e
  check("#{e.message} (#{e.class})", false)
ensure
  link.drop
end
