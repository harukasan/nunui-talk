# The device API that generated code may use. Keep it in sync with
# server/src/prompts/device-api.md and tools/stub/device.rb.

# The ATMC071's chime. Only #0 is given to the generated code, so that the
# chimes the nui uses as signals (START_CHIME in app.rb) keep their meaning.
class Chime
  NUMBER = 0

  def self.ring
    Voice.chime(NUMBER)
  end
end
