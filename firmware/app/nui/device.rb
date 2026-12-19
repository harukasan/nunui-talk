# The device API that generated code may use. Keep it in sync with
# server/src/prompts/device-api.md and tools/stub/device.rb.

# What the code asks the conversation loop to do. The code runs in its own task
# next to the conversation, and the ATMC071's UART, the microphone and the
# server belong to the loop, so the code only asks and waits, and the loop does
# it with serve. One request at a time, as the code waits for each. Each
# variable has one writer, so a task switch cannot lose a request.
module DeviceRequest
  @asked = 0     # written by the code's task
  @asked_at = 0  # written by the code's task
  @request = nil # written by the code's task
  @done = 0      # written by the conversation loop
  @result = nil  # written by the conversation loop

  # Waits until the loop has done it, and returns the result.
  def self.call(*request)
    @request = request
    @asked_at = Machine.board_millis
    @asked += 1
    target = @asked
    while @done < target
      sleep_ms(10)
    end
    @result
  end

  # When the code asked, to leave out its wait from the code's time limit,
  # also while the nui was talking before it could serve the request.
  def self.asked_at
    @asked_at
  end

  def self.pending?
    @done < @asked
  end

  # Yields the request, and passes the result to the code, also when it raises.
  def self.serve
    number = @asked
    result = nil
    begin
      result = yield(*@request)
    ensure
      @result = result
      @done = number
    end
  end

  # Forgets the request of a stopped code.
  def self.cancel
    @done = @asked
  end
end

# The ATMC071's chime. Only #0 is given to the generated code, so that the
# chimes the nui uses as signals (START_CHIME in app.rb) keep their meaning.
class Chime
  NUMBER = 0

  # Waits until the chime has been played.
  def self.ring
    DeviceRequest.call(:chime)
    nil
  end
end

# The lightstick in the hand (LINE_R). Without one, it does nothing.
# The color stays after the code ends, as a code that sets it ends at once.
module Light
  # Lights it in the color, each of r, g and b 0 to 255.
  def self.color(r, g, b)
    rgb = [r, g, b]
    rgb.each do |v|
      raise ArgumentError, "Light.color takes 0 to 255: #{rgb.inspect}" unless v.is_a?(Integer) && v >= 0 && v <= 255
    end
    DeviceRequest.call(:light, rgb)
    nil
  end

  def self.off
    DeviceRequest.call(:light, [0, 0, 0])
    nil
  end

  # How bright, 0 (off) to 7 (bright). The color keeps its hue at each level.
  def self.brightness(level)
    raise ArgumentError, "Light.brightness takes 0 to 7: #{level.inspect}" unless level.is_a?(Integer) && level >= 0 && level <= 7
    DeviceRequest.call(:light_level, level)
    nil
  end

  # Whether a lightstick is in the hand.
  def self.attached?
    DeviceRequest.call(:light_attached) == true
  end
end

# The pad on the hand (LINE_R). It shares the hand with the lightstick, so with
# a lightstick it is never touched.
module Touch
  POLL_MS = 50

  # Whether a hand is on the pad now.
  def self.touched?
    DeviceRequest.call(:touched) == true
  end

  # Waits until the pad is touched, for up to `seconds`. Whether it was.
  def self.wait(seconds: 10)
    raise ArgumentError, "Touch.wait takes 1 to 60 seconds: #{seconds.inspect}" unless seconds.is_a?(Integer) && seconds >= 1 && seconds <= 60
    started = Machine.board_millis
    while Machine.board_millis - started < seconds * 1000
      return true if touched?
      sleep_ms(POLL_MS)
    end
    false
  end
end

# Says the kana, and waits until it has been said.
def say(kana)
  DeviceRequest.call(:say, kana.to_s)
  nil
end

# Rings the start chime and hears what the speaker says, until they stop or
# for `seconds`. Returns one of the choices, with number: true the Integer that
# was said, with word: true the word that was answered in hiragana, or else
# what was heard. nil if nothing was heard. A tap on the head ends it there.
# start: with word: true is the kana the word should start with (しりとり), so
# that the server reads a word misheard at its start (いんご) as りんご.
# The server takes 1 to 10 words as choices, and seconds is 1 to 60. Bad
# arguments raise here, so that the code is fixed through /v1/fix instead of
# never hearing a choice.
def listen(choices = nil, seconds: 8, number: false, word: false, start: nil)
  unless seconds.is_a?(Integer) && seconds >= 1 && seconds <= 60
    raise ArgumentError, "listen takes 1 to 60 seconds: #{seconds.inspect}"
  end
  if choices
    ok = choices.is_a?(Array) && !choices.empty? && choices.size <= 10
    choices.each { |c| ok = false unless c.is_a?(String) && !c.empty? } if ok
    raise ArgumentError, "listen takes 1 to 10 words as choices: #{choices.inspect}" unless ok
  end
  modes = 0
  modes += 1 if choices
  modes += 1 if number
  modes += 1 if word
  raise ArgumentError, "listen takes only one of choices, number: and word:" if modes > 1
  if start && !(word && start.is_a?(String) && start.size == 1)
    raise ArgumentError, "listen takes start: as one kana, with word: true: #{start.inspect}"
  end
  mode = number ? "number" : (word ? "word" : nil)
  DeviceRequest.call(:listen, choices, seconds, mode, start)
end

# Asks the LLM a short question, and returns its answer in hiragana, or nil.
# It takes 1 to 3 seconds.
def ask(question)
  question = question.to_s
  raise ArgumentError, "ask takes a question of 1 to 2000 characters" if question.empty? || question.size > 2000
  DeviceRequest.call(:ask, question)
end

# Ends this code, and the nui replies to the text as if the speaker had said
# it, with new speech and code. For what the code heard, such as the answer
# to a question it asked.
def think(text)
  text = text.to_s
  raise ArgumentError, "think takes a text of 1 to 2000 characters" if text.empty? || text.size > 2000
  DeviceRequest.call(:think, text)
  # The loop stops this code and replies.
  while true
    sleep_ms(1000)
  end
end
