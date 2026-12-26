module NunuiGateway
  # The AtomS3U's Ethernet port: "4 bytes of length, big endian, then the frame"
  # both ways, which is also what passt speaks. A header with a length of 0 from
  # our side tells the AtomS3U that whole frames follow from here.
  class Ethernet
    START = "\x00\x00\x00\x00"
    SETTLE_MS = 100
    REOPEN_MS = 200
    TRIES = 5

    def initialize
      @path = nil
      @fd = nil
      @up = false
      @at = nil
      @failures = 0
      @reopened = 0
    end

    attr_reader :fd
    # When step has something to do, or nil.
    attr_reader :at
    # How often the port was opened again because the frames were out of step.
    attr_reader :reopened

    def up?
      @up
    end

    # Raises when the port cannot be opened.
    def attach(path, now)
      @path = path
      @failures = 0
      open(now)
    end

    def detach
      Sys.close(@fd) if @fd
      @fd = nil
      @path = nil
      @up = false
      @at = nil
    end

    # Carries the opening on. false when the port is gone.
    def step(now)
      return true if @at.nil? || now < @at
      if @fd.nil?
        begin
          open(now)
        rescue RuntimeError
          return false
        end
        return true
      end
      # What came before the start mark may begin in the middle of a frame.
      Sys.flush_input(@fd)
      @at = nil
      @up = Sys.write(@fd, START)
    end

    # Reads what is there. false when the port is gone.
    def receive
      data = Sys.read(@fd, 4096)
      return false if data && data.empty?
      @buffer << data if data
      true
    end

    # A whole frame with its length, nil when there is none yet, or false when
    # the lengths make no sense any more: call reopen then.
    def take
      frame = Frames.take(@buffer)
      @failures = 0 if frame
      frame
    end

    # false when the AtomS3U did not take it all: call reopen then.
    def write(frame)
      NunuiGateway.write_usb(@fd, frame)
    end

    # Closes the port for a moment, which makes the AtomS3U start over too.
    def reopen(now)
      Sys.close(@fd)
      @fd = nil
      @up = false
      @failures += 1
      @reopened += 1
      raise Error, "the AtomS3U's Ethernet port stays out of step" if @failures >= TRIES
      @at = now + REOPEN_MS
    end

    private

    def open(now)
      @fd = Sys.open_serial(@path)
      @buffer = ""
      @at = now + SETTLE_MS
    end
  end
end
