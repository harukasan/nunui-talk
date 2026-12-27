require_relative "test_helper"
require "nui/voice"

# Answers ">" only after_ms after each line, like a chime that plays for a while.
class SlowUART < FakeUART
  def initialize(after_ms)
    super()
    @after_ms = after_ms
  end

  def write(data)
    @written << data
    @ready_at = Machine.millis + @after_ms
  end

  def bytes_available
    if @ready_at && Machine.millis >= @ready_at
      @pending << ">"
      @ready_at = nil
    end
    super
  end
end

class VoiceTest < Minitest::Test
  def use(uart)
    Voice.instance_variable_set(:@uart, uart)
    Voice.instance_variable_set(:@busy, false)
    uart
  end

  def test_say_sends_the_kana_with_lf_and_waits_for_the_prompt
    uart = use(FakeUART.new)
    Voice.say("こんにちわ。")
    assert_equal ["こんにちわ。\n"], uart.written
    refute Voice.speaking?
  end

  def test_kana_that_aquestalk_lacks_is_replaced
    uart = use(FakeUART.new)
    Voice.say("つづく! ぢめん?")
    assert_equal ["つずく。じめん？\n"], uart.written
  end

  def test_what_code_puts_together_is_made_safe_to_send
    uart = use(FakeUART.new)
    n = 12
    Voice.say("#{n}かい\nなったよ")
    assert_equal ["<NUMK VAL=12>かいなったよ。\n"], uart.written
  end

  def test_katakana_from_a_variable_is_read_as_hiragana
    hands = ["グー", "チョキ"]
    assert_equal "ぬいわ、ちょき。", Voice.normalize("ぬいわ、#{hands[1]}。")
    assert_equal "<NUMK VAL=3 COUNTER=コ>だよ。", Voice.normalize("<NUMK VAL=3 COUNTER=コ>ダヨ")
  end

  def test_kana_aquestalk_lacks_after_katakana
    assert_equal "つずく。", Voice.normalize("ツヅク")
    assert_equal "ばいおりん。", Voice.normalize("ヴァイオリン")
    assert_equal "びゅー、いえ。", Voice.normalize("ヴュー、ヰヱ")
  end

  def test_small_kana_that_make_no_syllable_are_written_large
    { "ティータイム" => "ていーたいむ。", "トゥ" => "とう。", "ねぇ" => "ねえ。", "デュエット" => "でゆえっと。", "ぁ" => "あ。",
      "ファ、フィ、ツェ、ディ、ドゥ、ウェ、イェ" => "ふぁ、ふぃ、つぇ、でぃ、どぅ、うぇ、いぇ。",
      "シェフ/チョコ/ぢゃ" => "しぇふ/ちょこ/じゃ。", "ヴァ/ヴュ/ヴャ" => "ば/びゅ/ぶや。",
      "き<NUMK VAL=3>ょ" => "き<NUMK VAL=3>よ。" }.each do |kana, read|
      assert_equal read, Voice.normalize(kana), kana
    end
  end

  def test_decimals_and_negative_numbers
    assert_equal "<NUMK VAL=3.5>ばい。", Voice.normalize("3.5ばい")
    assert_equal "まいなす<NUMK VAL=2>ど。", Voice.normalize("-2ど")
    assert_equal "<NUMK VAL=3>。", Voice.normalize("3.")
    assert_equal "<NUMK VAL=3><NUMK VAL=5>にん。", Voice.normalize("3-5にん")
  end

  def test_a_lone_angle_bracket_is_not_a_tag
    assert_equal "<NUMK VAL=1>ぶ<NUMK VAL=2>だよ。", Voice.normalize("1<ブ2だよ")
  end

  def test_numbers_in_a_tag_stay
    assert_equal "<NUMK VAL=3 COUNTER=こ>だよ。", Voice.normalize("<NUMK VAL=3 COUNTER=こ>だよ。")
    assert_equal "<NUMK VAL=5>。", Voice.normalize("5")
    assert_equal "いい,。", Voice.normalize("いい,")
    assert_equal "", Voice.normalize("")
  end

  def test_an_error_answer_raises
    use(FakeUART.new("かんじ漢字。" => "E105\n>"))
    error = assert_raises(Voice::Error) { Voice.say("かんじ漢字。") }
    assert_equal "E105 unknown kana", error.message
  end

  def test_too_long_errors_are_named
    use(FakeUART.new("あ。" => "E201\n>"))
    assert_equal "E201 too long", assert_raises(Voice::Error) { Voice.say("あ。") }.message
  end

  def test_kana_over_1023_bytes_is_refused_before_sending
    uart = use(FakeUART.new)
    assert_raises(Voice::Error) { Voice.say("あ" * 342) }
    assert_empty uart.written
  end

  def test_stop_sends_a_break_without_lf
    uart = use(FakeUART.new("ながい。" => ""))
    Voice.start("ながい。")
    assert Voice.speaking?
    Voice.stop
    assert_equal "$", uart.written.last
    refute Voice.speaking?
  end

  def test_wait_gives_up_and_stops
    uart = use(FakeUART.new("ながい。" => ""))
    Voice.start("ながい。")
    assert_raises(Voice::Error) { Voice.wait(100) }
    assert_equal "$", uart.written.last
  end

  def test_reset_ends_a_half_line_and_ignores_the_error
    uart = use(FakeUART.new("" => "E200\n>"))
    assert_nil Voice.reset
    assert_equal ["\n"], uart.written
    refute Voice.speaking?
  end

  def test_volume_is_kept_below_the_top
    uart = use(FakeUART.new)
    Voice.volume = 9
    assert_equal "#G8\n", uart.written.last
  end

  def test_chime_waits_until_it_ends
    uart = use(SlowUART.new(1500))
    Voice.chime(5)
    assert_equal "#J5\n", uart.written.last
    refute Voice.speaking?
  end

  def test_start_chime_returns_before_it_ends
    use(SlowUART.new(1500))
    Voice.start_chime(0)
    assert Voice.speaking?
    Voice.wait
    assert_operator Machine.millis, :>=, 1500
  end

  def test_version_returns_the_text_before_the_prompt
    use(FakeUART.new("#V" => "AqTk1-F1 20th Reissued Edition-Rev.A\n>"))
    assert_equal "AqTk1-F1 20th Reissued Edition-Rev.A", Voice.version
  end

  def test_muted_speech_and_chimes_make_no_sound_here_but_take_their_time
    uart = use(FakeUART.new)
    relayed = []
    Voice.relay = ->(line) { relayed << line }
    Voice.mute = true
    out, = capture_io do
      Voice.start("こんにちわ。")
      assert Voice.speaking?
      sleep_ms(6 * Voice::MUTED_MS_PER_CHAR)
      refute Voice.speaking?
      started = Machine.millis
      Voice.chime(5)
      assert_operator Machine.millis - started, :>=, Voice::MUTED_CHIME_MS
    end
    assert_empty uart.written
    # The relay board has its own "mute".
    assert_equal ["こんにちわ。", "#J5"], relayed
    assert_equal "voice: (muted) こんにちわ。\nvoice: (muted) #J5\n", out
  ensure
    Voice.mute = false
    Voice.relay = nil
  end

  def test_muted_settings_and_questions_still_go_to_the_atmc071
    uart = use(FakeUART.new("#V" => "AqTk1\n>"))
    Voice.mute = true
    Voice.volume = 5
    assert_equal "AqTk1", Voice.version
    Voice.reset
    assert_equal ["#G5\n", "#V\n", "\n"], uart.written
  ensure
    Voice.mute = false
  end

  def test_muted_speech_stops_at_once
    uart = use(FakeUART.new)
    Voice.mute = true
    capture_io { Voice.start("ながい/おはなし。") }
    Voice.stop
    refute Voice.speaking?
    assert_empty uart.written
  ensure
    Voice.mute = false
  end
end
