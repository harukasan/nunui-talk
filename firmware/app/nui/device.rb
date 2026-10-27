# The device API that generated code may use. Keep it in sync with
# server/src/prompts/device-api.md and tools/stub/device.rb.

# The ATMC071's chime. Only #0 is given to the generated code, so that the
# chimes the nui uses as signals (START_CHIME in app.rb) keep their meaning.
#
# The code runs in its own task next to the conversation, and the ATMC071 has
# one UART, so the code only asks for a chime and the conversation loop plays
# it with play_requested. A chime asked for during a conversation waits for it
# to end. Each counter has one writer, so a task switch cannot lose a count.
class Chime
  NUMBER = 0
  @requested = 0 # written by the code's task
  @played = 0    # written by the conversation loop

  # Waits until the chime has been played.
  def self.ring
    @requested += 1
    target = @requested
    while @played < target
      sleep_ms(10)
    end
  end

  def self.requested?
    @played < @requested
  end

  def self.play_requested
    return unless requested?
    begin
      Voice.chime(NUMBER)
    rescue Voice::Error => e
      puts "nui: chime: #{e.message}"
    end
    @played += 1
  end

  # Forgets the chimes that a stopped code asked for.
  def self.cancel
    @played = @requested
  end
end
