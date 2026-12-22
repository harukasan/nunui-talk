require "json"

# A socket for nui/rpc.rb in the tests: it keeps what the nui sends, and gives
# the frames the test puts in, one each poll_frame.
class FakeRpcSocket
  attr_reader :texts, :binaries, :finished
  # Set to make the next poll_frame or send raise, as a dropped socket does.
  attr_accessor :broken
  # Called with each text the nui sends, to answer it: returns frames to come.
  attr_accessor :server

  def initialize
    @texts = []
    @binaries = []
    @incoming = []
    @finished = false
    @broken = false
    @server = nil
  end

  # The JSON frames the nui sent, parsed.
  def sent = @texts.map { |t| JSON.parse(t) }

  def arrive(frame)
    @incoming << [:text, frame.is_a?(String) ? frame : JSON.generate(frame)]
  end

  def arrive_binary(bytes)
    @incoming << [:binary, bytes]
  end

  def send_text(text)
    raise "socket closed" if @broken
    @texts << text
    @server&.call(JSON.parse(text))&.each { |frame| arrive(frame) }
  end

  def send_binary(bytes)
    raise "socket closed" if @broken
    @binaries << bytes
  end

  def poll_frame
    raise "socket closed" if @broken
    @incoming.shift
  end

  def finish
    @finished = true
  end
end
