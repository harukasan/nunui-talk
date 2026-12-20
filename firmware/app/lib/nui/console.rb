# Reads lines typed on the serial console while the nui waits for a tap, so
# that a person or an AI can ask it for something without the shell, which
# only starts when the nui does not run (see app.rb).
#
#   console = Console.new(STDIN)
#   console.poll { |line| run(line) if line == "selftest" }
class Console
  MAX_BYTES = 64

  def initialize(io)
    @io = io
    @line = String.new
  end

  # Yields each line typed since the last call, without CR or LF.
  # Never waits for input.
  def poll
    while (input = read)
      # As in LiveSocket, "nothing came" may be "" as well as nil.
      break if input.empty?
      input.each_char do |c|
        if c == "\r" || c == "\n"
          line = @line.strip
          @line = String.new
          yield line unless line.empty?
        elsif @line.bytesize < MAX_BYTES
          @line << c
        end
      end
    end
    nil
  end

  private

  # In raw mode, Ctrl-C comes as a byte instead of an Interrupt, which would end
  # app.rb without the shell. nil when nothing came. A console that raises is
  # logged and then left alone, so that it does not stop the nui.
  def read
    return nil if @broken
    @io.raw { |io| io.read_nonblock(MAX_BYTES) }
  rescue StandardError, ScriptError => e
    @broken = true
    puts "console: #{e.message} (#{e.class}), no longer read"
    nil
  end
end
