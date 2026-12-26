module NunuiGateway
  # Cuts what arrives in pieces into lines.
  class Lines
    # The longest line is an ESP-NOW message in Base64, about 2100 bytes.
    LIMIT = 8192

    def initialize
      @buffer = ""
    end

    def <<(data)
      @buffer << data
      self
    end

    # The next whole line without its end, or nil.
    def take
      at = @buffer.index("\n")
      return nil unless at
      line = @buffer[0, at]
      @buffer = @buffer[at + 1, @buffer.size].to_s
      line = line[0, line.size - 1] if line.end_with?("\r")
      line
    end

    # More than a line can be has come without an end. Ask after take gave nil.
    def too_long?
      @buffer.bytesize > LIMIT
    end

    # What is left, without waiting for its end.
    def drain
      rest = @buffer
      @buffer = ""
      rest
    end
  end
end
