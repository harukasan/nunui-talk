# Stubs of the device API in server/src/prompts/device-api.md.
# They only print the calls so generated code can be checked on the host.

class Chime
  def self.ring
    puts "[Chime.ring]"
  end
end

def say(kana)
  puts "[say] #{kana}"
end

# Answers with a random choice, since stdin is the reply JSON in run-code.sh.
def listen(choices = nil, seconds: 8)
  raise ArgumentError, "listen takes 1 to 60 seconds" unless seconds.is_a?(Integer) && seconds.between?(1, 60)
  raise ArgumentError, "listen takes 1 to 10 choices" if choices && !choices.size.between?(1, 10)
  heard = choices ? choices[rand(choices.size)] : "はい"
  puts "[listen #{choices.inspect} #{seconds}s] #{heard}"
  heard
end
