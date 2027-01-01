require_relative "test_helper"

# Stands in for the WakeWord gem (C): records what Wake asks of it.
class WakeWord
  WORD = 0
  VAD = 1

  class << self
    attr_accessor :loaded, :enabled, :resets, :detections, :fail, :fail_on, :audio

    def audio_bytes = @audio.bytesize
    def take_audio(max) = @audio.slice!(0, max)

    def load(path, slot = WORD)
      raise "no such file #{path}" if @fail || @fail_on == path
      @loaded << [path, slot]
      { "wake_word" => "Okay Nabu" }
    end

    def unload(slot)
      @loaded.reject! { |_, s| s == slot }
    end

    def enabled=(value)
      @enabled = value
    end

    def reset = (@resets += 1)

    def heard?
      n = @detections
      @detections = 0
      n > 0
    end
  end
end

require "nui/wake"

class WakeTest < Minitest::Test
  def setup
    WakeWord.loaded = []
    WakeWord.enabled = nil
    WakeWord.resets = 0
    WakeWord.detections = 0
    WakeWord.fail = false
    WakeWord.fail_on = nil
  end

  def test_no_wake_word_without_the_setting
    assert_nil Wake.start({})
    assert_empty WakeWord.loaded
  end

  def test_loads_the_word_and_the_vad
    wake = Wake.start({ "wake_word" => "/etc/wake_word/nunui_kiite.json", "wake_vad" => "/etc/wake_word/vad.json" })
    assert_equal "Okay Nabu", wake.word
    assert_equal [["/etc/wake_word/nunui_kiite.json", WakeWord::WORD], ["/etc/wake_word/vad.json", WakeWord::VAD]],
                 WakeWord.loaded
    assert WakeWord.enabled
  end

  def test_unload_frees_both_models
    Wake.start({ "wake_word" => "/etc/wake_word/nunui_kiite.json", "wake_vad" => "/etc/wake_word/vad.json" })
    Wake.unload
    assert_empty WakeWord.loaded
  end

  def test_a_vad_that_fails_to_load_unloads_the_word
    WakeWord.fail_on = "/etc/wake_word/missing_vad.json"
    out, = capture_io do
      assert_nil Wake.start({ "wake_word" => "/etc/wake_word/nunui_kiite.json", "wake_vad" => "/etc/wake_word/missing_vad.json" })
    end
    assert_match(/no wake word/, out)
    assert_empty WakeWord.loaded
  end

  def test_a_model_that_fails_to_load_leaves_the_taps
    WakeWord.fail = true
    out, = capture_io { assert_nil Wake.start({ "wake_word" => "/etc/wake_word/missing.json" }) }
    assert_match(/no wake word/, out)
  end

  def test_heard_once_per_detection
    wake = Wake.start({ "wake_word" => "/etc/wake_word/nunui_kiite.json" })
    WakeWord.detections = 1
    assert wake.heard?
    refute wake.heard?
  end

  def test_gives_the_sound_of_the_word
    wake = Wake.start({ "wake_word" => "/etc/wake_word/nunui_kiite.json" })
    WakeWord.audio = +"abcd"
    assert_equal 4, wake.audio_bytes
    assert_equal "ab", wake.take_audio(2)
    assert_equal 2, wake.audio_bytes
  end

  # speaking happens inside a conversation, which is paused as a whole.
  def test_nested_pauses_resume_after_the_outermost
    wake = Wake.start({ "wake_word" => "/etc/wake_word/nunui_kiite.json" })
    wake.paused do
      refute WakeWord.enabled
      wake.paused { refute WakeWord.enabled }
      refute WakeWord.enabled
    end
    assert WakeWord.enabled
  end

  def test_resumes_after_an_error
    wake = Wake.start({ "wake_word" => "/etc/wake_word/nunui_kiite.json" })
    resets = WakeWord.resets
    assert_raises(RuntimeError) { wake.paused { raise "no reply" } }
    assert WakeWord.enabled
    assert_equal resets + 1, WakeWord.resets
  end
end
