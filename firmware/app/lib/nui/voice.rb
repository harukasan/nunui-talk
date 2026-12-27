# The ATMC071 speech synthesizer on J1 (UART, 19200bps 8N1).
# It reads kana (AquesTalk symbols) followed by LF, and answers ">" when it has
# finished speaking, or "EXXX" and ">" on an error.
#
#   Voice.say("こんにちわ。")          # waits until it has spoken
#   Voice.start("ながい/おはなし。")   # returns at once, see speaking? and wait
#   Voice.stop
#
# With Voice.mute = true ("mute" in /etc/nui.json), its own ATMC071 makes no
# sound, for tests at night: speech and chimes are printed instead of sent to
# it. ">" comes after about the time that they would have taken, so that the
# rest runs as usual. Settings and questions (#G, #V and the like) still go to
# the ATMC071, as they make no sound. The relay board still gets everything,
# as it has its own "mute". When the relay board answers (VoiceRelay#state),
# ">" comes when it has said the line instead. A line that did not reach it
# (it is off) takes only the time guessed, and one whose answer was lost
# RELAY_GRACE_MS more.
require "uart"

class Voice
  class Error < StandardError; end

  # The amplifier can drive 1.45W into the 0.8W speaker, so stay a step below the top.
  MAX_VOLUME = 8
  MAX_BYTES = 1023
  TIMEOUT_MS = 30_000
  # How long muted speech and chimes take. The long vowel of the self-test
  # (22 characters) took about 1.9s, and #J5 1.5s.
  MUTED_MS_PER_CHAR = 90
  MUTED_MAX_MS = 10_000
  MUTED_CHIME_MS = 1500
  RELAY_GRACE_MS = 2000
  ERRORS = {
    100 => "error",
    105 => "unknown kana",
    106 => "bad tag",
    107 => "tag too long",
    108 => "bad tag value",
    251 => "unknown command",
  }

  def self.uart
    @uart ||= open(Board::VOICE_TX, Board::VOICE_RX)
  end

  # The relay board may wire the ATMC071 to other pins than the main board.
  def self.open(tx, rx)
    @uart = UART.new(unit: :ESP32_UART1, txd_pin: tx, rxd_pin: rx, baudrate: 19200)
  end

  # What also gets each line sent to the ATMC071 and "$", such as VoiceRelay,
  # which sends them to the relay board. It must not raise. nil for none.
  def self.relay=(relay)
    @relay = relay
  end

  def self.mute=(on)
    @muted = on ? true : false
  end

  def self.muted?
    @muted == true
  end

  # Speaks the kana and waits until it has been spoken.
  def self.say(kana)
    start(kana)
    wait
  end

  # Kana that AquesTalk lacks, and symbols it writes another way. They apply
  # after katakana has become hiragana, so ヅ is ず too. VU applies to the
  # whole string, as two kana become one, and CHARS to each character.
  VU = { "ゔぁ" => "ば", "ゔぃ" => "び", "ゔぇ" => "べ", "ゔぉ" => "ぼ", "ゔゅ" => "びゅ", "ゔ" => "ぶ" }
  CHARS = {
    "ぢ" => "じ", "づ" => "ず", "ゐ" => "い", "ゑ" => "え", "ゕ" => "か", "ゖ" => "け",
    "！" => "。", "!" => "。", "?" => "？",
  }
  # The small kana, each with its large one and the kana after which it makes a
  # syllable that the ATMC071 reads (SYLLABLES in server/src/aquestalk/
  # symbols.ts, and ゔ, which VU rewrites). After any other it is written
  # large, as fixSmall on the server: てぃ is てい.
  I_ROW = "きしちにひみりぎじびぴ"
  SMALL = {
    "ぁ" => ["あ", "ふつゔ"], "ぃ" => ["い", "ふつうでゔ"], "ぅ" => ["う", "ど"],
    "ぇ" => ["え", "ふつうい" + I_ROW + "ゔ"], "ぉ" => ["お", "ふつうゔ"],
    "ゃ" => ["や", I_ROW], "ゅ" => ["ゆ", I_ROW + "ゔ"], "ょ" => ["よ", I_ROW], "ゎ" => ["わ", ""],
  }
  # LF ends the line to the ATMC071, and AquesTalk reads spaces only inside tags.
  BREAKS = ["\r", "\n", "\t"]
  SPACES = [" ", "　"]
  # The delimiters that can end the kana (§2.5 of the AquesTalk spec).
  ENDS = ["。", "？", "、"]

  # The server rewrites the speech and the say strings for AquesTalk
  # (server/src/aquestalk/). This only makes sure of what code can still put
  # together at run time, such as say("#{n}かい") or say(hands[i]) with a
  # string the server did not see: no line breaks, katakana as hiragana,
  # small kana that make no syllable as large, numbers (3.5, -2) in <NUMK>
  # tags, and a delimiter at the end.
  def self.normalize(kana)
    chars = kana.chars
    out = ""
    number = ""
    in_tag = false
    prev = nil
    i = 0
    while i < chars.size
      c = chars[i]
      if in_tag
        in_tag = false if c == ">"
        out << c unless BREAKS.include?(c)
      elsif digit?(c) || (c == "." && !number.empty? && !number.include?(".") && digit?(chars[i + 1]))
        number << c
      else
        out << number_tag(number)
        number = ""
        if c == "-" && digit?(chars[i + 1])
          # 3-5 is a range or a date, and only -5 after no number is minus.
          out << "まいなす" unless i > 0 && digit?(chars[i - 1])
        elsif c == "."
          # Outside a number, as 3.5 in a tag must keep its dot.
          out << "。"
        elsif c == "<" && (chars[i + 1, 3] || []).join == "NUM"
          in_tag = true
          out << c
        elsif c != "<" && c != ">" && !BREAKS.include?(c) && !SPACES.include?(c)
          # A < that starts no tag is not read either.
          h = hiragana(c)
          h = CHARS[h] || h
          small = SMALL[h]
          h = small[0] if small && !(prev && small[1].include?(prev))
          out << h
          kana = h
        end
      end
      prev = kana
      kana = nil
      i += 1
    end
    out << number_tag(number)
    VU.each { |from, to| out = out.split(from, -1).join(to) } if out.include?("ゔ")
    out << "。" unless out.empty? || out.end_with?(*ENDS)
    out
  end

  def self.digit?(c)
    !c.nil? && c >= "0" && c <= "9"
  end

  def self.number_tag(number)
    number.empty? ? "" : "<NUMK VAL=#{number}>"
  end

  # ァ to ヶ are 0x60 after ぁ to ゖ.
  def self.hiragana(c)
    code = c.ord
    code >= 0x30A1 && code <= 0x30F6 ? (code - 0x60).chr("UTF-8") : c
  end

  # Starts speaking and returns without waiting.
  def self.start(kana)
    kana = normalize(kana.to_s)
    raise Error, "too long (#{kana.bytesize} bytes)" if kana.bytesize > MAX_BYTES
    wait if @busy
    send_line(kana)
  end

  def self.speaking?
    receive if @busy
    @busy
  end

  # Waits for ">" and raises Voice::Error if the ATMC071 did not like the kana.
  def self.wait(timeout_ms = TIMEOUT_MS)
    started = Machine.board_millis
    while speaking?
      if Machine.board_millis - started > timeout_ms
        stop
        raise Error, "no answer in #{timeout_ms}ms"
      end
      sleep_ms(10)
    end
    check(@answer)
  end

  # Stops speaking at once. It answers E255, which is not an error here.
  # The relay board hears it even when this one has finished, as it may
  # still be speaking or hold lines.
  def self.stop
    @relay&.call("$")
    return unless @busy
    if @muted_until
      @muted_until = nil
      @relay_seq = nil
      @busy = false
      return nil
    end
    uart.write("$")
    started = Machine.board_millis
    sleep_ms(5) while speaking? && Machine.board_millis - started < 500
    @busy = false
    nil
  end

  # Ends a half line that the ATMC071 may hold, such as bytes that came while the
  # ESP32 was resetting. Without this the next line answers E200 (too long).
  def self.reset
    @busy = false
    @muted_until = nil
    @relay_seq = nil
    send_line("")
    wait(1000)
    nil
  rescue Error
    nil
  end

  # Speed, volume and pitch go from 0 to 9, and 5 is the default.
  def self.speed=(level)
    command("#S#{limit(level, 9)}")
  end

  def self.volume=(level)
    command("#G#{limit(level, MAX_VOLUME)}")
  end

  def self.pitch=(level)
    command("#F#{limit(level, 9)}")
  end

  # Waits until the chime ends. #J5 takes 1.5s, longer than a setting does.
  def self.chime(number)
    command("#J#{limit(number, 9)}", TIMEOUT_MS)
  end

  # Starts the chime and returns without waiting, as start does.
  def self.start_chime(number)
    wait if @busy
    send_line("#J#{limit(number, 9)}")
  end

  def self.version
    command("#V")
  end

  # PicoRuby has no Integer#clamp.
  def self.limit(value, max)
    [[value.to_i, 0].max, max].min
  end

  def self.command(line, timeout_ms = 1000)
    wait if @busy
    send_line(line)
    wait(timeout_ms)
  end

  def self.send_line(line)
    @answer = String.new
    return pretend(line) if @muted && sound?(line)
    while uart.bytes_available > 0
      uart.read(uart.bytes_available)
    end
    uart.write(line + "\n")
    @busy = true
    @relay&.call(line)
  end

  # Kana and chimes (#J) make a sound. Other commands and the empty line
  # (reset) do not.
  def self.sound?(line)
    !line.empty? && (!line.start_with?("#") || line.start_with?("#J"))
  end

  # Takes the line as spoken, without a sound, and answers ">" later (receive).
  def self.pretend(line)
    puts "voice: (muted) #{line}"
    seq = @relay ? @relay.call(line) : nil
    # A relay that does not answer (a Proc in the tests) gives no Integer.
    @relay_seq = seq.is_a?(Integer) ? seq : nil
    ms = line.start_with?("#J") ? MUTED_CHIME_MS : [line.size * MUTED_MS_PER_CHAR, MUTED_MAX_MS].min
    ms += RELAY_GRACE_MS if @relay_seq
    @muted_until = Machine.board_millis + ms
    @busy = true
  end

  def self.receive
    if @muted_until
      if @relay_seq
        state = @relay.state(@relay_seq)
        if state == :done
          @muted_until = 0
        elsif state == :lost
          # No relay board heard it: only the time guessed.
          @muted_until -= RELAY_GRACE_MS
          @relay_seq = nil
        end
      end
      return if Machine.board_millis < @muted_until
      @muted_until = nil
      @relay_seq = nil
      @answer << ">"
      @busy = false
      return
    end
    n = uart.bytes_available
    return if n == 0
    @answer << uart.read(n)
    @busy = false if @answer.end_with?(">")
  end

  # Returns what came before ">", or raises on "EXXX". A break (E255) is not an error.
  def self.check(answer)
    text = answer.to_s.delete_suffix(">").strip
    if text.start_with?("E")
      code = text[1, 3].to_i
      return text if code == 255
      message = ERRORS[code] || ((200..204).include?(code) ? "too long" : "error")
      raise Error, "E#{code} #{message}"
    end
    text
  end
end
