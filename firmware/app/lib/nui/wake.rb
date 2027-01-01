# The wake word, which starts a conversation as a tap on the head does.
# Set "wake_word" in /etc/nui.json to the manifest of a microWakeWord model,
# and optionally "wake_vad" to the voice activity model, which keeps music and
# noise from passing for the word:
#
#   "wake_word": "/etc/wake_word/nunui_kiite.json",
#   "wake_vad": "/etc/wake_word/vad.json"
#
# The model runs in the microphone's reader task (C), so the Ruby side only
# asks whether it was heard. It is paused while the nui speaks or talks with
# the server, so that the nui does not take its own voice for the word.
class Wake
  # Returns a Wake, or nil without "wake_word" or when the model fails to load,
  # so that the nui still answers taps.
  def self.start(config)
    path = config["wake_word"]
    return nil unless path
    new(path, config["wake_vad"])
  rescue => e
    puts "nui: no wake word: #{e.message} (#{e.class})"
    # The word's model may have loaded before the VAD failed: it would keep
    # running in the reader task for no one.
    unload
    nil
  end

  # Frees both models, so that nothing runs in the microphone's reader task.
  def self.unload
    WakeWord.unload(WakeWord::VAD)
    WakeWord.unload(WakeWord::WORD)
  end

  attr_reader :word

  def initialize(path, vad_path = nil)
    manifest = WakeWord.load(path)
    @word = manifest["wake_word"] || path
    WakeWord.load(vad_path, WakeWord::VAD) if vad_path
    @paused = 0
    WakeWord.enabled = true
    WakeWord.reset
    puts "nui: listening for #{@word.inspect}#{vad_path ? ' with VAD' : ''}"
  end

  # Whether the word was heard since the last call.
  def heard?
    WakeWord.heard?
  end

  # The sound of the word that was heard, kept until the pause after it ends:
  # how many bytes are left, and the next of them, at most `max`.
  def audio_bytes
    WakeWord.audio_bytes
  end

  def take_audio(max)
    WakeWord.take_audio(max)
  end

  # Pauses while the block runs. Nested calls resume after the outermost one,
  # as speaking happens inside a conversation too.
  def paused
    pause
    yield
  ensure
    resume
  end

  def pause
    WakeWord.enabled = false if @paused == 0
    @paused += 1
  end

  def resume
    @paused -= 1 if @paused > 0
    return unless @paused == 0
    # What was heard while paused (none, as nothing runs then) and the old
    # outputs are dropped, and the features start over.
    WakeWord.enabled = true
    WakeWord.reset
  end
end
