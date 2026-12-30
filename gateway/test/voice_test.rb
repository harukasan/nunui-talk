# Runs the speaking part of nunui-gateway on CRuby, against a program that is
# only what was written to it and what the test lets it answer.
require_relative "test_helper"

# The nui's side of the messages.
module ESPNow
  BROADCAST = "ff:ff:ff:ff:ff:ff" unless const_defined?(:BROADCAST)
end
require_relative "../../firmware/app/lib/nui/voice_relay"

class VoiceTest < Minitest::Test
  Sys = NunuiGateway::Sys
  Voice = NunuiGateway::Voice
  VoiceMessage = NunuiGateway::VoiceMessage
  NUI = "02:00:00:00:00:02"
  OTHER = "02:00:00:00:00:03"
  FIRST = 50
  SECOND = 51

  def setup
    Sys.reset
    @said = []
    @number = 0
    @now = 0
    @voice = Voice.new(self, false)
  end

  def said(from, number) = @said << [from, number]

  def settings(voice = {})
    Voice.settings("voice" => { "command" => ["say"] }.merge(voice))
  end

  def start(voice = {})
    @voice.configure(settings(voice), @now)
    @voice.step(@now)
    answer(">")
    Sys.written[FIRST].clear
  end

  def hear(line, from: NUI, number: @number += 1)
    @voice.hear(from, VoiceRelay.encode(number, line), @now)
  end

  def answer(text, fd: FIRST)
    Sys.incoming[fd] << +text
    @voice.receive(@now)
  end

  def written(fd = FIRST) = Sys.written[fd]

  def log = Sys.written[2]

  def test_the_messages_are_those_of_the_nui
    ["こんにちわ。", "<NUMK VAL=3 COUNTER=ど>です。", "#J1", "#S3", "#F7", "$"].each_with_index do |line, i|
      assert VoiceRelay.relayed?(line)
      assert_equal [i + 1, line], VoiceMessage.decode(VoiceRelay.encode(i + 1, line))
    end
    assert_equal 12, VoiceRelay.decode_done(VoiceMessage.done(12))
  end

  def test_what_a_nui_does_not_send_is_dropped
    ["nunui-done 1", "nunui-voice", "nunui-voice 1", "nunui-voice 1 ", "nunui-voice x a", "nunui-voice 1 #G9", "nunui-voice 1 #V",
     "nunui-voice 1 a\nb", "nunui-voice 1 a\rb", "nunui-voice 1 #{"a" * 1024}"].each { |data| assert_nil VoiceMessage.decode(data), data }
  end

  def test_the_settings
    assert_nil Voice.settings({})
    assert_equal({ "command" => ["say"], "volume" => 5, "on" => true }, settings)
    assert_equal({ "command" => ["say"], "volume" => 0, "on" => false }, settings("volume" => 0, "on" => false))
    [{ "command" => "say" }, { "command" => [] }, { "command" => [1] }, { "volume" => 10 }, { "volume" => "5" }].each do |wrong|
      assert_raises(NunuiGateway::Error, wrong.inspect) { settings(wrong) }
    end
    assert_raises(NunuiGateway::Error) { Voice.settings("voice" => "say") }
  end

  def test_nothing_happens_without_a_program
    @voice.step(0)
    hear("あ。")
    assert_empty Sys.spawned
    assert_nil @voice.at
    assert_equal ["none", false], [@voice.state, @voice.available?]
  end

  def test_one_line_at_a_time
    @voice.configure(settings("volume" => 7), 0)
    @voice.step(0)
    assert_equal [["say"]], Sys.spawned
    hear("あ。")
    assert_equal "#G7\n", written
    answer(">")
    assert_equal "#G7\nあ。\n", written
    hear("い。")
    assert_empty @said
    answer(">")
    assert_equal "#G7\nあ。\nい。\n", written
    answer(">")
    assert_equal [[NUI, 1], [NUI, 2]], @said
    assert_nil @voice.at
  end

  def test_an_answer_in_pieces_and_two_at_once
    start
    hear("あ。")
    answer("E1")
    assert_empty @said
    answer("05>")
    # The nui goes on after an error too.
    assert_equal [[NUI, 1]], @said
    assert_match(/answers E105 to line 1$/, log)
    # Not asked for.
    answer(">>")
    hear("い。")
    assert_equal "あ。\nい。\n", written
  end

  def test_speed_and_pitch_are_not_answered
    start
    ["#S3", "#F7", "#J1"].each { |line| hear(line) }
    3.times { answer(">") }
    assert_equal "#S3\n#F7\n#J1\n", written
    assert_equal [[NUI, 3]], @said
  end

  def test_a_message_that_comes_twice
    start
    hear("あ。", number: 1)
    hear("あ。", number: 1)
    hear("い。", number: 1, from: OTHER)
    2.times { answer(">") }
    @now = 2000
    # Its numbers began again, as the nui has restarted.
    hear("う。", number: 1)
    answer(">")
    assert_equal "あ。\nい。\nう。\n", written
    assert_equal [[NUI, 1], [OTHER, 1], [NUI, 1]], @said
  end

  def test_lines_that_did_not_arrive
    start
    [1, 2, 2, 4, 5, 9].each { |number| hear("ひみつ。", number: number) }
    # Another nui has its own numbers.
    hear("あ。", number: 7, from: OTHER)
    hear("あ。", number: 8, from: OTHER)
    # The nui has started again.
    hear("い。", number: 1)
    hear("い。", number: 2)
    assert_equal ["voice: line 3 of #{NUI} did not arrive", "voice: lines 6 to 8 of #{NUI} did not arrive"],
                 log.scan(/voice: .*arrive$/)
    refute_includes log, "ひみつ"
  end

  def test_lines_that_did_not_arrive_while_it_is_off
    @voice.configure(settings("on" => false), 0)
    hear("あ。", number: 1)
    hear("あ。", number: 3)
    assert_match(/line 2 of #{NUI} did not arrive$/, log)
  end

  def test_stop
    start
    ["あ。", "い。", "#S3", "$"].each { |line| hear(line) }
    assert_equal "あ。\n$", written
    # What comes meanwhile waits, and a second stop is not sent.
    hear("$")
    hear("う。")
    answer("E255>")
    assert_equal "あ。\n$#S3\n", written
    answer(">")
    assert_equal "あ。\n$#S3\nう。\n", written
    answer(">")
    assert_equal [[NUI, 6]], @said
    hear("$")
    assert_equal "あ。\n$#S3\nう。\n", written
  end

  def test_too_many_lines
    start
    hear("あ。")
    hear("#S3")
    9.times { |i| hear("#{i}。") }
    11.times { answer(">") }
    assert_equal "あ。\n#S3\n2。\n3。\n4。\n5。\n6。\n7。\n8。\n", written
    assert_match(/dropped line 3$/, log)
  end

  def test_a_program_that_does_not_answer
    start
    hear("あ。")
    hear("い。")
    assert_equal 30_000, @voice.at
    @now = 30_000
    @voice.step(@now)
    assert_equal "あ。\n$", written
    answer("E255>")
    assert_equal "あ。\n$い。\n", written
    @now = 60_000
    @voice.step(@now)
    @now = 61_000
    @voice.step(@now)
    assert_equal [100], Sys.killed
    assert_empty @said
    @now = 62_000
    @voice.step(@now)
    assert_equal 2, Sys.spawned.size
  end

  def test_a_program_that_ends_gets_its_settings_again
    start
    ["#S3", "#F7", "あ。", "い。"].each { |line| hear(line) }
    @now = 20_000
    Sys.statuses[100] = 1
    answer("")
    assert_match(/ended with 1, starting it again in 1 seconds$/, log)
    assert_nil @voice.fd
    assert_equal ["failed", 21_000], [@voice.state, @voice.at]
    # Too old to say later, but the speed is not.
    hear("う。")
    hear("#S4")
    @now = 21_000
    @voice.step(@now)
    3.times { answer(">", fd: SECOND) }
    assert_equal "#G5\n#S4\n#F7\n", written(SECOND)
    assert_empty @said
  end

  def test_a_program_that_keeps_ending
    @voice.configure(settings, 0)
    waits = 8.times.map do |i|
      @voice.step(@now)
      Sys.statuses[100 + i] = 127
      answer("", fd: FIRST + i)
      (@voice.at - @now).tap { @now = @voice.at }
    end
    assert_equal [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000], waits
    assert_match(/is not there: say/, log)
  end

  def test_a_program_that_cannot_be_started
    @voice.configure(settings("command" => ["no memory"]), 0)
    @voice.step(0)
    assert_match(/no memory/, log)
    assert_equal 1000, @voice.at
  end

  def test_something_that_is_no_voice_program
    start
    answer("usage: say [options]\n" * 20)
    assert_match(/does not talk as an ATMC071/, log)
    assert_equal [100], Sys.killed
  end

  def test_off_and_on
    start
    hear("#S3")
    hear("あ。")
    @voice.configure(settings("on" => false), 0)
    assert_equal [100], Sys.killed
    # The nui goes on sending, so that it can be switched on at once.
    assert_equal ["off", true, nil, nil], [@voice.state, @voice.available?, @voice.fd, @voice.at]
    hear("い。")
    @voice.configure(settings, 0)
    @voice.step(0)
    assert_equal "on", @voice.state
    2.times { answer(">", fd: SECOND) }
    assert_equal "#G5\n#S3\n", written(SECOND)
    # The same again does not interrupt it.
    @voice.configure(settings, 0)
    assert_equal [100], Sys.killed
  end

  def test_what_is_said_stays_out_of_the_log
    start
    hear("ひみつ。")
    refute_includes log, "ひみつ"
    @voice = Voice.new(self, true)
    hear("ひみつ。")
    assert_includes log, "voice: 2 ひみつ。"
  end
end
