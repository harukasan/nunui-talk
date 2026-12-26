# The lines that nunui-gateway on the computer and this app send each other on
# the console, among the logs: "@gw " and a JSON object. Ours begin with ASCII's
# record separator, so that they are found behind a log without an end, too.
#
# No blocks, as in the nui's firmware: they are slow in mruby.
class GatewayConsole
  MARK = "@gw "
  SEND_MARK = "\x1e@gw "
  # An ESP-NOW message in Base64 and what is around it.
  MAX_BYTES = 4096
  CTRL_C = "\x03"

  def initialize(io)
    @io = io
    @buffer = ""
    @interrupted = false
  end

  # The next request as a Hash, or nil. Never waits.
  def next_request
    read
    while (at = @buffer.index("\n"))
      line = @buffer[0, at]
      @buffer = @buffer[at + 1, @buffer.size] || ""
      request = parse(line)
      return request if request
    end
    # More than a line can be, without an end.
    @buffer = "" if @buffer.bytesize > MAX_BYTES
    nil
  end

  def send(message)
    Gateway.write_line("#{SEND_MARK}#{JSON.generate(message)}")
  end

  # Whether Ctrl-C came.
  def interrupted?
    @interrupted = true if Machine.poll_signal == :INT
    @interrupted
  end

  private

  def parse(line)
    return nil unless line.start_with?(MARK)
    request = JSON.parse(line[MARK.size, line.size])
    request.is_a?(Hash) ? request : nil
  rescue StandardError
    # Cut off, or not from nunui-gateway. It asks again when no answer comes.
    nil
  end

  # In raw mode, as the nui's Console: Ctrl-C comes as a byte then instead of
  # an Interrupt in the middle of something.
  def read
    @io.raw!
    begin
      # The rest waits in USB's buffer until the lines here are done.
      while @buffer.bytesize <= MAX_BYTES && (data = @io.read_nonblock(256))
        break if data.empty?
        if data.include?(CTRL_C)
          @interrupted = true
          @buffer = ""
          break
        end
        @buffer << data
      end
    ensure
      @io.__send__(:_restore_termios)
    end
  end
end
