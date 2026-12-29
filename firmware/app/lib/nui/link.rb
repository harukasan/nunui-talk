require "nui/rpc"

# Keeps one ぬいRPC connection (nui/rpc.rb) open while the nui goes on calling,
# so that a call after another does not wait for a new TLS handshake. It opens
# the connection when a call needs it, checks it before using it again, and
# closes it after idle_ms without a call.
#
#   link = Link.new(host, port, Link::PATH, ssl_context, idle_ms: 60_000)
#   result = link.request("ask", { "question" => "…" })   # the result Hash
#   link.tell("said", { "said" => lines })                 # a notification
#   link.ask("skill.coding_job_notices", {}, receiver)
#                            # sends a call without waiting for its result
#   conn = link.connection   # opens or reuses; raises when it cannot connect
#   link.used                # call when a call has ended, restarts the idle clock
#   link.tend                # call from the main loop: closes when idle, notices a close
#   link.pump                # reads a frame now, for the fetches (Rpc::Connection#fetch)
#   link.drop                # closes at once (timeout, error, Ctrl-C)
#   link.opens               # how many connections it has opened
class Link
  # A connection that has heard nothing for this long is pinged before it is
  # used again, as the server or the Wi-Fi may have dropped it unseen.
  CHECK_AFTER_MS = 5000
  PING_WAIT_MS = 1500
  # How often tend looks at the socket.
  TEND_EVERY_MS = 1000

  # The path to connect to, with the version of ぬいRPC.
  PATH = "/v1/rpc?v=1"

  # opener makes the socket; LiveSocket.open without it.
  def initialize(host, port, path, ssl_context, idle_ms: 60_000, opener: nil)
    @host = host
    @port = port
    @path = path
    @ssl_context = ssl_context
    @idle_ms = idle_ms
    @opener = opener
    @conn = nil
    @used_at = 0
    @tended_at = 0
    @opens = 0
  end

  # How many connections it has opened, so that a check can tell whether a
  # call reused the connection.
  attr_reader :opens

  def open?
    !@conn.nil?
  end

  # The connection, open and checked. Raises when it cannot connect.
  def connection
    drop("stale") if @conn && !alive?
    if @conn
      puts "nui: rpc reused"
    else
      connecting = Machine.board_millis
      socket = @opener ? @opener.call : LiveSocket.open(@host, @port, @path, @ssl_context)
      @conn = Rpc::Connection.new(socket)
      @opens += 1
      @reconnects = WiFiPower.reconnects
      puts "nui: rpc connected in #{Machine.board_millis - connecting}ms"
    end
    used
    @conn
  end

  def used
    @used_at = Machine.board_millis
  end

  # From the main loop, every 20ms: closes the connection after idle_ms
  # without a call, and notices when the server has closed it. What comes for
  # calls that nobody waits for any more, such as a reply after a tap, is dropped.
  def tend
    return unless @conn
    now = Machine.board_millis
    return if now - @tended_at < TEND_EVERY_MS
    @tended_at = now
    return drop("idle") if now - @used_at >= @idle_ms
    @conn.poll
  rescue => e
    drop(e.message)
  end

  # Reads one frame, while the nui waits for the skills it fetches or for the
  # result of ask: they take their frames themselves, and what else comes is for
  # no call that waits.
  def pump
    @conn&.poll
  rescue => e
    drop(e.message)
  end

  def drop(why = nil)
    return unless @conn
    puts "nui: rpc closed#{why ? " (#{why})" : ''}"
    conn = @conn
    @conn = nil
    conn.finish
  end

  # Calls a method that takes no attachment and returns its result Hash.
  # Raises Rpc::Error for an error from the server, and Rpc::Timeout after
  # timeout_ms. A socket that fails before the reply is opened again once,
  # and the call sent again.
  def request(method, params = nil, timeout_ms: 30_000)
    tries = 0
    while true
      tries += 1
      begin
        conn = connection
        id = conn.call(method, params)
        return wait(conn, id, timeout_ms)
      rescue Rpc::Error, Rpc::Timeout
        raise
      rescue => e
        drop(e.message)
        raise if tries >= 2
      end
    end
  ensure
    used
  end

  # Sends a call and returns at once; the receiver gets the result from
  # whatever reads the connection next (Rpc::Connection#ask). Without the ping
  # that connection waits for: a connection that has died unseen gives no
  # result, and the caller drops it then. Waits only to connect, when no
  # connection is open. Raises when the call cannot go out.
  def ask(method, params, receiver)
    drop("stale") if @conn && WiFiPower.reconnects != @reconnects
    conn = @conn || WiFiPower.awake { connection }
    conn.ask(method, params, receiver)
  rescue => e
    drop(e.message)
    raise
  ensure
    used
  end

  # Machine.board_millis when the last frame came, or 0 with no connection.
  def received_at
    @conn ? @conn.received_at : 0
  end

  # Sends a notification, opening the connection again once if it fails.
  def tell(method, params = nil)
    tries = 0
    while true
      tries += 1
      begin
        return connection.notify(method, params)
      rescue => e
        drop(e.message)
        raise if tries >= 2
      end
    end
  ensure
    used
  end

  private

  def wait(conn, id, timeout_ms)
    started = Machine.board_millis
    while true
      event = conn.poll
      if event && event[1] == id
        return event[2] || {} if event[0] == :result
        raise Rpc::Error.new(event[2], event[3]) if event[0] == :error
      end
      if Machine.board_millis - started > timeout_ms
        conn.forget(id)
        drop("no reply to #{id}")
        raise Rpc::Timeout, "no reply in #{timeout_ms}ms"
      end
      sleep_ms(20) unless event
    end
  end

  # Whether the connection can be used again: the Wi-Fi has not connected
  # again since it opened, the server has not closed it, and it answers a ping
  # if it has been quiet.
  def alive?
    return false unless WiFiPower.reconnects == @reconnects
    @conn.poll
    return true if Machine.board_millis - @conn.received_at < CHECK_AFTER_MS
    ping
  rescue => e
    puts "nui: rpc: #{e.message}"
    false
  end

  def ping
    id = @conn.call("ping")
    started = Machine.board_millis
    while Machine.board_millis - started < PING_WAIT_MS
      event = @conn.poll
      if event && event[1] == id
        # An error such as busy (the server is closing it) is no pong.
        return true if event[0] == :result
        puts "nui: rpc: ping got #{event[2]}"
        return false
      end
      sleep_ms(20) unless event
    end
    @conn.forget(id)
    puts "nui: rpc: no pong in #{PING_WAIT_MS}ms"
    false
  end
end
