# Reads lines typed on the serial console while the nui waits for a tap, so
# that a person or an AI can ask it for something without the shell, which
# only starts when the nui does not run (see app.rb).
#
#   console = Console.new(STDIN)
#   while (line = console.gets_line)
#     run(line) if line == "selftest"
#   end
#   console.interrupted?  # => true once for a Ctrl-C that it read
#
# No blocks, as the loop asks on each turn and blocks are slow in mruby.
class Console
  MAX_BYTES = 64
  CTRL_C = "\x03"

  def initialize(io)
    @io = io
    @line = String.new
    # Whole lines read and not yet asked for.
    @lines = []
  end

  # Returns the next line typed, without CR or LF, or nil. Never waits for
  # input.
  def gets_line
    while @lines.empty?
      input = read
      # As in LiveSocket, "nothing came" may be "" as well as nil.
      break if input.nil? || input.empty?
      take(input)
    end
    @lines.shift
  end

  # Whether a Ctrl-C came since the last call. The stdin reader takes Ctrl-C
  # for Machine.poll_signal and keeps it out of the input, but only while the
  # console is not raw. One that comes while read below has it raw is read as
  # a byte instead, and lands here.
  def interrupted?
    interrupted = @interrupted
    @interrupted = false
    !!interrupted
  end

  private

  def take(input)
    chars = input.chars
    i = 0
    while i < chars.size
      c = chars[i]
      if c == CTRL_C
        # The half line is dropped, as in a shell.
        @line = String.new
        @interrupted = true
      elsif c == "\r" || c == "\n"
        line = @line.strip
        @line = String.new
        @lines << line unless line.empty?
      elsif @line.bytesize < MAX_BYTES
        @line << c
      end
      i += 1
    end
  end

  # In raw mode, a Ctrl-C in the input comes as a byte (see interrupted?)
  # instead of an Interrupt, which would end app.rb without the shell. nil
  # when nothing came. A console that raises is logged and then left alone,
  # so that it does not stop the nui.
  # IO#raw without its block: raw! and then _restore_termios, which is
  # private.
  def read
    return nil if @broken
    @io.raw!
    begin
      @io.read_nonblock(MAX_BYTES)
    ensure
      @io.send(:_restore_termios)
    end
  rescue StandardError, ScriptError => e
    @broken = true
    puts "console: #{e.message} (#{e.class}), no longer read"
    nil
  end
end
