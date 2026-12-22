# Stubs of the device API in server/src/prompts/device-api.md.
# They only print the calls so generated code can be checked on the host.
# Task.new is the host PicoRuby's own (mruby-task), as on the device.

class Chime
  def self.ring
    puts "[Chime.ring]"
  end
end

# Whether the nui holds a lightstick, at random so that both branches of the
# code run. As on the device, the hand (LINE_R) feels no touch with one.
LIGHT_ATTACHED = rand(2) == 0

module Light
  def self.color(r, g, b)
    raise ArgumentError, "Light.color takes 0 to 255" unless [r, g, b].all? { |v| v.is_a?(Integer) && v.between?(0, 255) }
    puts "[Light.color] #{r}, #{g}, #{b}"
  end

  def self.off
    puts "[Light.off]"
  end

  def self.brightness(level)
    raise ArgumentError, "Light.brightness takes 0 to 7" unless level.is_a?(Integer) && level.between?(0, 7)
    puts "[Light.brightness] #{level}"
  end

  def self.attached?
    puts "[Light.attached?] #{LIGHT_ATTACHED}"
    LIGHT_ATTACHED
  end
end

module Touch
  def self.touched?
    puts "[Touch.touched?] #{!LIGHT_ATTACHED}"
    !LIGHT_ATTACHED
  end

  def self.wait(seconds: 10)
    raise ArgumentError, "Touch.wait takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
    puts "[Touch.wait #{seconds}s] #{!LIGHT_ATTACHED}"
    !LIGHT_ATTACHED
  end
end

def say(kana)
  puts "[say] #{kana}"
end

# Answers with a random choice, since stdin is the reply JSON in run-code.sh.
def listen(choices = nil, seconds: 8, number: false, word: false, start: nil)
  raise ArgumentError, "listen takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
  raise ArgumentError, "listen takes 1 to 10 choices" if choices && !choices.size.between?(1, 10)
  raise ArgumentError, "listen takes only one of choices, number: and word:" if [choices, number, word].select { |m| m }.size > 1
  raise ArgumentError, "listen takes start: as one kana, with word: true" if start && !(word && start.is_a?(String) && start.size == 1)
  heard =
    if choices then choices[rand(choices.size)]
    elsif number then rand(10) + 1
    elsif word then ["りんご", "ごりら", "らっぱ", "ぱんだ", "だるま", "まくら", "らいおん"][rand(7)]
    else "はい"
    end
  puts "[listen #{choices.inspect} number=#{number} word=#{word} #{seconds}s] #{heard.inspect}"
  heard
end

# Answers with a word, as the LLM would to a question for a word.
def ask(question)
  raise ArgumentError, "ask takes a question" if question.to_s.empty?
  answer = ["ごま", "るり", "まめ", "めだか"][rand(4)]
  puts "[ask] #{question} -> #{answer}"
  answer
end

# Ends the code, as the device stops it and replies to the text.
def think(text)
  raise ArgumentError, "think takes a text" if text.to_s.empty?
  puts "[think] #{text}"
  exit
end
