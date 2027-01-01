# Listens for a wake word in the PDM microphone's samples, with a microWakeWord
# model. It runs in the microphone's reader task, so PDMMic must be started.
#
#   WakeWord.load("/etc/wake_word/nunui_kiite.json")            # the word
#   WakeWord.load("/etc/wake_word/vad.json", WakeWord::VAD)   # optional
#   WakeWord.heard?   # => true once for each time the word was heard
#   WakeWord.take_audio(3200)  # => PCM of the word, "" when all is taken
#   WakeWord.peak     # => the highest probability (0.0..1.0) since the last call
#   WakeWord.enabled = false   # pause (the samples are dropped)
#
# A model is described by microWakeWord's manifest, a JSON file next to the
# .tflite file:
#
#   { "wake_word": "ぬぬい、きいて", "model": "nunui_kiite.tflite",
#     "micro": { "probability_cutoff": 0.97, "sliding_window_size": 5,
#                "feature_step_size": 10, "tensor_arena_size": 26080 } }
class WakeWord
  WORD = 0
  VAD = 1

  # Loads the model of the manifest at `path` into the slot, and returns the
  # manifest. `cutoff` (0.0..1.0) and `window` override the manifest's.
  def self.load(path, slot = WORD, cutoff: nil, window: nil)
    manifest = JSON.parse(File.open(path, "r") { |f| f.read })
    micro = manifest["micro"] || {}
    step = micro["feature_step_size"] || 10
    raise ArgumentError, "#{path}: feature_step_size must be 10, not #{step}" unless step == 10
    slash = path.rindex("/")
    dir = slash ? path[0, slash + 1] : ""
    model = File.open(dir + manifest["model"].to_s, "r") { |f| f.read }
    cutoff ||= micro["probability_cutoff"] || 0.9
    window ||= micro["sliding_window_size"] || 5
    arena = micro["tensor_arena_size"] || 32_768
    _load(slot, model, arena, (cutoff * 255).round, window)
    manifest
  end

  # Whether the word was heard since the last call.
  def self.heard?
    take_detections > 0
  end

  # The highest averaged probability of the slot since the last call, 0.0..1.0.
  def self.peak(slot = WORD)
    _take_peak(slot) / 255.0
  end
end
